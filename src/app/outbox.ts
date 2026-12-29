// Captures made without a connection wait here (IndexedDB) and upload later.

import { api, hold, Offline, Retry } from "./api.ts";
import type { Photo } from "./state.ts";

export interface Capture {
	photo: Blob;
	preview: Blob;
	fields: Record<string, string>;
	// Why the server refused it. Absent while it waits for a connection.
	error?: string;
}

function open(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open("pocketnaturalist", 1);
		request.onupgradeneeded = () => request.result.createObjectStore("outbox", { autoIncrement: true });
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	return open().then(
		(db) =>
			new Promise((resolve, reject) => {
				const request = run(db.transaction("outbox", mode).objectStore("outbox"));
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			}),
	);
}

function upload(capture: Capture): Promise<Photo> {
	const form = new FormData();
	form.set("photo", capture.photo, "photo.jpg");
	form.set("preview", capture.preview, "preview.jpg");
	for (const [key, value] of Object.entries(capture.fields)) form.set(key, value);
	return api<Photo>("/api/capture", { method: "POST", body: form });
}

const listeners = new Set<() => void>();
// Runs after every change to the outbox, so a screen can list it again.
export function onChange(run: () => void) {
	listeners.add(run);
	return () => void listeners.delete(run);
}
const changed = () => listeners.forEach((run) => run());

// True when the same upload can succeed later, so the capture just waits.
const waits = (err: unknown) => err instanceof Offline || err instanceof Retry;

// A capture is never dropped. Without a connection, or when the server cannot
// take it now, it waits. When the server refuses it, it stays with the reason
// until the person removes it.
export async function submit(capture: Capture): Promise<{ photo?: Photo; error?: string }> {
	try {
		return { photo: await upload(capture) };
	} catch (err) {
		const error = waits(err) ? undefined : (err as Error).message;
		await hold(tx("readwrite", (store) => store.add({ ...capture, error })));
		changed();
		return { error };
	}
}

export const queued = () => tx("readonly", (store) => store.count());

// One cursor in one transaction, so a key always comes with its own capture.
export async function pending(): Promise<{ key: number; capture: Capture }[]> {
	const db = await open();
	return new Promise((resolve, reject) => {
		const items: { key: number; capture: Capture }[] = [];
		const request = db.transaction("outbox", "readonly").objectStore("outbox").openCursor();
		request.onsuccess = () => {
			const cursor = request.result;
			if (!cursor) return resolve(items);
			items.push({ key: cursor.key as number, capture: cursor.value });
			cursor.continue();
		};
		request.onerror = () => reject(request.error);
	});
}

// Changes a capture only if it is still in the outbox, in one transaction,
// so an upload that finished in the meantime is not brought back.
async function patch(key: number, change: (capture: Capture) => Capture) {
	const db = await open();
	await new Promise<void>((resolve, reject) => {
		const t = db.transaction("outbox", "readwrite");
		const store = t.objectStore("outbox");
		const request = store.get(key);
		request.onsuccess = () => request.result && store.put(change(request.result), key);
		t.oncomplete = () => resolve();
		t.onerror = t.onabort = () => reject(t.error);
	});
}

export async function setField(key: number, name: string, value: string) {
	await patch(key, (capture) => ({ ...capture, fields: { ...capture.fields, [name]: value } }));
	changed();
}

export async function remove(key: number) {
	await tx("readwrite", (store) => store.delete(key));
	changed();
}

let flushing: Promise<number> | null = null;
const retries = new Set<number>();
let again = false;

// Refused captures are sent again only when the person asks (retry = key).
// A call made while a flush runs joins it: the flush makes one more pass, so
// the retry is not dropped.
export function flush(retry?: number): Promise<number> {
	if (retry !== undefined) retries.add(retry);
	if (flushing) {
		again = true;
		return flushing;
	}
	flushing = run().finally(() => {
		flushing = null;
		changed();
	});
	return flushing;
}

async function run(): Promise<number> {
	let sent = 0;
	do {
		again = false;
		const asked = new Set(retries);
		retries.clear();
		for (const { key } of await pending()) {
			// Read it again: the person may have set its zone since the list was made.
			const capture = await tx<Capture | undefined>("readonly", (store) => store.get(key));
			if (!capture || (capture.error && !asked.has(key))) continue;
			try {
				await upload(capture);
			} catch (err) {
				if (waits(err)) {
					if (capture.error) await patch(key, ({ error: _, ...current }) => current);
					return sent;
				}
				const error = (err as Error).message;
				await patch(key, (current) => ({ ...current, error }));
				continue;
			}
			await tx("readwrite", (store) => store.delete(key));
			sent++;
		}
	} while (again);
	return sent;
}

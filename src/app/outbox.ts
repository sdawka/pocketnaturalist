// Captures made without a connection wait here (IndexedDB) and upload later.

import { api, Offline } from "./api.ts";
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

// A capture is never dropped. Without a connection it waits. When the server
// refuses it, it stays with the reason until the person removes it.
export async function submit(capture: Capture): Promise<{ photo?: Photo; error?: string }> {
	try {
		return { photo: await upload(capture) };
	} catch (err) {
		const error = err instanceof Offline ? undefined : (err as Error).message;
		await tx("readwrite", (store) => store.add({ ...capture, error }));
		changed();
		return { error };
	}
}

export const queued = () => tx("readonly", (store) => store.count());

export async function pending(): Promise<{ key: number; capture: Capture }[]> {
	const keys = await tx("readonly", (store) => store.getAllKeys());
	const captures = await tx<Capture[]>("readonly", (store) => store.getAll());
	return keys.map((key, i) => ({ key: key as number, capture: captures[i] }));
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

let flushing = false;

// Refused captures are sent again only when the person asks (retry = key).
export async function flush(retry?: number): Promise<number> {
	if (flushing) return 0;
	flushing = true;
	let sent = 0;
	try {
		for (const { key, capture } of await pending()) {
			if (capture.error && key !== retry) continue;
			try {
				await upload(capture);
			} catch (err) {
				if (err instanceof Offline) break;
				const error = (err as Error).message;
				await patch(key, (current) => ({ ...current, error }));
				continue;
			}
			await tx("readwrite", (store) => store.delete(key));
			sent++;
		}
	} finally {
		flushing = false;
		changed();
	}
	return sent;
}

// Captures made without a connection wait here (IndexedDB) and upload later.

import { api, Offline } from "./api.ts";
import type { Photo } from "./state.ts";

export interface Capture {
	photo: Blob;
	preview: Blob;
	fields: Record<string, string>;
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

// Returns the saved photo, or null when the capture was queued for later.
export async function submit(capture: Capture): Promise<Photo | null> {
	try {
		return await upload(capture);
	} catch (err) {
		if (!(err instanceof Offline)) throw err;
		await tx("readwrite", (store) => store.add(capture));
		return null;
	}
}

export const queued = () => tx("readonly", (store) => store.count());

let flushing = false;

export async function flush(): Promise<number> {
	if (flushing) return 0;
	flushing = true;
	let sent = 0;
	try {
		for (const key of await tx("readonly", (store) => store.getAllKeys())) {
			const capture = await tx<Capture>("readonly", (store) => store.get(key));
			try {
				await upload(capture);
			} catch (err) {
				if (err instanceof Offline) break;
				// The server refused this one. Keep it and try the others.
				continue;
			}
			await tx("readwrite", (store) => store.delete(key));
			sent++;
		}
	} finally {
		flushing = false;
	}
	return sent;
}

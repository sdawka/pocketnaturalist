export class Offline extends Error {}
// The server could not take the request now, but the same request can
// succeed later: an ended session, a rate limit, or a server fault.
export class Retry extends Error {}

// Work that must finish before the page reloads, such as saving a capture.
let held: Promise<unknown> = Promise.resolve();
export function hold<T>(work: Promise<T>): Promise<T> {
	held = Promise.allSettled([held, work]);
	return work;
}

// An expired Cloudflare Access session answers with a redirect to the login
// page. A full reload lets the browser follow it. The reload waits one task,
// so the caller's error handler can register work with hold() first.
function signInAgain(): never {
	const last = Number(sessionStorage.getItem("reauth") ?? 0);
	if (Date.now() - last > 60_000) {
		sessionStorage.setItem("reauth", String(Date.now()));
		setTimeout(() => held.then(() => location.reload()), 0);
	}
	throw new Retry("Your session ended. Reload the page to sign in again.");
}

export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
	const isJson = init.body !== undefined && typeof init.body === "string";
	let res: Response;
	try {
		res = await fetch(path, { ...init, redirect: "manual", headers: { ...(isJson ? { "Content-Type": "application/json" } : {}), ...init.headers } });
	} catch {
		throw new Offline("No connection");
	}
	if (res.type === "opaqueredirect" || res.status === 401) signInAgain();
	const data = await res.json().catch(() => ({}));
	const message = (data as { error?: string }).error ?? `Request failed (${res.status})`;
	if (res.status === 408 || res.status === 429 || res.status >= 500) throw new Retry(message);
	if (!res.ok) throw new Error(message);
	return data as T;
}

export const get = <T = any>(path: string) => api<T>(path);
export const send = <T = any>(method: string, path: string, body?: unknown) =>
	api<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

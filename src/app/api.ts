export class Offline extends Error {}

// An expired Cloudflare Access session answers with a redirect to the login
// page. A full reload lets the browser follow it.
function signInAgain(): never {
	const last = Number(sessionStorage.getItem("reauth") ?? 0);
	if (Date.now() - last > 60_000) {
		sessionStorage.setItem("reauth", String(Date.now()));
		location.reload();
	}
	throw new Error("Your session ended. Reload the page to sign in again.");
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
	if (!res.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
	return data as T;
}

export const get = <T = any>(path: string) => api<T>(path);
export const send = <T = any>(method: string, path: string, body?: unknown) =>
	api<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

import { createRemoteJWKSet, jwtVerify } from "jose";

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

// Cloudflare Access already blocks requests at the edge. This check makes sure
// a request cannot reach the app by a route that Access does not cover.
export async function verifyAccess(request: Request, env: Env): Promise<boolean> {
	if (!env.ACCESS_AUD) return true; // local development
	const token =
		request.headers.get("Cf-Access-Jwt-Assertion") ??
		/(?:^|;\s*)CF_Authorization=([^;]+)/.exec(request.headers.get("Cookie") ?? "")?.[1];
	if (!token) return false;
	jwks ??= createRemoteJWKSet(new URL(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`));
	try {
		await jwtVerify(token, jwks, { issuer: `https://${env.ACCESS_TEAM_DOMAIN}`, audience: env.ACCESS_AUD });
		return true;
	} catch {
		return false;
	}
}

const encoder = new TextEncoder();

async function digest(text: string): Promise<ArrayBuffer> {
	return crypto.subtle.digest("SHA-256", encoder.encode(text));
}

export async function verifyAgentToken(request: Request, env: Env): Promise<boolean> {
	const given = /^Bearer\s+(.+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
	if (!given || !env.AGENT_TOKEN) return false;
	// Compare digests so the comparison takes the same time for any input.
	return crypto.subtle.timingSafeEqual(await digest(given), await digest(env.AGENT_TOKEN));
}

async function sign(env: Env, message: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", encoder.encode(env.AGENT_TOKEN), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
	return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Chat agents fetch images by plain URL and cannot send headers. A signed,
// short-lived URL lets them see one photo without holding the token.
export async function signedMediaUrl(env: Env, origin: string, photoId: number, variant: "preview" | "original"): Promise<string> {
	const exp = Math.floor(Date.now() / 1000) + 3600;
	const sig = await sign(env, `${photoId}/${variant}/${exp}`);
	return `${origin}/api/agent/media/${photoId}/${variant}?exp=${exp}&sig=${sig}`;
}

export async function verifyMediaSignature(env: Env, photoId: number, variant: string, exp: string, sig: string): Promise<boolean> {
	if (!env.AGENT_TOKEN || !(Number(exp) > Date.now() / 1000)) return false;
	const expected = await sign(env, `${photoId}/${variant}/${exp}`);
	if (!/^[0-9a-f]+$/.test(sig) || sig.length !== expected.length) return false;
	return crypto.subtle.timingSafeEqual(encoder.encode(expected), encoder.encode(sig));
}

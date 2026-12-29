import { Hono } from "hono";
import { handleMcp, openapi, operations } from "./agent.ts";
import { verifyAccess, verifyAgentToken, verifyMediaSignature } from "./auth.ts";
import {
	addEntries, deleteEntry, deletePhoto, exportCsv, getEntry, getPhoto, getSetting, listEntries, listPhotos, listZones,
	NotFound, setSetting, summary, updateEntry,
} from "./catalog.ts";
import { DEFAULT_MODEL, goDeeper, NoKey, tagPhoto } from "./identify.ts";

const app = new Hono<{ Bindings: Env }>();

app.onError((err, c) => {
	if (err instanceof NotFound) return c.json({ error: `${err.message} not found` }, 404);
	if (err instanceof NoKey) return c.json({ error: "Add an OpenRouter API key in Settings first." }, 400);
	console.error(err);
	return c.json({ error: String(err.message ?? err) }, 500);
});

// Uploads are stored and served only as these raster types. Anything else
// could be HTML or SVG that runs script on this origin.
const IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" };

// The type comes from the file's first bytes. Phones do not always report a
// type (or report "image/jpg"), and a declared type can be false.
function sniffImageType(head: Uint8Array): string | null {
	const text = String.fromCharCode(...head.subarray(0, 12));
	if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
	if (text.startsWith("\x89PNG")) return "image/png";
	if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "image/webp";
	if (text.slice(4, 8) === "ftyp" && /^(hei[cxms]|hevc|mif1|msf1)/.test(text.slice(8, 12))) return "image/heic";
	return null;
}

const fileType = async (file: Blob) => sniffImageType(new Uint8Array(await file.slice(0, 12).arrayBuffer()));

function mediaResponse(object: R2ObjectBody, cache: string): Response {
	const stored = object.httpMetadata?.contentType ?? "";
	return new Response(object.body, {
		headers: {
			"Content-Type": stored in IMAGE_TYPES ? stored : "application/octet-stream",
			"Cache-Control": cache,
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "sandbox; default-src 'none'",
		},
	});
}

async function serveMedia(env: Env, photoId: number, variant: string): Promise<Response> {
	const row = await env.DB.prepare("SELECT r2_key, preview_key FROM photos WHERE id = ?").bind(photoId).first<{ r2_key: string; preview_key: string }>();
	const object = row && (await env.MEDIA.get(variant === "original" ? row.r2_key : row.preview_key));
	if (!object) return new Response("Not found", { status: 404 });
	return mediaResponse(object, "private, max-age=86400");
}

// --- Agent API: bearer token. Access is bypassed for these paths. -----------

const agent = new Hono<{ Bindings: Env }>();

agent.get("/openapi.json", (c) => c.json(openapi(new URL(c.req.url).origin)));

agent.get("/media/:id/:variant", async (c) => {
	const { id, variant } = c.req.param();
	const ok = await verifyMediaSignature(c.env, Number(id), variant, c.req.query("exp") ?? "", c.req.query("sig") ?? "");
	return ok ? serveMedia(c.env, Number(id), variant) : c.json({ error: "bad or expired signature" }, 403);
});

agent.use("*", async (c, next) => {
	if (!(await verifyAgentToken(c.req.raw, c.env))) return c.json({ error: "missing or wrong bearer token" }, 401);
	await next();
});

const agentContext = (c: { env: Env; req: { url: string; header: (name: string) => string | undefined } }) => ({
	env: c.env,
	origin: new URL(c.req.url).origin,
	agent: (c.req.header("X-Agent-Name") ?? "api").slice(0, 40),
});

for (const op of operations) {
	agent.on(op.method, op.path.replace(/\{(\w+)\}/g, ":$1"), async (c) => {
		const body = op.method === "GET" ? {} : await c.req.json().catch(() => ({}));
		return c.json((await op.run(agentContext(c), { ...c.req.query(), ...body, ...c.req.param() })) as object);
	});
}

app.route("/api/agent", agent);

app.post("/mcp", async (c) => {
	if (!(await verifyAgentToken(c.req.raw, c.env))) return c.json({ error: "missing or wrong bearer token" }, 401);
	const message = await c.req.json().catch(() => null);
	const ctx = agentContext(c);
	if (Array.isArray(message)) {
		const replies = (await Promise.all(message.map((m) => handleMcp(ctx, m)))).filter(Boolean);
		return replies.length ? c.json(replies) : c.body(null, 202);
	}
	const reply = await handleMcp(ctx, message);
	return reply ? c.json(reply as object) : c.body(null, 202);
});
app.all("/mcp", (c) => c.json({ error: "POST only" }, 405));

// --- App API: Cloudflare Access. --------------------------------------------

app.use("*", async (c, next) => {
	if (!(await verifyAccess(c.req.raw, c.env))) return c.json({ error: "not signed in" }, 401);
	// The Access login is a cookie, so another site could try to send writes
	// with it. Browsers label such requests; refuse any that are not same-origin.
	if (c.req.method !== "GET" && c.req.method !== "HEAD") {
		const origin = c.req.header("Origin");
		const site = c.req.header("Sec-Fetch-Site");
		const foreign = (origin !== undefined && origin !== new URL(c.req.url).origin) || (site !== undefined && site !== "same-origin" && site !== "none");
		if (foreign) return c.json({ error: "cross-site request refused" }, 403);
	}
	await next();
});

app.get("/media/sketch", async (c) => {
	const object = await c.env.MEDIA.get("sketch");
	if (!object) return c.notFound();
	return mediaResponse(object, "private, no-cache");
});
app.get("/media/:id/:variant", (c) => serveMedia(c.env, Number(c.req.param("id")), c.req.param("variant")));

app.get("/api/bootstrap", async (c) => {
	const db = c.env.DB;
	return c.json({
		...(await summary(db)),
		settings: {
			has_openrouter_key: Boolean(await getSetting(db, "openrouter_api_key")),
			openrouter_model: (await getSetting(db, "openrouter_model")) ?? DEFAULT_MODEL,
			has_sketch: Boolean(await c.env.MEDIA.head("sketch")),
		},
	});
});

app.put("/api/settings", async (c) => {
	const body = await c.req.json<{ openrouter_api_key?: string; openrouter_model?: string; area_name?: string }>();
	if (body.openrouter_api_key !== undefined) await setSetting(c.env.DB, "openrouter_api_key", body.openrouter_api_key.trim());
	if (body.openrouter_model !== undefined) await setSetting(c.env.DB, "openrouter_model", body.openrouter_model.trim());
	if (body.area_name?.trim()) await c.env.DB.prepare("UPDATE areas SET name = ? WHERE id = 1").bind(body.area_name.trim()).run();
	return c.json({ ok: true });
});

app.put("/api/sketch", async (c) => {
	const body = await c.req.arrayBuffer();
	const type = sniffImageType(new Uint8Array(body, 0, Math.min(12, body.byteLength)));
	if (!type) return c.json({ error: "Use a JPEG, PNG, WebP or HEIC image." }, 415);
	await c.env.MEDIA.put("sketch", body, { httpMetadata: { contentType: type } });
	return c.json({ ok: true });
});

app.post("/api/zones", async (c) => {
	const { name, layer } = await c.req.json<{ name: string; layer?: string }>();
	if (!name?.trim()) return c.json({ error: "name is required" }, 400);
	await c.env.DB.prepare("INSERT OR IGNORE INTO zones (area_id, name, layer, sort) VALUES (1, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM zones))")
		.bind(name.trim(), layer ?? null)
		.run();
	return c.json(await listZones(c.env.DB));
});
app.patch("/api/zones/:id", async (c) => {
	const { name } = await c.req.json<{ name: string }>();
	await c.env.DB.prepare("UPDATE zones SET name = ? WHERE id = ?").bind(name.trim(), Number(c.req.param("id"))).run();
	return c.json(await listZones(c.env.DB));
});
app.delete("/api/zones/:id", async (c) => {
	await c.env.DB.prepare("DELETE FROM zones WHERE id = ?").bind(Number(c.req.param("id"))).run();
	return c.json(await listZones(c.env.DB));
});

// The save is the fast step: store the photo, answer, then identify in the
// background. The 15-second budget does not depend on the vision model.
app.post("/api/capture", async (c) => {
	const form = await c.req.formData();
	const photo = form.get("photo");
	const preview = form.get("preview") ?? photo;
	if (!(photo instanceof File) || !(preview instanceof File)) return c.json({ error: "photo is required" }, 400);
	const num = (key: string) => (form.get(key) ? Number(form.get(key)) : null);
	const id = crypto.randomUUID();
	const type = await fileType(photo);
	if (!type || (await fileType(preview)) !== "image/jpeg") return c.json({ error: "Use a JPEG, PNG, WebP or HEIC image." }, 415);
	const ext = IMAGE_TYPES[type];
	const r2Key = `photos/${id}.${ext}`;
	const previewKey = `previews/${id}.jpg`;
	// The original bytes go to R2 untouched, so EXIF stays intact.
	await Promise.all([
		c.env.MEDIA.put(r2Key, photo.stream(), { httpMetadata: { contentType: type } }),
		c.env.MEDIA.put(previewKey, preview.stream(), { httpMetadata: { contentType: "image/jpeg" } }),
	]);
	const row = await c.env.DB.prepare(
		`INSERT INTO photos (area_id, zone_id, r2_key, preview_key, lat, lon, accuracy_m, map_x, map_y, taken_at)
		 VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
	)
		.bind(num("zone_id"), r2Key, previewKey, num("lat"), num("lon"), num("accuracy_m"), num("map_x"), num("map_y"), String(form.get("taken_at") || new Date().toISOString()))
		.first<{ id: number }>();
	c.executionCtx.waitUntil(tagPhoto(c.env, row!.id));
	return c.json(await getPhoto(c.env.DB, row!.id), 201);
});

app.get("/api/photos", async (c) => c.json(await listPhotos(c.env.DB, c.req.query())));
app.get("/api/photos/:id", async (c) => c.json(await getPhoto(c.env.DB, Number(c.req.param("id")))));
app.patch("/api/photos/:id", async (c) => {
	const id = Number(c.req.param("id"));
	const body = await c.req.json<{ zone_id?: number | null; map_x?: number | null; map_y?: number | null }>();
	if (body.zone_id !== undefined) {
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE photos SET zone_id = ? WHERE id = ?").bind(body.zone_id, id),
			c.env.DB.prepare("UPDATE observations SET zone_id = ? WHERE photo_id = ?").bind(body.zone_id, id),
		]);
	}
	if (body.map_x !== undefined) await c.env.DB.prepare("UPDATE photos SET map_x = ?, map_y = ? WHERE id = ?").bind(body.map_x, body.map_y ?? null, id).run();
	return c.json(await getPhoto(c.env.DB, id));
});
app.delete("/api/photos/:id", async (c) => {
	await deletePhoto(c.env, Number(c.req.param("id")));
	return c.json({ ok: true });
});
app.post("/api/photos/:id/retag", async (c) => {
	const id = Number(c.req.param("id"));
	await c.env.DB.prepare("UPDATE photos SET tag_status = 'queued', tag_error = NULL WHERE id = ?").bind(id).run();
	c.executionCtx.waitUntil(tagPhoto(c.env, id));
	return c.json(await getPhoto(c.env.DB, id));
});
app.post("/api/photos/:id/entries", async (c) => {
	const entries = await addEntries(c.env.DB, { photoId: Number(c.req.param("id")), source: "manual" }, [{ ...(await c.req.json()), review_status: "confirmed" }]);
	return c.json(entries[0], 201);
});

app.get("/api/entries", async (c) => c.json(await listEntries(c.env.DB, c.req.query())));
app.get("/api/entries/:id", async (c) => c.json(await getEntry(c.env.DB, Number(c.req.param("id")))));
app.patch("/api/entries/:id", async (c) => c.json(await updateEntry(c.env.DB, Number(c.req.param("id")), await c.req.json(), "manual")));
app.delete("/api/entries/:id", async (c) => {
	await deleteEntry(c.env.DB, Number(c.req.param("id")));
	return c.json({ ok: true });
});
app.post("/api/entries/:id/deeper", async (c) => c.json(await goDeeper(c.env, Number(c.req.param("id")))));

app.get("/api/export.csv", async (c) => {
	const csv = await exportCsv(c.env.DB);
	return new Response(csv, {
		headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="pocketnaturalist-${new Date().toISOString().slice(0, 10)}.csv"` },
	});
});

app.post("/api/export/mark-synced", async (c) => {
	await c.env.DB.prepare("UPDATE observations SET sheet_sync_status = 'synced'").run();
	return c.json({ ok: true });
});

app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

export default app;

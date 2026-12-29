// QA Worker (deployed as pnat-qa with `cf deploy --mode qa`).
//
// It serves the same screens as the real app from sample data held in memory.
// It has no database, no bucket, no login and makes no outbound calls, so
// agents can exercise the UI freely. Uploaded images are never stored.
//
// All requests go to one Durable Object, which holds the sample state. Without
// it, two requests could land on two isolates and see different data.

import { DurableObject } from "cloudflare:workers";
import { Hono } from "hono";
import { entryCode } from "./catalog.ts";

type Row = Record<string, any>;

const TAXA: Row[] = [
	{ scientific_name: "Petunia atkinsiana", common_name: "Garden petunia", family: "Solanaceae", kingdom: "Plantae", gbif_key: 2928859 },
	{ scientific_name: "Aglaonema commutatum", common_name: "Chinese evergreen", family: "Araceae", kingdom: "Plantae", gbif_key: 2871201 },
	{ scientific_name: "Philodendron", common_name: "Philodendron", family: "Araceae", kingdom: "Plantae", gbif_key: 2861312 },
	{ scientific_name: "Cycas revoluta", common_name: "Sago palm", family: "Cycadaceae", kingdom: "Plantae", gbif_key: 2683213 },
	{ scientific_name: "Dianthus chinensis", common_name: "China pink", family: "Caryophyllaceae", kingdom: "Plantae", gbif_key: 3085458 },
	{ scientific_name: "Jasminum sambac", common_name: "Arabian jasmine", family: "Oleaceae", kingdom: "Plantae", gbif_key: 3172235 },
	{ scientific_name: "Papilio polytes", common_name: "Common Mormon", family: "Papilionidae", kingdom: "Animalia", gbif_key: 1938069 },
	{ scientific_name: "Coprinellus disseminatus", common_name: "Fairy inkcap", family: "Psathyrellaceae", kingdom: "Fungi", gbif_key: 2534080 },
	{ scientific_name: "Portulaca oleracea", common_name: "Purslane", family: "Portulacaceae", kingdom: "Plantae", gbif_key: 3084009 },
];

const CARD = `## Fun facts
- This is sample text for QA. It is not about a real specimen.
- **Bold** and *italic* text must render.

## Look closer
- Check the underside of a leaf.
- Count the petals.

## Good to know
- Keep away from pets until the identification is confirmed.`;

interface State {
	area: string;
	hasKey: boolean;
	model: string;
	zones: { id: number; name: string }[];
	photos: Row[];
	entries: Row[];
	nextId: number;
	nextPhotoId: number;
}

// Everything a caller sends is coerced to a small, known shape before it is
// stored: this Worker is public and its state is persisted.
const text = (v: unknown, max = 500) => (typeof v === "string" ? v.slice(0, max) : null);
const unit = (v: unknown) => (typeof v === "number" && v >= 0 && v <= 1 ? v : null);
const oneOf = <T extends string>(v: unknown, allowed: T[], fallback: T) => (allowed.includes(v as T) ? (v as T) : fallback);

function seed(): State {
	const zones = ["Balcony", "Front Fence", "Walkway", "Window Steps", "Lawn"].map((name, i) => ({ id: i + 1, name }));
	const s: State = { area: "Sample Home & Yard", hasKey: true, model: "qa/mock-vision", zones, photos: [], entries: [], nextId: 1, nextPhotoId: 1 };
	// [zone, pin, status, entries: [taxon index, confidence, review, extra]]
	const plan: [number, [number, number] | null, string, [number, string, string, Row?][]][] = [
		[1, [0.18, 0.22], "tagged", [[1, "Medium", "needs_review", { candidates: [{ scientific_name: "Dieffenbachia seguine", common_name: "Dumb cane" }] }], [2, "Medium", "needs_review"]]],
		[1, [0.26, 0.3], "tagged", [[5, "Medium", "confirmed", { analysis: CARD, analysis_source: "agent:qa" }]]],
		[2, [0.7, 0.15], "tagged", [[0, "High", "confirmed", { notes: "Purple form, hanging pot." }]]],
		[3, [0.5, 0.5], "tagged", [[0, "High", "confirmed", { notes: "Pink form." }]]],
		[4, [0.8, 0.6], "tagged", [[3, "High", "confirmed"], [4, "High", "confirmed", { quantity: 6 }]]],
		[5, null, "tagged", [[6, "High", "confirmed", { kind: "sighting" }]]],
		[5, [0.4, 0.82], "tagged", [[7, "Low", "needs_review", { quantity: 12 }]]],
		[2, null, "tagged", [[8, "Medium", "needs_review"]]],
		[3, null, "untagged", []],
		[4, null, "error", []],
	];
	plan.forEach(([zoneId, pin, status, entries], i) => {
		const photo = addPhoto(s, zoneId, status, new Date(Date.UTC(2026, 11, 20 + (i % 9), 9, i * 5)).toISOString());
		if (pin) [photo.map_x, photo.map_y] = pin;
		if (status === "error") photo.tag_error = "OpenRouter 502: sample error for QA";
		if (status === "untagged") photo.tag_error = "No OpenRouter key. Waiting for an agent.";
		for (const [taxon, confidence, review, extra] of entries) addEntry(s, photo, TAXA[taxon], { confidence, review_status: review, ...extra });
	});
	return s;
}

function addPhoto(s: State, zoneId: number | null, status: string, takenAt: string): Row {
	const photo: Row = { id: s.nextPhotoId++, area_id: 1, zone_id: zoneId, lat: 26.14, lon: 91.79, accuracy_m: 6, map_x: null, map_y: null, tag_status: status, tag_error: null, taken_at: takenAt, created_at: takenAt };
	s.photos.push(photo);
	return photo;
}

function addEntry(s: State, photo: Row, taxon: Row, extra: Row = {}): Row {
	const entry: Row = {
		id: s.nextId++, photo_id: photo.id, zone_id: photo.zone_id, kind: "specimen", ...taxon, proposed_name: taxon.scientific_name, rank: "SPECIES",
		confidence: "High", candidates: [], quantity: 1, notes: null, analysis: null, analysis_source: null, optional_fields: {},
		id_source: "openrouter:qa/mock-vision", review_status: "confirmed", sheet_sync_status: "pending", observed_at: photo.taken_at, updated_at: photo.taken_at,
		...extra,
	};
	s.entries.push(entry);
	return entry;
}

let state = seed();
let dirty = false;

const knownZone = (id: unknown) => state.zones.find((z) => z.id === id)?.id ?? null;
const zoneName = (id: number | null) => state.zones.find((z) => z.id === id)?.name ?? null;

function shapeEntry(e: Row): Row {
	const photo = state.photos.find((p) => p.id === e.photo_id);
	return { ...e, code: entryCode(e.id), zone: zoneName(e.zone_id), lat: photo?.lat, lon: photo?.lon, accuracy_m: photo?.accuracy_m, map_x: photo?.map_x ?? null, map_y: photo?.map_y ?? null };
}

// A new capture is "identified" 2.5 seconds after upload, like the real flow.
function settle() {
	for (const photo of state.photos) {
		if (photo.tag_status !== "queued" || Date.now() < photo.ready_at) continue;
		photo.tag_status = "tagged";
		dirty = true;
		addEntry(state, photo, TAXA[photo.id % TAXA.length], { confidence: photo.id % 2 ? "High" : "Medium", review_status: photo.id % 2 ? "confirmed" : "needs_review" });
	}
}

function shapePhoto(p: Row): Row {
	const { ready_at: _, ...photo } = p;
	return { ...photo, zone: zoneName(p.zone_id), entries: state.entries.filter((e) => e.photo_id === p.id).map(shapeEntry).reverse() };
}

function zonesWithCounts() {
	return state.zones.map((z, i) => {
		const entries = state.entries.filter((e) => e.zone_id === z.id);
		return { ...z, layer: "outdoor", light_profile: null, sort: i + 1, entries: entries.length, species: new Set(entries.map((e) => e.scientific_name)).size };
	});
}

function summary() {
	settle();
	const groups = new Map<string, Row[]>();
	for (const e of state.entries) groups.set(e.scientific_name, [...(groups.get(e.scientific_name) ?? []), e]);
	const kingdoms = new Map<string, Set<string>>();
	for (const e of state.entries) kingdoms.set(e.kingdom, (kingdoms.get(e.kingdom) ?? new Set()).add(e.scientific_name));
	return {
		qa: true,
		area: { id: 1, name: state.area },
		totals: {
			entries: state.entries.length,
			species: groups.size,
			needs_review: state.entries.filter((e) => e.review_status === "needs_review").length,
			individuals: state.entries.reduce((n, e) => n + e.quantity, 0),
		},
		kingdoms: [...kingdoms].map(([kingdom, species]) => ({ kingdom, species: species.size, entries: state.entries.filter((e) => e.kingdom === kingdom).length })),
		zones: zonesWithCounts(),
		species: [...groups].map(([scientific_name, list], i) => ({
			taxon_id: i + 1, scientific_name, family: list[0].family, kingdom: list[0].kingdom, gbif_key: list[0].gbif_key, common_name: list[0].common_name,
			repeat_count: list.length, total_quantity: list.reduce((n, e) => n + e.quantity, 0),
			zones: [...new Set(list.map((e) => zoneName(e.zone_id)).filter(Boolean))].join(","), first_seen: list[0].observed_at, photo_id: list.at(-1)!.photo_id,
		})).reverse(),
		settings: { has_openrouter_key: state.hasKey, openrouter_model: state.model, has_sketch: true },
	};
}

// --- Placeholder images: drawn as SVG, so no storage is needed. -------------

const svg = (body: string) =>
	new Response(body, { headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-cache", "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'" } });

function photoSvg(id: number): Response {
	const hue = (id * 47) % 360;
	return svg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<rect width="400" height="400" fill="hsl(${hue} 30% 82%)"/>
<path d="M200 330c-90-44-118-134-90-226 100 5 170 67 170 157 0 28-10 54-28 69" fill="hsl(${(hue + 90) % 360} 38% 42%)"/>
<path d="M200 350V196c-15-33-38-56-69-72" fill="none" stroke="hsl(${hue} 30% 22%)" stroke-width="10" stroke-linecap="round"/>
<text x="20" y="44" font-family="system-ui" font-size="26" fill="hsl(${hue} 30% 22%)">QA photo ${id}</text></svg>`);
}

const SKETCH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 600" font-family="system-ui" font-size="22" fill="#4d5a48">
<rect width="900" height="600" fill="#ece7d6"/>
<rect x="40" y="40" width="300" height="200" fill="#d8cfb8"/><text x="60" y="80">Balcony</text>
<rect x="380" y="40" width="480" height="70" fill="#9aa39a"/><text x="400" y="84">Front fence</text>
<rect x="380" y="150" width="140" height="410" fill="#cfc7b2"/><text x="392" y="330">Walkway</text>
<rect x="560" y="150" width="300" height="250" fill="#c9b98a"/><text x="580" y="190">Window steps</text>
<rect x="40" y="280" width="300" height="280" fill="#b9cf9a"/><text x="60" y="320">Lawn</text></svg>`;

// --- The same routes as the app API. ----------------------------------------

export const app = new Hono();

app.onError((err, c) => c.json({ error: String(err.message ?? err) }, 500));

const entryById = (id: string): Row => {
	const entry = state.entries.find((e) => e.id === Number(id));
	if (!entry) throw new Error(`entry ${id} not found`);
	return entry;
};
const photoById = (id: string): Row => {
	const photo = state.photos.find((p) => p.id === Number(id));
	if (!photo) throw new Error(`photo ${id} not found`);
	return photo;
};

app.get("/media/sketch", () => svg(SKETCH));
app.get("/media/:id/:variant", (c) => photoSvg(Number(c.req.param("id"))));

app.get("/api/bootstrap", (c) => c.json(summary()));
app.post("/api/qa/reset", (c) => {
	state = seed();
	return c.json({ ok: true });
});

app.put("/api/settings", async (c) => {
	const body = await c.req.json<Row>();
	if (body.openrouter_api_key !== undefined) state.hasKey = Boolean(body.openrouter_api_key);
	if (body.openrouter_model) state.model = String(body.openrouter_model).slice(0, 80);
	if (body.area_name) state.area = String(body.area_name).slice(0, 80);
	return c.json({ ok: true });
});
app.put("/api/sketch", (c) => c.json({ ok: true }));

app.post("/api/zones", async (c) => {
	const name = String((await c.req.json<Row>()).name ?? "").trim().slice(0, 60);
	if (name && state.zones.length < 30 && !state.zones.some((z) => z.name.toLowerCase() === name.toLowerCase())) {
		state.zones.push({ id: Math.max(0, ...state.zones.map((z) => z.id)) + 1, name });
	}
	return c.json(zonesWithCounts());
});
app.patch("/api/zones/:id", async (c) => {
	const zone = state.zones.find((z) => z.id === Number(c.req.param("id")));
	if (zone) zone.name = String((await c.req.json<Row>()).name ?? zone.name).slice(0, 60);
	return c.json(zonesWithCounts());
});
app.delete("/api/zones/:id", (c) => {
	const id = Number(c.req.param("id"));
	state.zones = state.zones.filter((z) => z.id !== id);
	for (const row of [...state.entries, ...state.photos]) if (row.zone_id === id) row.zone_id = null;
	return c.json(zonesWithCounts());
});

// Only the zone field is taken from the upload. The image is dropped, and
// the placeholder drawing stands in for it.
app.post("/api/capture", async (c) => {
	if (state.photos.length >= 80) state = seed();
	const small = Number(c.req.header("Content-Length")) < 15_000_000;
	const zoneId = small ? knownZone(Number((await c.req.formData().catch(() => null))?.get("zone_id"))) : null;
	const photo = addPhoto(state, zoneId, "queued", new Date().toISOString());
	photo.ready_at = Date.now() + 2500;
	return c.json(shapePhoto(photo), 201);
});

app.get("/api/photos", (c) => {
	settle();
	return c.json([...state.photos].reverse().map(shapePhoto));
});
app.get("/api/photos/:id", (c) => {
	settle();
	return c.json(shapePhoto(photoById(c.req.param("id"))));
});
app.patch("/api/photos/:id", async (c) => {
	const photo = photoById(c.req.param("id"));
	const body = await c.req.json<Row>();
	if (body.map_x !== undefined) {
		const [x, y] = [unit(body.map_x), unit(body.map_y)];
		[photo.map_x, photo.map_y] = x === null || y === null ? [null, null] : [x, y];
	}
	if (body.zone_id !== undefined) {
		photo.zone_id = knownZone(body.zone_id);
		for (const e of state.entries) if (e.photo_id === photo.id) e.zone_id = photo.zone_id;
	}
	return c.json(shapePhoto(photo));
});
app.delete("/api/photos/:id", (c) => {
	const id = Number(c.req.param("id"));
	state.entries = state.entries.filter((e) => e.photo_id !== id);
	state.photos = state.photos.filter((p) => p.id !== id);
	return c.json({ ok: true });
});
app.post("/api/photos/:id/retag", (c) => {
	const photo = photoById(c.req.param("id"));
	state.entries = state.entries.filter((e) => e.photo_id !== photo.id);
	Object.assign(photo, { tag_status: "queued", tag_error: null, ready_at: Date.now() + 2500 });
	return c.json(shapePhoto(photo));
});

app.post("/api/photos/:id/entries", async (c) => {
	const photo = photoById(c.req.param("id"));
	const body = await c.req.json<Row>();
	const [scientific, common] = [text(body.scientific_name, 120)?.trim() || null, text(body.common_name, 120)?.trim() || null];
	if (!scientific && !common) return c.json({ error: "A name is required." }, 400);
	if (state.entries.filter((e) => e.photo_id === photo.id).length >= 6) return c.json({ error: "A photo holds at most 6 entries in QA." }, 400);
	const known = TAXA.find((t) => t.scientific_name.toLowerCase() === scientific?.toLowerCase());
	const taxon = known ?? { scientific_name: scientific ?? common, family: null, kingdom: "Plantae", gbif_key: null };
	const entry = addEntry(state, photo, { ...taxon, common_name: common ?? known?.common_name ?? null }, { confidence: "Medium", id_source: "manual", review_status: "confirmed" });
	if (photo.tag_status !== "tagged") Object.assign(photo, { tag_status: "tagged", tag_error: null });
	return c.json(shapeEntry(entry), 201);
});

app.get("/api/entries", (c) => {
	settle();
	const { q, zone_id, kingdom, review_status } = c.req.query();
	const needle = q?.toLowerCase();
	const rows = state.entries.filter(
		(e) =>
			(!needle || [e.common_name, e.scientific_name, e.family, e.notes].some((v) => String(v ?? "").toLowerCase().includes(needle))) &&
			(!zone_id || e.zone_id === Number(zone_id)) &&
			(!kingdom || e.kingdom === kingdom) &&
			(!review_status || e.review_status === review_status),
	);
	return c.json(rows.map(shapeEntry).reverse());
});
app.get("/api/entries/:id", (c) => {
	settle();
	const entry = state.entries.find((e) => e.id === Number(c.req.param("id")));
	return entry ? c.json(shapeEntry(entry)) : c.json({ error: `entry ${c.req.param("id")} not found` }, 404);
});
app.patch("/api/entries/:id", async (c) => {
	const entry = entryById(c.req.param("id"));
	const body = await c.req.json<Row>();
	if (body.common_name !== undefined) entry.common_name = text(body.common_name, 120);
	if (body.notes !== undefined) entry.notes = text(body.notes);
	if (body.zone_id !== undefined) entry.zone_id = knownZone(body.zone_id);
	if (body.kind !== undefined) entry.kind = oneOf(body.kind, ["specimen", "sighting"], entry.kind);
	if (body.review_status !== undefined) entry.review_status = oneOf(body.review_status, ["needs_review", "confirmed"], entry.review_status);
	if (body.quantity !== undefined) entry.quantity = Math.min(9999, Math.max(1, Math.trunc(Number(body.quantity)) || 1));
	const name = text(body.scientific_name, 120)?.trim();
	if (name) Object.assign(entry, { scientific_name: name, id_source: "manual", gbif_key: null, family: null });
	entry.updated_at = new Date().toISOString();
	return c.json(shapeEntry(entry));
});
app.delete("/api/entries/:id", (c) => {
	state.entries = state.entries.filter((e) => e.id !== Number(c.req.param("id")));
	return c.json({ ok: true });
});
app.post("/api/entries/:id/deeper", (c) => {
	const entry = entryById(c.req.param("id"));
	Object.assign(entry, { analysis: CARD, analysis_source: "openrouter:qa/mock-vision" });
	return c.json(shapeEntry(entry));
});

app.get("/api/export.csv", () => {
	const cell = (v: unknown) => {
		const s = String(v ?? "");
		return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`;
	};
	const lines = ["Entry ID,Common Name,Scientific Name,Zone,Confidence", ...state.entries.map((e) => [entryCode(e.id), e.common_name, e.scientific_name, zoneName(e.zone_id), e.confidence].map(cell).join(","))];
	return new Response(lines.join("\n") + "\n", { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="pnat-qa.csv"' } });
});
app.post("/api/export/mark-synced", (c) => c.json({ ok: true }));

app.all("/api/*", (c) => c.json({ error: "not available in QA" }, 404));

export class QaState extends DurableObject {
	constructor(ctx: DurableObjectState, env: unknown) {
		super(ctx, env as never);
		const saved = ctx.storage.kv.get<State>("state");
		// A state saved by an older build can lack newer fields: start again.
		state = saved?.nextPhotoId ? saved : seed();
	}

	async fetch(request: Request): Promise<Response> {
		const response = await app.fetch(request);
		try {
			if (request.method !== "GET" || dirty) this.ctx.storage.kv.put("state", state);
		} catch {
			// A failed save must not fail the request. Go back to the sample data.
			state = seed();
		}
		dirty = false;
		return response;
	}
}

export default {
	fetch(request, _env, ctx) {
		return (ctx as unknown as { exports: { QaState: DurableObjectNamespace } }).exports.QaState.getByName("main").fetch(request);
	},
} satisfies ExportedHandler;

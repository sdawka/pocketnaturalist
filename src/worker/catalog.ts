// Catalog service: every read and write of the catalog goes through here.
// The app API, the agent API and the MCP endpoint all call these functions.

import { matchTaxon } from "./gbif.ts";

export type Confidence = "High" | "Medium" | "Low";
export type Kind = "specimen" | "sighting";

export interface EntryInput {
	scientific_name?: string | null;
	common_name?: string | null;
	family?: string | null;
	kingdom?: string | null;
	confidence?: string | null;
	kind?: string | null;
	quantity?: number | null;
	notes?: string | null;
	analysis?: string | null;
	candidates?: unknown;
	review_status?: string | null;
	zone_id?: number | null;
	optional_fields?: Record<string, unknown> | null;
}

export interface EntryFilters {
	q?: string;
	zone_id?: number;
	kingdom?: string;
	review_status?: string;
	photo_id?: number;
	photo_ids?: number[];
	limit?: number;
	offset?: number;
}

const ENTRY_SELECT = `
	SELECT o.id, o.photo_id, o.zone_id, z.name AS zone, o.kind, o.common_name,
		COALESCE(t.canonical_name, o.scientific_name) AS scientific_name,
		o.scientific_name AS proposed_name, t.gbif_key, t.rank, t.family, t.kingdom,
		o.confidence, o.candidates, o.quantity, o.notes, o.analysis, o.analysis_source,
		o.optional_fields, o.id_source, o.review_status, o.sheet_sync_status,
		o.observed_at, o.updated_at,
		p.lat, p.lon, p.accuracy_m, p.map_x, p.map_y
	FROM observations o
	LEFT JOIN taxa t ON t.id = o.taxon_id
	LEFT JOIN zones z ON z.id = o.zone_id
	LEFT JOIN photos p ON p.id = o.photo_id`;

export function entryCode(id: number): string {
	return `BIO-${String(id).padStart(3, "0")}`;
}

function shapeEntry(row: Record<string, unknown>) {
	return {
		...row,
		code: entryCode(row.id as number),
		candidates: safeJson(row.candidates, []),
		optional_fields: safeJson(row.optional_fields, {}),
	};
}

function safeJson<T>(value: unknown, fallback: T): T {
	try {
		return typeof value === "string" ? (JSON.parse(value) as T) : fallback;
	} catch {
		return fallback;
	}
}

const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

function normConfidence(value: unknown): Confidence {
	const v = String(value ?? "").toLowerCase();
	return v === "high" ? "High" : v === "low" ? "Low" : "Medium";
}

function normKind(value: unknown): Kind {
	return String(value ?? "").toLowerCase() === "sighting" ? "sighting" : "specimen";
}

function clean(value: unknown): string | null {
	const s = typeof value === "string" ? value.trim() : "";
	return s || null;
}

// Finds or creates the taxon row for a proposed name. GBIF supplies the
// canonical name when it knows the taxon; otherwise the proposed name is kept.
export async function resolveTaxon(
	db: D1Database,
	input: Pick<EntryInput, "scientific_name" | "common_name" | "family" | "kingdom">,
): Promise<number | null> {
	const proposed = clean(input.scientific_name);
	if (!proposed) return null;
	const match = await matchTaxon(proposed, clean(input.kingdom));
	const canonical = match?.canonical_name ?? proposed;

	let row = match
		? await db.prepare("SELECT id, common_names FROM taxa WHERE gbif_key = ?").bind(match.gbif_key).first<TaxonRow>()
		: null;
	row ??= await db.prepare("SELECT id, common_names FROM taxa WHERE canonical_name = ?").bind(canonical).first<TaxonRow>();

	const common = clean(input.common_name);
	if (row) {
		const names = safeJson<string[]>(row.common_names, []);
		if (common && !names.some((n) => n.toLowerCase() === common.toLowerCase())) names.push(common);
		await db
			.prepare(
				`UPDATE taxa SET common_names = ?, gbif_key = COALESCE(gbif_key, ?),
					family = COALESCE(family, ?), kingdom = COALESCE(kingdom, ?) WHERE id = ?`,
			)
			.bind(JSON.stringify(names), match?.gbif_key ?? null, match?.family ?? clean(input.family), match?.kingdom ?? clean(input.kingdom), row.id)
			.run();
		return row.id;
	}
	const created = await db
		.prepare(
			`INSERT INTO taxa (gbif_key, scientific_name, canonical_name, rank, kingdom, family, common_names)
			 VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		)
		.bind(
			match?.gbif_key ?? null,
			match?.scientific_name ?? proposed,
			canonical,
			match?.rank ?? null,
			match?.kingdom ?? clean(input.kingdom),
			match?.family ?? clean(input.family),
			JSON.stringify(common ? [common] : []),
		)
		.first<{ id: number }>();
	return created!.id;
}

interface TaxonRow {
	id: number;
	common_names: string;
}

export async function addEntries(
	db: D1Database,
	opts: { photoId?: number | null; zoneId?: number | null; source: string; observedAt?: string; replace?: boolean },
	items: EntryInput[],
) {
	let zoneId = opts.zoneId ?? null;
	let observedAt = opts.observedAt ?? now();
	if (opts.photoId) {
		const photo = await db.prepare("SELECT zone_id, taken_at FROM photos WHERE id = ?").bind(opts.photoId).first<{ zone_id: number | null; taken_at: string }>();
		if (!photo) throw new NotFound(`photo ${opts.photoId}`);
		zoneId ??= photo.zone_id;
		observedAt = opts.observedAt ?? photo.taken_at;
		if (opts.replace) await db.prepare("DELETE FROM observations WHERE photo_id = ?").bind(opts.photoId).run();
	}
	const ids: number[] = [];
	for (const item of items) {
		const taxonId = await resolveTaxon(db, item);
		const confidence = normConfidence(item.confidence);
		const review = item.review_status === "confirmed" || item.review_status === "needs_review"
			? item.review_status
			: confidence === "High" && taxonId ? "confirmed" : "needs_review";
		const row = await db
			.prepare(
				`INSERT INTO observations (photo_id, zone_id, taxon_id, kind, common_name, scientific_name, confidence,
					candidates, quantity, notes, analysis, analysis_source, optional_fields, id_source, review_status, observed_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
			)
			.bind(
				opts.photoId ?? null,
				item.zone_id ?? zoneId,
				taxonId,
				normKind(item.kind),
				clean(item.common_name),
				clean(item.scientific_name),
				confidence,
				JSON.stringify(Array.isArray(item.candidates) ? item.candidates : []),
				Math.max(1, Math.round(Number(item.quantity) || 1)),
				clean(item.notes),
				clean(item.analysis),
				clean(item.analysis) ? opts.source : null,
				JSON.stringify(item.optional_fields ?? {}),
				opts.source,
				review,
				observedAt,
			)
			.first<{ id: number }>();
		ids.push(row!.id);
	}
	if (opts.photoId) {
		await db.prepare("UPDATE photos SET tag_status = 'tagged', tag_error = NULL WHERE id = ?").bind(opts.photoId).run();
	}
	return Promise.all(ids.map((id) => getEntry(db, id)));
}

export async function updateEntry(db: D1Database, id: number, patch: EntryInput, source: string) {
	const current = await db.prepare("SELECT * FROM observations WHERE id = ?").bind(id).first<Record<string, unknown>>();
	if (!current) throw new NotFound(`entry ${id}`);
	const sets: string[] = [];
	const values: unknown[] = [];
	const set = (column: string, value: unknown) => {
		sets.push(`${column} = ?`);
		values.push(value);
	};
	const renamed = patch.scientific_name !== undefined && clean(patch.scientific_name) !== current.scientific_name;
	if (renamed || (patch.common_name !== undefined && current.taxon_id == null)) {
		const merged = {
			scientific_name: patch.scientific_name ?? (current.scientific_name as string | null),
			common_name: patch.common_name ?? (current.common_name as string | null),
			family: patch.family,
			kingdom: patch.kingdom,
		};
		set("taxon_id", await resolveTaxon(db, merged));
		set("scientific_name", clean(merged.scientific_name));
		set("id_source", source);
	}
	if (patch.common_name !== undefined) set("common_name", clean(patch.common_name));
	if (patch.confidence !== undefined) set("confidence", normConfidence(patch.confidence));
	if (patch.kind !== undefined) set("kind", normKind(patch.kind));
	if (patch.quantity !== undefined) set("quantity", Math.max(1, Math.round(Number(patch.quantity) || 1)));
	if (patch.notes !== undefined) set("notes", clean(patch.notes));
	if (patch.zone_id !== undefined) set("zone_id", patch.zone_id);
	if (patch.candidates !== undefined) set("candidates", JSON.stringify(Array.isArray(patch.candidates) ? patch.candidates : []));
	if (patch.optional_fields !== undefined) set("optional_fields", JSON.stringify(patch.optional_fields ?? {}));
	if (patch.analysis !== undefined) {
		set("analysis", clean(patch.analysis));
		set("analysis_source", clean(patch.analysis) ? source : null);
	}
	if (patch.review_status === "confirmed" || patch.review_status === "needs_review") set("review_status", patch.review_status);
	if (sets.length) {
		set("updated_at", now());
		set("sheet_sync_status", "pending");
		await db.prepare(`UPDATE observations SET ${sets.join(", ")} WHERE id = ?`).bind(...values, id).run();
	}
	return getEntry(db, id);
}

export async function getEntry(db: D1Database, id: number) {
	const row = await db.prepare(`${ENTRY_SELECT} WHERE o.id = ?`).bind(id).first<Record<string, unknown>>();
	if (!row) throw new NotFound(`entry ${id}`);
	return shapeEntry(row);
}

export async function deleteEntry(db: D1Database, id: number) {
	await db.prepare("DELETE FROM observations WHERE id = ?").bind(id).run();
}

export async function listEntries(db: D1Database, f: EntryFilters = {}) {
	const where: string[] = [];
	const values: unknown[] = [];
	if (f.q) {
		const like = `%${f.q}%`;
		where.push("(o.common_name LIKE ? OR o.scientific_name LIKE ? OR t.canonical_name LIKE ? OR t.family LIKE ? OR o.notes LIKE ?)");
		values.push(like, like, like, like, like);
	}
	if (f.zone_id) (where.push("o.zone_id = ?"), values.push(f.zone_id));
	if (f.kingdom === "Unknown") where.push("t.kingdom IS NULL");
	else if (f.kingdom) (where.push("t.kingdom = ? COLLATE NOCASE"), values.push(f.kingdom));
	if (f.review_status) (where.push("o.review_status = ?"), values.push(f.review_status));
	if (f.photo_id) (where.push("o.photo_id = ?"), values.push(f.photo_id));
	// One JSON parameter, not one per id: D1 allows 100 bound parameters a query.
	if (f.photo_ids) (where.push("o.photo_id IN (SELECT value FROM json_each(?))"), values.push(JSON.stringify(f.photo_ids)));
	const limit = Math.min(Math.max(Number(f.limit) || 200, 1), 1000);
	const sql = `${ENTRY_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY o.id DESC LIMIT ? OFFSET ?`;
	const { results } = await db.prepare(sql).bind(...values, limit, Number(f.offset) || 0).all<Record<string, unknown>>();
	return results.map(shapeEntry);
}

export async function getPhoto(db: D1Database, id: number) {
	const photo = await db
		.prepare("SELECT p.*, z.name AS zone FROM photos p LEFT JOIN zones z ON z.id = p.zone_id WHERE p.id = ?")
		.bind(id)
		.first<Record<string, unknown>>();
	if (!photo) throw new NotFound(`photo ${id}`);
	return { ...photo, entries: await listEntries(db, { photo_id: id }) };
}

// status "pending" means: no identification yet (waiting for a key or an agent).
// A photo still "queued" after 2 minutes lost its background run, so it counts too.
export async function listPhotos(db: D1Database, f: { status?: string; limit?: number } = {}) {
	const where = f.status === "pending" ? "WHERE (p.tag_status IN ('untagged', 'error') OR (p.tag_status = 'queued' AND p.created_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-2 minutes')))" : f.status && f.status !== "all" ? "WHERE p.tag_status = ?" : "";
	const values = where.includes("?") ? [f.status] : [];
	const limit = Math.min(Math.max(Number(f.limit) || 50, 1), 1000);
	const { results } = await db
		.prepare(`SELECT p.*, z.name AS zone FROM photos p LEFT JOIN zones z ON z.id = p.zone_id ${where} ORDER BY p.id DESC LIMIT ?`)
		.bind(...values, limit)
		.all<Record<string, unknown>>();
	const entries = await listEntries(db, { photo_ids: results.map((p) => p.id as number), limit: 1000 });
	return results.map((photo) => ({ ...photo, entries: entries.filter((e) => (e as { photo_id?: unknown }).photo_id === photo.id) }));
}

export async function deletePhoto(env: Env, id: number) {
	const photo = await env.DB.prepare("SELECT r2_key, preview_key FROM photos WHERE id = ?").bind(id).first<{ r2_key: string; preview_key: string }>();
	if (!photo) return;
	await env.DB.batch([
		env.DB.prepare("DELETE FROM observations WHERE photo_id = ?").bind(id),
		env.DB.prepare("DELETE FROM photos WHERE id = ?").bind(id),
	]);
	await env.MEDIA.delete([photo.r2_key, photo.preview_key]);
}

export async function listZones(db: D1Database) {
	const { results } = await db
		.prepare(
			`SELECT z.id, z.name, z.layer, z.light_profile, z.sort,
				COUNT(DISTINCT COALESCE(o.taxon_id, -o.id)) AS species, COUNT(o.id) AS entries
			 FROM zones z LEFT JOIN observations o ON o.zone_id = z.id
			 GROUP BY z.id ORDER BY z.sort, z.id`,
		)
		.all();
	return results;
}

export async function summary(db: D1Database) {
	const [totals, kingdoms, species, area] = await db.batch([
		db.prepare(
			`SELECT COUNT(*) AS entries, COUNT(DISTINCT taxon_id) AS species,
				COALESCE(SUM(review_status = 'needs_review'), 0) AS needs_review, COALESCE(SUM(quantity), 0) AS individuals
			 FROM observations`,
		),
		db.prepare(
			`SELECT COALESCE(t.kingdom, 'Unknown') AS kingdom, COUNT(DISTINCT COALESCE(o.taxon_id, -o.id)) AS species, COUNT(*) AS entries
			 FROM observations o LEFT JOIN taxa t ON t.id = o.taxon_id GROUP BY 1 ORDER BY 2 DESC`,
		),
		db.prepare(
			`SELECT t.id AS taxon_id, t.canonical_name AS scientific_name, t.family, t.kingdom, t.gbif_key,
				MIN(o.common_name) AS common_name, COUNT(*) AS repeat_count, SUM(o.quantity) AS total_quantity,
				GROUP_CONCAT(DISTINCT z.name) AS zones, MIN(o.observed_at) AS first_seen, MAX(o.photo_id) AS photo_id
			 FROM observations o JOIN taxa t ON t.id = o.taxon_id LEFT JOIN zones z ON z.id = o.zone_id
			 GROUP BY t.id ORDER BY first_seen DESC`,
		),
		db.prepare("SELECT id, name FROM areas WHERE id = 1"),
	]);
	return {
		area: area.results[0],
		totals: totals.results[0],
		kingdoms: kingdoms.results,
		zones: await listZones(db),
		species: species.results,
	};
}

const CSV_COLUMNS = [
	["Entry ID", "code"], ["Date", "observed_at"], ["Common Name", "common_name"], ["Scientific Name", "scientific_name"],
	["Family", "family"], ["Kingdom", "kingdom"], ["Type", "kind"], ["Zone", "zone"], ["Quantity", "quantity"],
	["Confidence", "confidence"], ["Review", "review_status"], ["GBIF Key", "gbif_key"], ["Lat", "lat"], ["Lon", "lon"],
	["Accuracy m", "accuracy_m"], ["Map X", "map_x"], ["Map Y", "map_y"], ["Notes", "notes"], ["ID Source", "id_source"],
	["Photo ID", "photo_id"],
] as const;

export async function exportCsv(db: D1Database): Promise<string> {
	const entries = (await listEntries(db, { limit: 1000 })).reverse() as Record<string, unknown>[];
	const cell = (v: unknown) => {
		let s = v == null ? "" : String(v);
		// Names and notes can come from an agent or a model. A leading = + - @
		// would run as a formula in a spreadsheet, so make it plain text.
		if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
		return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
	};
	const lines = [CSV_COLUMNS.map(([title]) => title).join(",")];
	for (const e of entries) lines.push(CSV_COLUMNS.map(([, key]) => cell(e[key])).join(","));
	return lines.join("\n") + "\n";
}

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
	const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
	return row?.value ?? null;
}

export async function setSetting(db: D1Database, key: string, value: string | null) {
	if (value == null || value === "") await db.prepare("DELETE FROM settings WHERE key = ?").bind(key).run();
	else await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();
}

export class NotFound extends Error {}

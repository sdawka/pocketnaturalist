import { reactive } from "vue";
import { get } from "./api.ts";

export interface Zone { id: number; name: string; species: number; entries: number }
export interface Entry {
	id: number; code: string; photo_id: number | null; zone_id: number | null; zone: string | null; kind: string;
	common_name: string | null; scientific_name: string | null; family: string | null; kingdom: string | null;
	gbif_key: number | null; confidence: string; candidates: { scientific_name: string; common_name: string }[];
	quantity: number; notes: string | null; analysis: string | null; analysis_source: string | null;
	id_source: string | null; review_status: string; observed_at: string; map_x: number | null; map_y: number | null;
}
export interface Photo { id: number; zone_id: number | null; zone: string | null; tag_status: string; tag_error: string | null; map_x: number | null; map_y: number | null; entries: Entry[] }
export type Tab = "home" | "catalog" | "capture" | "map" | "settings";

export const state = reactive({
	ready: false,
	qa: false,
	error: "",
	tab: "capture" as Tab,
	area: { name: "Home & Yard" },
	totals: { entries: 0, species: 0, needs_review: 0, individuals: 0 },
	kingdoms: [] as { kingdom: string; species: number; entries: number }[],
	zones: [] as Zone[],
	species: [] as any[],
	settings: { has_openrouter_key: false, openrouter_model: "", has_sketch: false },
	zoneId: Number(localStorage.getItem("zone") ?? 0) || null as number | null,
	catalogFilter: { zone_id: null as number | null, kingdom: "", review: false },
	openEntry: null as Entry | null,
	// Bumped after any catalog change so open lists reload.
	version: 0,
});

export async function refresh() {
	try {
		Object.assign(state, await get("/api/bootstrap"));
		state.error = "";
		state.version++;
	} catch (err) {
		state.error = (err as Error).message;
	} finally {
		state.ready = true;
	}
}

export function pickZone(id: number | null) {
	state.zoneId = id;
	localStorage.setItem("zone", String(id ?? ""));
}

export function toast(message: string) {
	state.error = message;
	setTimeout(() => state.error === message && (state.error = ""), 4000);
}
export const SKETCH = "/media/sketch";

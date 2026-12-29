import { reactive } from "vue";
import { get, Offline } from "./api.ts";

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
	// Only for "the app could not load". Other messages are toasts.
	error: "",
	toast: null as { message: string; kind: "info" | "error" } | null,
	offline: false,
	tab: "capture" as Tab,
	shutter: 0,
	area: { name: "Home & Yard" },
	totals: { entries: 0, species: 0, needs_review: 0, individuals: 0 },
	kingdoms: [] as { kingdom: string; species: number; entries: number }[],
	zones: [] as Zone[],
	species: [] as any[],
	settings: { has_openrouter_key: false, openrouter_model: "", has_sketch: false },
	zoneId: Number(localStorage.getItem("zone") ?? 0) || null as number | null,
	catalogFilter: { zone_id: null as number | null, kingdom: "", review: false },
	// A search the Entries tab picks up once when it opens.
	catalogQuery: "",
	openEntry: null as Entry | null,
	entryQueue: [] as number[],
	// Bumped after any catalog change so open lists reload.
	version: 0,
});

function savedBoot() {
	try {
		return JSON.parse(localStorage.getItem("bootstrap") ?? "null");
	} catch {
		return null;
	}
}
// Show the last known data at once. The first request can take seconds.
Object.assign(state, savedBoot() ?? {});

export async function refresh() {
	try {
		const boot = await get("/api/bootstrap");
		Object.assign(state, boot);
		state.error = "";
		state.offline = false;
		state.version++;
		try {
			localStorage.setItem("bootstrap", JSON.stringify(boot));
		} catch {}
	} catch (err) {
		const offline = err instanceof Offline;
		const saved = savedBoot();
		if (saved) Object.assign(state, saved);
		state.offline = offline;
		state.error = saved && offline ? "" : (err as Error).message;
	} finally {
		state.ready = true;
	}
}

export function pickZone(id: number | null) {
	state.zoneId = id;
	localStorage.setItem("zone", String(id ?? ""));
}

export const SKETCH = "/media/sketch";

let toastTimer = 0;
export function toast(message: string, kind: "info" | "error" = "info") {
	clearTimeout(toastTimer);
	state.toast = { message, kind };
	toastTimer = setTimeout(() => (state.toast = null), kind === "error" ? 8000 : 4000);
}
export function dismissToast() {
	clearTimeout(toastTimer);
	state.toast = null;
}

// Navigation. The URL hash holds the tab or the open entry, so the phone's
// Back button and a reload both work. An entry lies over a tab; the tab and
// the review queue ride in history.state.
const HASH: Record<Tab, string> = { home: "overview", catalog: "entries", capture: "capture", map: "map", settings: "setup" };
const tabOf = (hash: string) => (Object.keys(HASH) as Tab[]).find((t) => hash === `#/${HASH[t]}`);
const entryIdOf = (hash: string) => Number(/^#\/entry\/(\d+)$/.exec(hash)?.[1] ?? 0) || null;

export function go(tab: Tab) {
	if (tab === state.tab && !state.openEntry) return;
	moves++;
	history.pushState({ tab }, "", `#/${HASH[tab]}`);
	state.tab = tab;
	state.openEntry = null;
	state.entryQueue = [];
}

// A second entry opened over the first takes its place in history, so one
// Back always returns to the tab.
function show(entry: Entry, queue: number[]) {
	// History can only store plain data, and the queue may be a reactive array.
	queue = [...queue];
	const over = Boolean(history.state?.over);
	const data = { tab: state.tab, queue, over: over || !entryIdOf(location.hash) };
	history[entryIdOf(location.hash) ? "replaceState" : "pushState"](data, "", `#/entry/${entry.id}`);
	state.openEntry = entry;
	state.entryQueue = queue;
}

export function openEntry(entry: Entry, queue: Entry[] = []) {
	show(entry, queue.map((e) => e.id));
}

// Bumped by every navigation, so an entry that arrives late does not reopen
// a sheet the person has left.
let moves = 0;
let closing = false;

export async function openEntryById(id: number, queue: number[] = []) {
	const mine = ++moves;
	try {
		const entry = await get<Entry>(`/api/entries/${id}`);
		if (mine === moves) show(entry, queue);
	} catch (err) {
		toast((err as Error).message, "error");
	}
}

export function closeEntry() {
	moves++;
	if (!entryIdOf(location.hash)) return void (state.openEntry = null);
	if (history.state?.over) {
		// Back is asynchronous. A second Close before it lands must not go back twice.
		if (!closing) history.back();
		closing = true;
		return;
	}
	history.replaceState({ tab: state.tab }, "", `#/${HASH[state.tab]}`);
	state.openEntry = null;
	state.entryQueue = [];
}

export function nextInQueue(): number | null {
	const at = state.openEntry ? state.entryQueue.indexOf(state.openEntry.id) : -1;
	return at < 0 ? null : (state.entryQueue[at + 1] ?? null);
}

async function followUrl() {
	closing = false;
	moves++;
	const id = entryIdOf(location.hash);
	if (!id) {
		state.tab = tabOf(location.hash) ?? "capture";
		state.openEntry = null;
		state.entryQueue = [];
		return;
	}
	state.tab = history.state?.tab ?? state.tab;
	state.entryQueue = history.state?.queue ?? [];
	if (state.openEntry?.id === id) return;
	try {
		const entry = await get<Entry>(`/api/entries/${id}`);
		if (entryIdOf(location.hash) === id) state.openEntry = entry;
	} catch (err) {
		toast((err as Error).message, "error");
		if (entryIdOf(location.hash) === id) closeEntry();
	}
}

addEventListener("popstate", followUrl);
addEventListener("offline", () => (state.offline = true));
followUrl();

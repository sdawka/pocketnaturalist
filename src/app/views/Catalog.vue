<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { get, Offline, send } from "../api.ts";
import { go, openEntry, refresh, state, toast, type Entry } from "../state.ts";

const CACHE = "entries";
const q = ref(state.catalogQuery);
state.catalogQuery = "";
const entries = ref<Entry[]>([]);
const loading = ref(true);
const confirming = ref(0);
const chips = ref<HTMLElement>();
let timer = 0;
let latest = 0;

const title = (e: Entry) => e.common_name ?? e.scientific_name ?? "Not identified yet";
const place = (e: Entry) => [e.zone ?? "No zone", e.family].filter(Boolean).join(", ");

const active = computed(() => {
	const f = state.catalogFilter;
	return [
		f.review ? "Needs review" : "",
		f.kingdom,
		f.zone_id ? (state.zones.find((z) => z.id === f.zone_id)?.name ?? "") : "",
		q.value.trim() ? `"${q.value.trim()}"` : "",
	].filter(Boolean);
});

// The last full list is kept on the phone. With no connection it stands in
// for the server, filtered here.
function saved(): Entry[] {
	const f = state.catalogFilter;
	const needle = q.value.trim().toLowerCase();
	let all: Entry[] = [];
	try {
		all = JSON.parse(localStorage.getItem(CACHE) ?? "[]");
	} catch {}
	if (!Array.isArray(all)) all = [];
	return all.filter(
		(e) =>
			(!f.zone_id || e.zone_id === f.zone_id) &&
			(!f.kingdom || e.kingdom?.toLowerCase() === f.kingdom.toLowerCase()) &&
			(!f.review || e.review_status === "needs_review") &&
			(!needle || [e.common_name, e.scientific_name, e.family, e.notes].some((v) => v?.toLowerCase().includes(needle))),
	);
}

async function load() {
	const f = state.catalogFilter;
	const params = new URLSearchParams();
	if (q.value.trim()) params.set("q", q.value.trim());
	if (f.zone_id) params.set("zone_id", String(f.zone_id));
	if (f.kingdom) params.set("kingdom", f.kingdom);
	if (f.review) params.set("review_status", "needs_review");
	const mine = ++latest;
	const unfiltered = !params.toString();
	params.set("limit", "1000");
	try {
		const rows = await get<Entry[]>(`/api/entries?${params}`);
		if (mine !== latest) return;
		entries.value = rows;
		if (unfiltered) {
			try {
				localStorage.setItem(CACHE, JSON.stringify(rows));
			} catch {}
		}
	} catch (err) {
		if (mine !== latest) return;
		if (err instanceof Offline || state.offline) {
			const kept = saved();
			if (kept.length || !entries.value.length) entries.value = kept;
		} else toast(`The list did not load. ${(err as Error).message}`, "error");
	}
	loading.value = false;
}

function clearFilters() {
	q.value = "";
	state.catalogFilter = { zone_id: null, kingdom: "", review: false };
}

async function confirmRow(e: Entry) {
	confirming.value = e.id;
	try {
		await send("PATCH", `/api/entries/${e.id}`, { review_status: "confirmed" });
		entries.value = entries.value.filter((x) => x.id !== e.id);
		toast(`Confirmed ${title(e)}`);
		refresh();
	} catch (err) {
		toast(`${title(e)} was not confirmed. ${(err as Error).message}`, "error");
	} finally {
		confirming.value = 0;
	}
}

const showZone = () => nextTick(() => chips.value?.querySelector(".zone.on")?.scrollIntoView({ block: "nearest", inline: "center" }));

watch([() => state.catalogFilter, () => state.version], load, { deep: true, immediate: true });
watch(q, () => {
	clearTimeout(timer);
	timer = setTimeout(load, 250);
});
watch([() => state.catalogFilter.zone_id, () => state.zones.length], showZone);
onMounted(showZone);
onBeforeUnmount(() => clearTimeout(timer));
// A zone that was removed must not stay as a hidden filter.
watch(
	() => state.zones,
	(zones) => {
		const id = state.catalogFilter.zone_id;
		if (id && state.ready && !zones.some((z) => z.id === id)) state.catalogFilter.zone_id = null;
	},
	{ immediate: true },
)
</script>

<template>
	<section>
		<header class="bar">
			<h2>Entries</h2>
			<input v-model="q" type="search" placeholder="Search name, family, notes" aria-label="Search entries" />
		</header>
		<div ref="chips" class="chips scroll" role="group" aria-label="Filters">
			<button class="chip" :class="{ on: state.catalogFilter.review }" :aria-pressed="state.catalogFilter.review" @click="state.catalogFilter.review = !state.catalogFilter.review">Needs review</button>
			<button
				v-for="k in state.kingdoms"
				:key="k.kingdom"
				class="chip"
				:class="{ on: state.catalogFilter.kingdom === k.kingdom }"
				:aria-pressed="state.catalogFilter.kingdom === k.kingdom"
				@click="state.catalogFilter.kingdom = state.catalogFilter.kingdom === k.kingdom ? '' : k.kingdom"
			>
				{{ k.kingdom }}
			</button>
			<button
				v-for="z in state.zones"
				:key="z.id"
				class="chip zone"
				:class="{ on: state.catalogFilter.zone_id === z.id }"
				:aria-pressed="state.catalogFilter.zone_id === z.id"
				@click="state.catalogFilter.zone_id = state.catalogFilter.zone_id === z.id ? null : z.id"
			>
				{{ z.name }}
			</button>
		</div>
		<p v-if="active.length" class="filters">
			<span>Showing {{ entries.length }}: {{ active.join(", ") }}</span>
			<button class="link" @click="clearFilters">Clear filters</button>
		</p>

		<p v-if="loading && !entries.length" class="empty" role="status">Loading entries…</p>
		<div v-else-if="!entries.length && active.length" class="empty entries-empty">
			<p>No matches.</p>
			<button @click="clearFilters">Clear filters</button>
		</div>
		<div v-else-if="!entries.length" class="empty entries-empty">
			<p v-if="state.offline">Offline. No list is saved on this phone yet.</p>
			<template v-else>
				<p>Nothing here yet. Photograph something to start.</p>
				<button class="primary" @click="go('capture')">Go to Capture</button>
			</template>
		</div>
		<ul v-else class="entries">
			<li v-for="e in entries" :key="e.id" class="entry">
				<button class="row" @click="openEntry(e, entries)">
					<img v-if="e.photo_id" :src="`/media/${e.photo_id}/preview`" loading="lazy" alt="" />
					<span class="names">
						<b>{{ title(e) }}</b>
						<em v-if="e.common_name && e.scientific_name">{{ e.scientific_name }}</em>
						<small>{{ place(e) }}</small>
						<small class="meta">
							<span class="tag" :class="e.review_status === 'confirmed' ? 'ok' : 'review'">{{ e.review_status === "confirmed" ? "Confirmed" : "Needs review" }}</span>
							<span v-if="e.review_status !== 'confirmed' && e.confidence === 'Low'">Low confidence</span>
						</small>
					</span>
					<span class="code">{{ e.code }}</span>
				</button>
				<button v-if="state.catalogFilter.review && e.review_status !== 'confirmed'" class="confirm" :disabled="confirming === e.id" :aria-label="`Confirm ${title(e)}`" @click="confirmRow(e)">Confirm</button>
			</li>
		</ul>
	</section>
</template>

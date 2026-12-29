<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { get, Offline } from "../api.ts";
import { go, openEntry, SKETCH, state, toast, type Entry, type Photo } from "../state.ts";

const photos = ref<Photo[]>([]);
const loaded = ref(false);
const zoneId = ref<number | null>(null);
const selected = ref<Photo | null>(null);

async function load() {
	try {
		photos.value = await get<Photo[]>("/api/photos?limit=1000");
		if (selected.value) selected.value = photos.value.find((p) => p.id === selected.value!.id) ?? null;
	} catch (err) {
		if (!(err instanceof Offline)) toast((err as Error).message, "error");
	}
	loaded.value = true;
}
watch(() => state.version, load, { immediate: true });

const shown = computed(() => photos.value.filter((p) => !zoneId.value || p.zone_id === zoneId.value));
const pinned = computed(() => shown.value.filter((p) => p.map_x != null && p.map_y != null && p.entries.length));
const unpinned = computed(() => shown.value.filter((p) => (p.map_x == null || p.map_y == null) && p.entries.length));
const unidentified = computed(() => shown.value.filter((p) => !p.entries.length));

const name = (e: Entry) => e.common_name ?? e.scientific_name ?? "Not identified yet";
const zoneOf = (p: Photo) => p.zone ?? "No zone";
const pinLabel = (p: Photo) => `${p.entries.map(name).join(", ")}, ${zoneOf(p)}`;
const waiting = (p: Photo) => (p.tag_status === "error" ? "Identification failed" : p.tag_status === "queued" ? "Waiting for identification" : "Not identified");

function pickZone(id: number | null) {
	zoneId.value = id;
	selected.value = null;
}
function tapPin(p: Photo) {
	if (p.entries.length === 1) return openEntry(p.entries[0], p.entries);
	selected.value = selected.value?.id === p.id ? null : p;
}
</script>

<template>
	<section>
		<header class="bar"><h2>Map</h2></header>
		<div class="chips scroll">
			<button class="chip" :class="{ on: !zoneId }" :aria-pressed="!zoneId" @click="pickZone(null)">All</button>
			<button v-for="z in state.zones" :key="z.id" class="chip" :class="{ on: zoneId === z.id }" :aria-pressed="zoneId === z.id" @click="pickZone(z.id)">{{ z.name }}</button>
		</div>

		<div v-if="!state.settings.has_sketch" class="empty">
			<p>Add a sketch of your home in Setup to place pins.</p>
			<button class="primary" @click="go('settings')">Go to Setup</button>
		</div>
		<template v-else>
			<div class="sketch">
				<img :src="SKETCH" alt="Sketch of your home" />
				<button
					v-for="p in pinned"
					:key="p.id"
					class="pin-hit"
					:aria-label="pinLabel(p)"
					:aria-expanded="p.entries.length > 1 ? selected?.id === p.id : undefined"
					:style="{ left: `${p.map_x! * 100}%`, top: `${p.map_y! * 100}%` }"
					@click="tapPin(p)"
				>
					<i class="pin" :class="{ on: selected?.id === p.id }" />
				</button>
			</div>
			<div v-if="selected" class="chooser">
				<p>
					<b>{{ selected.entries.length }} entries in this photo</b>
					<button class="link" @click="selected = null">Close</button>
				</p>
				<button v-for="e in selected.entries" :key="e.id" class="row" @click="openEntry(e, selected.entries)">
					<img :src="`/media/${selected.id}/preview`" alt="" />
					<span class="names"><b>{{ name(e) }}</b><small>{{ zoneOf(selected) }}</small></span>
				</button>
			</div>
			<p v-if="loaded && !pinned.length && !state.offline" class="muted">No pins yet. Open an entry to place its pin.</p>

			<template v-if="unpinned.length">
				<h3 class="section">Not pinned yet ({{ unpinned.length }})</h3>
				<p class="muted">Open an entry to place its pin.</p>
				<template v-for="p in unpinned" :key="p.id">
					<button v-for="e in p.entries" :key="e.id" class="row" @click="openEntry(e, p.entries)">
						<img :src="`/media/${p.id}/preview`" loading="lazy" alt="" />
						<span class="names"><b>{{ name(e) }}</b><small>{{ zoneOf(p) }}</small></span>
					</button>
				</template>
			</template>
		</template>

		<template v-if="unidentified.length">
			<h3 class="section">Not identified yet ({{ unidentified.length }})</h3>
			<p class="muted">These photos have no entries yet.</p>
			<button @click="go('capture')">Go to Capture</button>
			<div v-for="p in unidentified" :key="p.id" class="row">
				<img :src="`/media/${p.id}/preview`" loading="lazy" alt="" />
				<span class="names"><b>{{ waiting(p) }}</b><small>{{ zoneOf(p) }}</small></span>
			</div>
		</template>
	</section>
</template>

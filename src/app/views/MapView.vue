<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { get } from "../api.ts";
import { go, openEntry, SKETCH, state, type Photo } from "../state.ts";

const photos = ref<Photo[]>([]);
const zoneId = ref<number | null>(null);
const selected = ref<Photo | null>(null);

watch(() => state.version, async () => (photos.value = await get<Photo[]>("/api/photos?limit=200").catch(() => photos.value)), { immediate: true });

const shown = computed(() => photos.value.filter((p) => !zoneId.value || p.zone_id === zoneId.value));
const pinned = computed(() => shown.value.filter((p) => p.map_x != null && p.map_y != null));
const unpinned = computed(() => shown.value.filter((p) => p.map_x == null && p.entries.length));
const title = (p: Photo) => p.entries.map((e) => e.common_name ?? e.scientific_name ?? "Unknown").join(" + ") || "Not identified";
</script>

<template>
	<section>
		<header class="bar"><h2>Map</h2></header>
		<div v-if="!state.settings.has_sketch" class="empty">
			<p>Add a sketch or a wide photo of your yard, then pin each entry on it.</p>
			<button class="primary" @click="go('settings')">Add a yard sketch</button>
		</div>
		<template v-else>
			<div class="chips scroll">
				<button class="chip" :class="{ on: !zoneId }" @click="zoneId = null">All</button>
				<button v-for="z in state.zones" :key="z.id" class="chip" :class="{ on: zoneId === z.id }" @click="zoneId = z.id">{{ z.name }}</button>
			</div>
			<div class="sketch" @click="selected = null">
				<img :src="SKETCH" alt="Yard sketch" />
				<i v-for="p in pinned" :key="p.id" class="pin" :class="{ on: selected?.id === p.id }" :style="{ left: `${p.map_x! * 100}%`, top: `${p.map_y! * 100}%` }" @click.stop="selected = p" />
			</div>
			<button v-if="selected" class="row" @click="selected.entries[0] && openEntry(selected.entries[0])">
				<img :src="`/media/${selected.id}/preview`" alt="" />
				<span class="names"><b>{{ title(selected) }}</b><small>{{ selected.zone ?? "no zone" }}</small></span>
			</button>
			<p class="label">Not pinned yet ({{ unpinned.length }})</p>
			<button v-for="p in unpinned" :key="p.id" class="row" @click="openEntry(p.entries[0])">
				<img :src="`/media/${p.id}/preview`" loading="lazy" alt="" />
				<span class="names"><b>{{ title(p) }}</b><small>{{ p.zone ?? "no zone" }} · open to pin</small></span>
			</button>
		</template>
	</section>
</template>

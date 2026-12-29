<script setup lang="ts">
import { ref, watch } from "vue";
import { get } from "../api.ts";
import { openEntry, state, type Entry } from "../state.ts";

const q = ref("");
const entries = ref<Entry[]>([]);
const loading = ref(true);
let timer = 0;

async function load() {
	const f = state.catalogFilter;
	const params = new URLSearchParams();
	if (q.value) params.set("q", q.value);
	if (f.zone_id) params.set("zone_id", String(f.zone_id));
	if (f.kingdom) params.set("kingdom", f.kingdom);
	if (f.review) params.set("review_status", "needs_review");
	entries.value = await get<Entry[]>(`/api/entries?${params}`).catch(() => entries.value);
	loading.value = false;
}

watch([() => state.catalogFilter, () => state.version], load, { deep: true, immediate: true });
watch(q, () => {
	clearTimeout(timer);
	timer = setTimeout(load, 250);
});
</script>

<template>
	<section>
		<header class="bar">
			<h2>Catalog</h2>
			<input v-model="q" type="search" placeholder="Search name, family, notes" />
		</header>
		<div class="chips scroll">
			<button class="chip" :class="{ on: state.catalogFilter.review }" @click="state.catalogFilter.review = !state.catalogFilter.review">To review</button>
			<button v-for="k in state.kingdoms" :key="k.kingdom" class="chip" :class="{ on: state.catalogFilter.kingdom === k.kingdom }" @click="state.catalogFilter.kingdom = state.catalogFilter.kingdom === k.kingdom ? '' : k.kingdom">
				{{ k.kingdom }}
			</button>
			<button v-for="z in state.zones" :key="z.id" class="chip" :class="{ on: state.catalogFilter.zone_id === z.id }" @click="state.catalogFilter.zone_id = state.catalogFilter.zone_id === z.id ? null : z.id">
				{{ z.name }}
			</button>
		</div>

		<p v-if="!loading && !entries.length" class="empty">Nothing here yet. Photograph a plant to start the catalog.</p>
		<button v-for="e in entries" :key="e.id" class="row" @click="openEntry(e)">
			<img v-if="e.photo_id" :src="`/media/${e.photo_id}/preview`" loading="lazy" alt="" />
			<span class="names">
				<b>{{ e.common_name ?? "Unknown" }}</b>
				<em>{{ e.scientific_name ?? "not identified" }}</em>
				<small>{{ e.code }} · {{ e.zone ?? "no zone" }}<template v-if="e.family"> · {{ e.family }}</template></small>
			</span>
			<i class="dot" :class="e.review_status === 'confirmed' ? 'High' : e.confidence" />
		</button>
	</section>
</template>

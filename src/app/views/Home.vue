<script setup lang="ts">
import { go, state } from "../state.ts";

function openEntries(filter: Partial<typeof state.catalogFilter> = {}, query = "") {
	state.catalogQuery = query;
	state.catalogFilter = { zone_id: null, kingdom: "", review: false, ...filter };
	go("catalog");
}
const widest = () => Math.max(1, ...state.zones.map((z) => Number(z.species)));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`;
const speciesMeta = (s: any) => [s.family, s.zones?.replaceAll(",", ", ")].filter(Boolean).join(", ");
</script>

<template>
	<section>
		<header class="masthead">
			<p class="eyebrow">{{ state.area.name }}</p>
			<h1>{{ state.totals.species }} <span>species</span></h1>
			<p class="sub">{{ plural(state.totals.entries, "entry", "entries") }}, {{ plural(state.totals.individuals, "individual") }}</p>
		</header>

		<button v-if="state.totals.needs_review" class="notice" @click="openEntries({ review: true })">
			{{ state.totals.needs_review }} {{ Number(state.totals.needs_review) === 1 ? "needs" : "need" }} review
		</button>

		<div v-if="state.ready && !state.totals.entries" class="empty">
			<p>Nothing recorded yet.</p>
			<button class="primary" @click="go('capture')">Capture a photo</button>
		</div>

		<h3 class="section">Zones</h3>
		<div v-if="state.ready && !state.zones.length" class="empty">
			<p>No zones yet. Add one in Setup.</p>
			<button @click="go('settings')">Go to Setup</button>
		</div>
		<button v-for="z in state.zones" :key="z.id" class="bar-row" :aria-label="`${z.name}, ${plural(z.species, 'species', 'species')}. Show entries`" @click="openEntries({ zone_id: z.id })">
			<span>{{ z.name }}</span>
			<i :style="{ width: `${(Number(z.species) / widest()) * 100}%` }" />
			<b>{{ z.species }}</b>
		</button>

		<template v-if="state.kingdoms.length">
			<h3 class="section">Kingdoms</h3>
			<div class="chips">
				<button v-for="k in state.kingdoms" :key="k.kingdom" class="chip" :aria-label="`${k.kingdom}, ${plural(k.species, 'species', 'species')}. Show entries`" @click="openEntries({ kingdom: k.kingdom })">
					{{ k.kingdom }} <b>{{ k.species }}</b>
				</button>
			</div>
		</template>

		<template v-if="state.species.length">
			<h3 class="section">Species</h3>
			<button v-for="s in state.species" :key="s.taxon_id" class="row" :aria-label="`${s.common_name ?? s.scientific_name}. Show entries`" @click="openEntries({}, s.scientific_name)">
				<img v-if="s.photo_id" :src="`/media/${s.photo_id}/preview`" loading="lazy" alt="" />
				<span class="names">
					<b>{{ s.common_name ?? s.scientific_name }}</b>
					<em>{{ s.scientific_name }}</em>
					<small>{{ speciesMeta(s) }}</small>
				</span>
				<span v-if="s.repeat_count > 1" class="count">{{ s.repeat_count }} entries</span>
			</button>
		</template>
	</section>
</template>

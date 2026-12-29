<script setup lang="ts">
import { state } from "../state.ts";

function openZone(id: number) {
	state.catalogFilter = { zone_id: id, kingdom: "", review: false };
	state.tab = "catalog";
}
function openReview() {
	state.catalogFilter = { zone_id: null, kingdom: "", review: true };
	state.tab = "catalog";
}
const widest = () => Math.max(1, ...state.zones.map((z) => Number(z.species)));
</script>

<template>
	<section>
		<header class="masthead">
			<p class="eyebrow">{{ state.area.name }}</p>
			<h1>{{ state.totals.species }} <span>species</span></h1>
			<p class="sub">{{ state.totals.entries }} entries · {{ state.totals.individuals }} individuals</p>
		</header>

		<button v-if="state.totals.needs_review" class="notice" @click="openReview">{{ state.totals.needs_review }} entries need a second look →</button>

		<p class="label">By zone</p>
		<p v-if="!state.zones.length" class="empty">Add zones on the Capture tab.</p>
		<button v-for="z in state.zones" :key="z.id" class="bar-row" @click="openZone(z.id)">
			<span>{{ z.name }}</span>
			<i :style="{ width: `${(Number(z.species) / widest()) * 100}%` }" />
			<b>{{ z.species }}</b>
		</button>

		<p class="label">By kingdom</p>
		<div class="chips">
			<span v-for="k in state.kingdoms" :key="k.kingdom" class="chip static">{{ k.kingdom }} <b>{{ k.species }}</b></span>
		</div>

		<p class="label">Species</p>
		<div v-for="s in state.species" :key="s.taxon_id" class="row static">
			<img v-if="s.photo_id" :src="`/media/${s.photo_id}/preview`" loading="lazy" alt="" />
			<span class="names">
				<b>{{ s.common_name ?? s.scientific_name }}</b>
				<em>{{ s.scientific_name }}</em>
				<small>{{ s.family }}<template v-if="s.zones"> · {{ s.zones.replaceAll(",", ", ") }}</template></small>
			</span>
			<b v-if="s.repeat_count > 1" class="count">×{{ s.repeat_count }}</b>
		</div>
	</section>
</template>

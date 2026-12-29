<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { send } from "../api.ts";
import { refresh, state, toast, type Entry } from "../state.ts";
import PinPad from "./PinPad.vue";

const entry = computed(() => state.openEntry!);
const form = reactive({ ...pick(entry.value) });
const busy = ref("");
const pinning = ref(false);

function pick(e: Entry) {
	return { common_name: e.common_name ?? "", scientific_name: e.scientific_name ?? "", zone_id: e.zone_id, kind: e.kind, quantity: e.quantity, notes: e.notes ?? "" };
}

async function run(label: string, work: () => Promise<Entry | void>, close = false) {
	busy.value = label;
	try {
		const updated = await work();
		if (updated) {
			state.openEntry = updated;
			Object.assign(form, pick(updated));
		}
		await refresh();
		if (close) state.openEntry = null;
	} catch (err) {
		toast((err as Error).message);
	} finally {
		busy.value = "";
	}
}

// An unchanged name is not sent, so a plain Confirm keeps the proposed name and its source.
function save(extra: Record<string, unknown> = {}, close = false) {
	const { scientific_name, ...rest } = form;
	const renamed = scientific_name !== (entry.value.scientific_name ?? "") ? { scientific_name } : {};
	return run("save", () => send<Entry>("PATCH", `/api/entries/${entry.value.id}`, { ...rest, ...renamed, ...extra }), close);
}

function useCandidate(c: { scientific_name: string; common_name: string }) {
	form.scientific_name = c.scientific_name;
	form.common_name = c.common_name;
}

function remove() {
	if (confirm(`Delete ${entry.value.code}?`)) run("delete", () => send("DELETE", `/api/entries/${entry.value.id}`), true);
}

async function pin(point: { x: number; y: number }) {
	pinning.value = false;
	await send("PATCH", `/api/photos/${entry.value.photo_id}`, { map_x: point.x, map_y: point.y });
	toast("Pinned on the map");
	refresh();
}

// Small, safe Markdown: escape first, then headings, bullets, bold, italic.
const analysisHtml = computed(() =>
	(entry.value.analysis ?? "")
		.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)
		.replace(/^#+\s*(.+)$/gm, "<h4>$1</h4>")
		.replace(/^\s*[-*]\s+(.+)$/gm, "<li>$1</li>")
		.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
		.replace(/\*(.+?)\*/g, "<i>$1</i>")
		.replace(/\n{2,}/g, "<br>"),
);
</script>

<template>
	<div class="scrim" @click.self="state.openEntry = null">
		<aside class="sheet">
			<button class="close" @click="state.openEntry = null">Close</button>
			<img v-if="entry.photo_id" class="hero" :src="`/media/${entry.photo_id}/preview`" alt="" />
			<p class="eyebrow">
				{{ entry.code }} · {{ entry.confidence }} confidence
				<template v-if="entry.gbif_key"> · <a :href="`https://www.gbif.org/species/${entry.gbif_key}`" target="_blank" rel="noopener">GBIF</a></template>
			</p>

			<label>Common name <input v-model="form.common_name" /></label>
			<label>Scientific name <input v-model="form.scientific_name" class="sci" autocapitalize="none" /></label>
			<div v-if="entry.candidates.length" class="chips">
				<button v-for="c in entry.candidates" :key="c.scientific_name" class="chip dashed" @click="useCandidate(c)">or {{ c.scientific_name }}</button>
			</div>
			<div class="pair">
				<label>Zone
					<select v-model="form.zone_id">
						<option :value="null">No zone</option>
						<option v-for="z in state.zones" :key="z.id" :value="z.id">{{ z.name }}</option>
					</select>
				</label>
				<label>Count <input v-model.number="form.quantity" type="number" min="1" inputmode="numeric" /></label>
			</div>
			<div class="seg">
				<button :class="{ on: form.kind === 'specimen' }" @click="form.kind = 'specimen'">Lives here</button>
				<button :class="{ on: form.kind === 'sighting' }" @click="form.kind = 'sighting'">Visitor</button>
			</div>
			<label>Notes <textarea v-model="form.notes" rows="2" /></label>

			<div class="actions">
				<button class="primary" :disabled="!!busy" @click="save({ review_status: 'confirmed' }, true)">
					{{ entry.review_status === "confirmed" ? "Save" : "Confirm" }}
				</button>
				<button v-if="state.settings.has_sketch && entry.photo_id" :disabled="!!busy" @click="pinning = true">Pin on map</button>
				<button class="danger" :disabled="!!busy" @click="remove">Delete</button>
			</div>

			<section class="deeper">
				<div v-if="entry.analysis" class="analysis" v-html="analysisHtml" />
				<small v-if="entry.analysis" class="muted">From {{ entry.analysis_source }}</small>
				<button v-if="state.settings.has_openrouter_key" :disabled="!!busy" @click="run('deeper', () => send<Entry>('POST', `/api/entries/${entry.id}/deeper`))">
					{{ busy === "deeper" ? "Thinking…" : entry.analysis ? "Ask again" : "Go deeper" }}
				</button>
			</section>
		</aside>
		<PinPad v-if="pinning" :x="entry.map_x" :y="entry.map_y" @pick="pin" @close="pinning = false" />
	</div>
</template>

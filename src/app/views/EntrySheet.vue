<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { get, Offline, send } from "../api.ts";
import Sheet from "../Sheet.vue";
import { closeEntry, nextInQueue, openEntryById, refresh, state, toast, type Entry, type Photo } from "../state.ts";
import PinPad from "./PinPad.vue";

// App.vue keys this sheet by entry id, so one instance shows one entry.
const entry = ref<Entry>(state.openEntry!);
const form = reactive({ ...pick(entry.value) });
const busy = ref("");
const pinning = ref(false);
const deleting = ref(false);
const adding = ref(false);
const added = reactive({ scientific_name: "", common_name: "" });
const siblings = ref<Entry[]>([]);
const keep = ref<HTMLElement>();
const url = `/api/entries/${entry.value.id}`;
// True when the edits must not be saved on the way out: discarded, or the entry is gone.
let dropped = false;

const nameOf = (e: Entry) => e.common_name ?? e.scientific_name ?? "Not identified yet";
const title = computed(() => nameOf(entry.value));
const needsReview = computed(() => entry.value.review_status !== "confirmed");
const next = computed(() => nextInQueue());
const position = computed(() => (state.entryQueue.length > 1 ? state.entryQueue.indexOf(entry.value.id) + 1 : 0));

function pick(e: Entry) {
	return { common_name: e.common_name ?? "", scientific_name: e.scientific_name ?? "", zone_id: e.zone_id, kind: e.kind, quantity: e.quantity, notes: e.notes ?? "" };
}

// Only changed fields are sent, so a plain Confirm keeps the proposed name and its source.
function changes() {
	const was = pick(entry.value) as Record<string, unknown>;
	return Object.fromEntries(Object.entries(form).filter(([key, value]) => value !== was[key]));
}
const dirty = computed(() => Object.keys(changes()).length > 0);

function show(updated: Entry, reset = true) {
	entry.value = updated;
	if (state.openEntry?.id === updated.id) state.openEntry = updated;
	if (reset) Object.assign(form, pick(updated));
}

async function run(label: string, work: () => Promise<unknown>): Promise<boolean> {
	busy.value = label;
	try {
		await work();
		return true;
	} catch (err) {
		toast((err as Error).message, "error");
		return false;
	} finally {
		busy.value = "";
	}
}

const patch = (extra: Record<string, unknown> = {}) => run("save", async () => show(await send<Entry>("PATCH", url, { ...changes(), ...extra })));

async function save() {
	if (!(await patch())) return;
	toast(`Saved ${title.value}`);
	refresh();
}

async function confirmEntry() {
	if (!(await patch({ review_status: "confirmed" }))) return;
	if (next.value) {
		refresh();
		return step();
	}
	const name = title.value;
	await refresh();
	closeEntry();
	toast(state.totals.needs_review ? `Confirmed ${name}` : "All reviewed");
}

// Unsaved edits ride along: they are saved when this sheet goes away.
async function step(id = next.value) {
	if (!id) return;
	busy.value = "next";
	await openEntryById(id, state.entryQueue);
	busy.value = "";
}

function discard() {
	dropped = true;
	closeEntry();
}

function useCandidate(c: { scientific_name: string; common_name: string }) {
	form.scientific_name = c.scientific_name;
	form.common_name = c.common_name;
}

function askDelete() {
	deleting.value = true;
	nextTick(() => keep.value?.focus());
}

async function remove() {
	const name = title.value;
	dropped = true;
	if (!(await run("delete", () => send("DELETE", url)))) return void (dropped = false);
	closeEntry();
	toast(`Deleted ${name}`);
	refresh();
}

async function addAnother() {
	const body = { scientific_name: added.scientific_name.trim() || undefined, common_name: added.common_name.trim() || undefined };
	if (!body.scientific_name && !body.common_name) return toast("Type a name first.", "error");
	busy.value = "add";
	try {
		const created = await send<Entry>("POST", `/api/photos/${entry.value.photo_id}/entries`, body);
		toast(`Added ${nameOf(created)}`);
		refresh();
		await openEntryById(created.id, state.entryQueue);
	} catch (err) {
		toast((err as Error).message, "error");
	} finally {
		busy.value = "";
	}
}

async function pin(point: { x: number; y: number }) {
	pinning.value = false;
	if (!(await run("pin", () => send("PATCH", `/api/photos/${entry.value.photo_id}`, { map_x: point.x, map_y: point.y })))) return;
	show({ ...entry.value, map_x: point.x, map_y: point.y }, false);
	toast("Pinned on the map");
	refresh();
}

const deeper = () => run("deeper", async () => show(await send<Entry>("POST", `${url}/deeper`), false));

onMounted(async () => {
	if (!entry.value.photo_id) return;
	try {
		siblings.value = (await get<Photo>(`/api/photos/${entry.value.photo_id}`)).entries.sort((a, b) => a.id - b.id);
	} catch (err) {
		if (!(err instanceof Offline)) toast(`The other entries in this photo did not load. ${(err as Error).message}`, "error");
	}
});

// The phone's Back button closes the sheet without a question, so edits are saved, not lost.
onBeforeUnmount(() => {
	if (dropped || !dirty.value) return;
	const name = title.value;
	send("PATCH", url, changes()).then(
		() => {
			toast(`Saved changes to ${name}`);
			refresh();
		},
		(err) => toast(`Changes to ${name} were not saved. ${(err as Error).message}`, "error"),
	);
});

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
	<Sheet :label="`Entry ${entry.code}, ${title}`" :dirty="dirty" @close="discard">
		<img v-if="entry.photo_id" class="hero" :src="`/media/${entry.photo_id}/preview`" :alt="`Photo of ${title}`" />
		<div class="plate">
			<p class="plate-line">
				<span>{{ entry.family }}</span>
				<span class="code">{{ entry.code }}</span>
			</p>
			<p v-if="entry.common_name && entry.scientific_name" class="name sci" :class="{ long: entry.scientific_name.length > 22 }">{{ entry.scientific_name }}</p>
			<h2 class="title" :class="{ name: !entry.common_name || !entry.scientific_name, sci: !entry.common_name && entry.scientific_name, long: title.length > 22 }">{{ title }}</h2>
			<p class="plate-line">
				<span>{{ entry.zone ?? "No zone" }}, {{ entry.quantity }}</span>
				<span class="tag" :class="needsReview ? 'review' : 'ok'">{{ needsReview ? "Needs review" : "Confirmed" }}</span>
			</p>
		</div>
		<p class="meta">
			<span v-if="needsReview">{{ entry.confidence }} confidence</span>
			<span v-if="position">{{ position }} of {{ state.entryQueue.length }}</span>
			<a v-if="entry.gbif_key" :href="`https://www.gbif.org/species/${entry.gbif_key}`" target="_blank" rel="noopener">View on GBIF</a>
		</p>

		<div v-if="siblings.length > 1" class="also">
			<p class="field-label">In this photo</p>
			<div class="chips">
				<button v-for="s in siblings" :key="s.id" class="chip" :class="{ on: s.id === entry.id }" :aria-current="s.id === entry.id ? 'true' : undefined" :disabled="!!busy && s.id !== entry.id" @click="s.id !== entry.id && step(s.id)">
					{{ nameOf(s) }}
				</button>
			</div>
		</div>

		<div class="fields">
			<label>Common name <input v-model="form.common_name" /></label>
			<label>Scientific name <input v-model="form.scientific_name" class="sci" autocapitalize="none" autocorrect="off" spellcheck="false" /></label>
			<div v-if="entry.candidates.length" class="chips">
				<button v-for="c in entry.candidates" :key="c.scientific_name" class="chip dashed" @click="useCandidate(c)">Maybe: <em>{{ c.scientific_name }}</em></button>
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
			<p id="kind-label" class="field-label">This organism</p>
			<div class="seg" role="group" aria-labelledby="kind-label">
				<button :class="{ on: form.kind === 'specimen' }" :aria-pressed="form.kind === 'specimen'" @click="form.kind = 'specimen'">Lives here</button>
				<button :class="{ on: form.kind === 'sighting' }" :aria-pressed="form.kind === 'sighting'" @click="form.kind = 'sighting'">Visitor</button>
			</div>
			<label>Notes <textarea v-model="form.notes" rows="2" /></label>
		</div>

		<div class="actions stick">
			<button v-if="next" :disabled="!!busy" @click="step()">{{ needsReview ? "Skip" : "Next" }}</button>
			<button v-if="needsReview" class="primary" :disabled="!!busy" @click="confirmEntry">{{ next ? "Confirm and next" : "Confirm" }}</button>
			<button v-else class="primary" :disabled="!!busy || !dirty" @click="save">Save</button>
		</div>

		<template v-if="entry.photo_id">
			<form v-if="adding" class="add-form" @submit.prevent="addAnother">
				<p class="field-label">Add another organism in this photo</p>
				<label>Scientific name <input v-model="added.scientific_name" class="sci" autocapitalize="none" autocorrect="off" spellcheck="false" /></label>
				<label>Or common name <input v-model="added.common_name" /></label>
				<div class="actions">
					<button type="button" :disabled="!!busy" @click="adding = false">Cancel</button>
					<button class="primary" :disabled="!!busy">{{ busy === "add" ? "Adding…" : "Add entry" }}</button>
				</div>
			</form>
			<button v-else class="link" @click="adding = true">Add another organism in this photo</button>
		</template>
		<p v-if="state.settings.has_sketch && entry.photo_id" class="line-action">
			<button :disabled="!!busy" @click="pinning = true">{{ entry.map_x == null ? "Pin on map" : "Move pin on map" }}</button>
		</p>

		<section class="deeper">
			<div v-if="entry.analysis" class="analysis" v-html="analysisHtml" />
			<small v-if="entry.analysis" class="muted">From {{ entry.analysis_source }}</small>
			<button v-if="state.settings.has_openrouter_key" :disabled="!!busy" @click="deeper">
				{{ busy === "deeper" ? "Thinking…" : entry.analysis ? "Ask again" : "Go deeper" }}
			</button>
		</section>

		<div class="delete-row">
			<div v-if="deleting" role="alert">
				<p>Delete {{ title }} ({{ entry.code }})? This cannot be undone.</p>
				<div class="actions">
					<button ref="keep" :disabled="!!busy" @click="deleting = false">Keep</button>
					<button class="danger" :disabled="!!busy" @click="remove">Delete</button>
				</div>
			</div>
			<button v-else class="link warn" :disabled="!!busy" @click="askDelete">Delete this entry</button>
		</div>
		<PinPad v-if="pinning" :x="entry.map_x" :y="entry.map_y" :photo-id="entry.photo_id" @pick="pin" @close="pinning = false" />
	</Sheet>
</template>

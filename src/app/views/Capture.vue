<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from "vue";
import { get, Offline, send } from "../api.ts";
import { flush, onChange, pending, remove, setField, submit } from "../outbox.ts";
import { go, openEntry, pickZone, refresh, state, toast, type Photo } from "../state.ts";

interface Waiting { key: number; url: string; error?: string; zone: string | null }

const RECENT = 20;
const input = ref<HTMLInputElement>();
const zoneInput = ref<HTMLInputElement>();
const photos = ref<Photo[]>([]);
const waiting = ref<Waiting[]>([]);
const saving = reactive<{ id: number; url: string }[]>([]);
const stalled = reactive(new Set<number>());
// The card that asks "Which zone?": "p<photo id>" or "q<outbox key>".
const askZone = ref("");
const zoneName = ref<string | null>(null);
const removing = ref(0);
let fix: GeolocationPosition | null = null;
let gps = 0;
let stopOutbox = () => {};

const zone = computed(() => state.zones.find((z) => z.id === state.zoneId));
const sendable = computed(() => waiting.value.filter((w) => !w.error).length);
const identifying = (p: Photo) => p.tag_status === "queued" && !stalled.has(p.id);
const active = computed(() => photos.value.filter(identifying));
const failed = computed(() => photos.value.filter((p) => !identifying(p) && !p.entries.length));
const identified = computed(() => photos.value.filter((p) => !identifying(p) && p.entries.length));

onMounted(() => {
	// Keep a warm GPS fix so a capture never waits for one.
	gps = navigator.geolocation?.watchPosition((p) => (fix = p), () => {}, { enableHighAccuracy: true, maximumAge: 15000 }) ?? 0;
	stopOutbox = onChange(async () => {
		const before = waiting.value.length;
		await loadOutbox();
		if (waiting.value.length < before) load();
	});
	loadOutbox();
});
onUnmounted(() => {
	navigator.geolocation?.clearWatch(gps);
	stopOutbox();
	clearTimeout(timer);
});

// The Capture tab, tapped while this screen is open, is the shutter. It must
// run inside the tap, or the phone does not open the camera.
watch(() => state.shutter, () => input.value?.click(), { flush: "sync" });
watch(() => state.version, load);

const urls = new Map<number, string>();
let outboxRun = 0;
async function loadOutbox() {
	const run = ++outboxRun;
	const items = await pending().catch(() => []);
	if (run !== outboxRun) return;
	for (const [key, url] of urls) {
		if (items.some((i) => i.key === key)) continue;
		URL.revokeObjectURL(url);
		urls.delete(key);
	}
	waiting.value = items
		.map(({ key, capture }) => {
			if (!urls.has(key)) urls.set(key, URL.createObjectURL(capture.preview));
			const zoneId = Number(capture.fields.zone_id) || null;
			return { key, url: urls.get(key)!, error: capture.error, zone: state.zones.find((z) => z.id === zoneId)?.name ?? null };
		})
		.reverse();
}

// The newest photos, plus older ones that still have no identification.
let listRun = 0;
async function load() {
	const run = ++listRun;
	try {
		const [recent, open] = await Promise.all([get<Photo[]>(`/api/photos?limit=${RECENT}`), get<Photo[]>(`/api/photos?status=pending&limit=${RECENT}`)]);
		if (run !== listRun) return;
		const seen = new Set<number>();
		photos.value = [...recent.slice(0, RECENT), ...open.filter((p) => p.tag_status !== "tagged").slice(0, RECENT)]
			.filter((p) => !seen.has(p.id) && seen.add(p.id))
			.sort((a, b) => b.id - a.id);
		// A photo still queued after 2 minutes lost its background run.
		for (const p of photos.value) if (p.tag_status === "queued" && Date.now() - Date.parse((p as { created_at?: string }).created_at ?? "") > 120000) stalled.add(p.id);
		tick();
	} catch (err) {
		if (!(err instanceof Offline)) toast((err as Error).message, "error");
	}
}

function put(photo: Photo) {
	const index = photos.value.findIndex((p) => p.id === photo.id);
	if (index >= 0) photos.value[index] = photo;
	else photos.value.unshift(photo);
}

// One timer polls every photo that waits for its identification. It stops
// when none is left.
const tries = new Map<number, number>();
let timer = 0;
function tick() {
	if (timer || !active.value.length) return;
	timer = setTimeout(async () => {
		let done = false;
		await Promise.all(
			active.value.map(async ({ id }) => {
				const fresh = await get<Photo>(`/api/photos/${id}`).catch(() => null);
				const count = (tries.get(id) ?? 0) + 1;
				tries.set(id, count);
				if (fresh && photos.value.some((p) => p.id === id)) put(fresh);
				if (fresh && fresh.tag_status !== "queued") done = true;
				else if (count >= 30) stalled.add(id);
			}),
		);
		timer = 0;
		if (done) refresh();
		tick();
	}, 1500);
}

// A small JPEG for the vision model and for lists. The original goes up untouched.
async function makePreview(file: File): Promise<Blob> {
	const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
	const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
	const canvas = document.createElement("canvas");
	canvas.width = Math.round(bitmap.width * scale);
	canvas.height = Math.round(bitmap.height * scale);
	canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
	return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not read the photo"))), "image/jpeg", 0.82));
}

let slots = 0;
async function onFiles(event: Event) {
	const files = [...((event.target as HTMLInputElement).files ?? [])];
	(event.target as HTMLInputElement).value = "";
	for (const file of files) {
		const slot = { id: ++slots, url: "" };
		try {
			const fields: Record<string, string> = { taken_at: new Date().toISOString() };
			const zoneId = state.zoneId;
			if (zoneId) fields.zone_id = String(zoneId);
			if (fix && Date.now() - fix.timestamp < 60000) {
				fields.lat = String(fix.coords.latitude);
				fields.lon = String(fix.coords.longitude);
				fields.accuracy_m = String(Math.round(fix.coords.accuracy));
			}
			const preview = await makePreview(file);
			slot.url = URL.createObjectURL(preview);
			saving.unshift(slot);
			const { photo, error } = await submit({ photo: file, preview, fields });
			if (photo) {
				// A list request that started before this upload does not know the photo.
				listRun++;
				put(photo);
				tries.delete(photo.id);
				if (!zoneId) askZone.value = `p${photo.id}`;
				tick();
				if (sendable.value) flush().catch(() => {});
				continue;
			}
			await loadOutbox();
			if (!zoneId && waiting.value[0]) askZone.value = `q${waiting.value[0].key}`;
			if (error) toast(`The photo was not accepted. ${error}`, "error");
			else toast("No signal. The photo is saved on this phone and uploads later.");
		} catch (err) {
			toast((err as Error).message, "error");
		} finally {
			const index = saving.findIndex((s) => s.id === slot.id);
			if (index >= 0) saving.splice(index, 1);
			if (slot.url) URL.revokeObjectURL(slot.url);
		}
	}
}

async function setZone(id: number) {
	const target = askZone.value;
	askZone.value = "";
	pickZone(id);
	try {
		if (target[0] === "q") return await setField(Number(target.slice(1)), "zone_id", String(id));
		put(await send<Photo>("PATCH", `/api/photos/${target.slice(1)}`, { zone_id: id }));
		refresh();
	} catch (err) {
		askZone.value = target;
		toast((err as Error).message, "error");
	}
}

async function retag(photo: Photo) {
	try {
		put(await send<Photo>("POST", `/api/photos/${photo.id}/retag`));
		stalled.delete(photo.id);
		tries.delete(photo.id);
		tick();
	} catch (err) {
		toast((err as Error).message, "error");
	}
}

function reason(photo: Photo) {
	if (stalled.has(photo.id)) return "Identification did not finish.";
	if (photo.tag_status === "untagged") return "There is no identification key yet.";
	if (photo.tag_status !== "error") return "No living thing was found in this photo.";
	const error = photo.tag_error ?? "";
	if (/\b40[13]\b|key/i.test(error)) return "The identification key was not accepted. Check it in Setup.";
	if (/\b429\b|rate/i.test(error)) return "The identification service is busy. Try again in a minute.";
	return "The identification service had a problem.";
}

async function sendNow(retry?: number) {
	const sent = await flush(retry).catch(() => 0);
	if (!sent && retry === undefined) toast("Still no signal. The photos stay on this phone.");
}

async function drop(key: number) {
	if (removing.value !== key) return void (removing.value = key);
	removing.value = 0;
	await remove(key).catch((err) => toast((err as Error).message, "error"));
}

function openZone() {
	zoneName.value = "";
	nextTick(() => zoneInput.value?.focus());
}

async function addZone() {
	const name = zoneName.value?.trim();
	if (!name) return;
	try {
		state.zones = await send("POST", "/api/zones", { name });
		pickZone(state.zones.find((z) => z.name.toLowerCase() === name.toLowerCase())?.id ?? null);
		zoneName.value = null;
	} catch (err) {
		toast((err as Error).message, "error");
	}
}

function review() {
	state.catalogFilter.review = true;
	go("catalog");
}
</script>

<template>
	<section class="capture">
		<div class="cap-top">
			<p class="cap-line">
				{{ state.area.name }} · {{ state.totals.species }} species<template v-if="state.totals.needs_review">, <button class="link" @click="review">{{ state.totals.needs_review }} {{ state.totals.needs_review === 1 ? "needs" : "need" }} review</button></template>
			</p>

			<p class="label">Where are you?</p>
			<div class="chips">
				<button v-for="z in state.zones" :key="z.id" class="chip" :class="{ on: state.zoneId === z.id }" :aria-pressed="state.zoneId === z.id" @click="pickZone(state.zoneId === z.id ? null : z.id)">
					{{ z.name }} <b v-if="z.species">{{ z.species }}</b>
				</button>
				<button v-if="zoneName === null" class="chip dashed" @click="openZone">+ zone</button>
			</div>
			<form v-if="zoneName !== null" class="zone-add" @submit.prevent="addZone">
				<input ref="zoneInput" v-model="zoneName" aria-label="Zone name" placeholder="For example: East balcony" maxlength="60" enterkeyhint="done" @keydown.esc="zoneName = null" />
				<button class="primary" :disabled="!zoneName.trim()">Add zone</button>
			</form>

			<button class="snap" @click="input?.click()">
				<span class="ring"><span /></span>
				{{ zone ? `Photograph in ${zone.name}` : "Photograph" }}
			</button>
			<input ref="input" type="file" accept="image/*" capture="environment" hidden @change="onFiles" />
		</div>

		<p v-if="!zone" class="hint">No zone picked. You can set it after the shot.</p>
		<p v-if="sendable" class="hint">
			{{ sendable }} capture{{ sendable > 1 ? "s" : "" }} waiting for signal.
			<button class="link" @click="sendNow()">Send now</button>
		</p>
		<p v-if="!state.settings.has_openrouter_key" class="hint">
			Photos are saved but not identified yet. Add an identification key in <button class="link" @click="go('settings')">Setup</button>.
		</p>
		<p v-else-if="!sendable" class="hint">The photo saves first. Identification follows.</p>

		<div aria-live="polite">
			<article v-for="s in saving" :key="`s${s.id}`" class="shot">
				<img :src="s.url" alt="" />
				<div><p class="pulse">Saving…</p></div>
			</article>

			<article v-for="w in waiting" :key="`q${w.key}`" class="shot">
				<img :src="w.url" alt="" />
				<div>
					<template v-if="w.error">
						<p class="warn">Not uploaded. {{ w.error }}</p>
						<div class="shot-actions">
							<button @click="sendNow(w.key)">Try again</button>
							<button class="danger" @click="drop(w.key)">{{ removing === w.key ? "Tap again to remove" : "Remove" }}</button>
						</div>
					</template>
					<p v-else class="muted">Waiting for signal</p>
					<template v-if="askZone === `q${w.key}` && state.zones.length">
						<p class="muted">Which zone?</p>
						<div class="chips"><button v-for="z in state.zones" :key="z.id" class="chip" @click="setZone(z.id)">{{ z.name }}</button></div>
					</template>
					<small v-else class="muted">{{ w.zone ?? "No zone" }}</small>
				</div>
			</article>

			<article v-for="photo in active" :key="photo.id" class="shot">
				<img :src="`/media/${photo.id}/preview`" alt="" />
				<div>
					<p class="pulse">Identifying…</p>
					<template v-if="askZone === `p${photo.id}` && state.zones.length">
						<p class="muted">Which zone?</p>
						<div class="chips"><button v-for="z in state.zones" :key="z.id" class="chip" @click="setZone(z.id)">{{ z.name }}</button></div>
					</template>
					<small v-else class="muted">{{ photo.zone ?? "No zone" }}</small>
				</div>
			</article>

			<h2 v-if="failed.length" class="label">Not identified yet</h2>
			<article v-for="photo in failed" :key="photo.id" class="shot">
				<img :src="`/media/${photo.id}/preview`" alt="" />
				<div>
					<p class="warn">{{ reason(photo) }}</p>
					<div class="shot-actions"><button @click="retag(photo)">Retry</button></div>
					<template v-if="askZone === `p${photo.id}` && state.zones.length">
						<p class="muted">Which zone?</p>
						<div class="chips"><button v-for="z in state.zones" :key="z.id" class="chip" @click="setZone(z.id)">{{ z.name }}</button></div>
					</template>
					<small v-else class="muted">{{ photo.zone ?? "No zone" }}</small>
				</div>
			</article>

			<h2 v-if="identified.length && failed.length" class="label">Recent</h2>
			<article v-for="photo in identified" :key="photo.id" class="shot">
				<img :src="`/media/${photo.id}/preview`" alt="" />
				<div>
					<button v-for="e in photo.entries" :key="e.id" class="found" @click="openEntry(e, photo.entries)">
						<span><b>{{ e.common_name ?? "Not identified yet" }}</b><em>{{ e.scientific_name }}</em></span>
						<i class="tag" :class="e.review_status === 'confirmed' ? 'ok' : 'review'">{{ e.review_status === "confirmed" ? "Confirmed" : "Needs review" }}</i>
					</button>
					<template v-if="askZone === `p${photo.id}` && state.zones.length">
						<p class="muted">Which zone?</p>
						<div class="chips"><button v-for="z in state.zones" :key="z.id" class="chip" @click="setZone(z.id)">{{ z.name }}</button></div>
					</template>
					<small v-else class="muted">{{ photo.zone ?? "No zone" }}</small>
				</div>
			</article>
		</div>
	</section>
</template>

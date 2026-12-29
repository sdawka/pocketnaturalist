<script setup lang="ts">
import { onMounted, onUnmounted, reactive, ref } from "vue";
import { get, send } from "../api.ts";
import { queued, submit } from "../outbox.ts";
import { openEntry, pickZone, refresh, state, toast, type Photo } from "../state.ts";

const input = ref<HTMLInputElement>();
const session = reactive<Photo[]>([]);
const waiting = ref(0);
const busy = ref(0);
const stalled = reactive(new Set<number>());
let fix: GeolocationPosition | null = null;
let watch = 0;

onMounted(async () => {
	// Keep a warm GPS fix so a capture never waits for one.
	watch = navigator.geolocation?.watchPosition((p) => (fix = p), () => {}, { enableHighAccuracy: true, maximumAge: 15000 }) ?? 0;
	waiting.value = await queued().catch(() => 0);
});
onUnmounted(() => navigator.geolocation?.clearWatch(watch));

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

async function onFiles(event: Event) {
	const files = [...((event.target as HTMLInputElement).files ?? [])];
	(event.target as HTMLInputElement).value = "";
	for (const file of files) {
		busy.value++;
		try {
			const fields: Record<string, string> = { taken_at: new Date().toISOString() };
			if (state.zoneId) fields.zone_id = String(state.zoneId);
			if (fix && Date.now() - fix.timestamp < 60000) {
				fields.lat = String(fix.coords.latitude);
				fields.lon = String(fix.coords.longitude);
				fields.accuracy_m = String(Math.round(fix.coords.accuracy));
			}
			const photo = await submit({ photo: file, preview: await makePreview(file), fields });
			if (photo) {
				session.unshift(photo);
				poll(photo.id);
			} else {
				waiting.value++;
				toast("No connection. The capture is saved on this phone and uploads later.");
			}
		} catch (err) {
			toast((err as Error).message);
		} finally {
			busy.value--;
		}
	}
}

async function poll(id: number, tries = 0) {
	const fresh = await get<Photo>(`/api/photos/${id}`).catch(() => null);
	const index = session.findIndex((p) => p.id === id);
	if (fresh && index >= 0) session[index] = fresh;
	if (fresh?.tag_status === "queued" && tries < 30) return void setTimeout(() => poll(id, tries + 1), 1500);
	if (fresh?.tag_status === "queued") stalled.add(id);
	refresh();
}

async function retag(photo: Photo) {
	photo.tag_status = "queued";
	stalled.delete(photo.id);
	await send("POST", `/api/photos/${photo.id}/retag`);
	poll(photo.id);
}

async function addZone() {
	const name = prompt("Zone name (for example: East balcony)")?.trim();
	if (!name) return;
	state.zones = await send("POST", "/api/zones", { name });
	pickZone(state.zones.find((z) => z.name.toLowerCase() === name.toLowerCase())?.id ?? null);
}

// Entries opened from here are refreshed in the session list after an edit.
function open(photo: Photo, entryId: number) {
	const entry = photo.entries.find((e) => e.id === entryId);
	if (!entry) return;
	openEntry(entry);
	const stop = setInterval(() => {
		if (state.openEntry) return;
		clearInterval(stop);
		poll(photo.id);
	}, 400);
}
</script>

<template>
	<section class="capture">
		<header class="masthead">
			<p class="eyebrow">{{ state.area.name }}</p>
			<h1>{{ state.totals.species }} <span>species</span></h1>
			<p class="sub">{{ state.totals.entries }} entries<template v-if="state.totals.needs_review"> · {{ state.totals.needs_review }} to review</template></p>
		</header>

		<p class="label">Where are you?</p>
		<div class="chips">
			<button v-for="z in state.zones" :key="z.id" class="chip" :class="{ on: state.zoneId === z.id }" @click="pickZone(state.zoneId === z.id ? null : z.id)">
				{{ z.name }} <b v-if="z.species">{{ z.species }}</b>
			</button>
			<button class="chip dashed" @click="addZone">+ zone</button>
		</div>

		<button class="snap" :disabled="busy > 0" @click="input?.click()">
			<span class="ring"><span /></span>
			{{ busy ? "Saving…" : "Photograph" }}
		</button>
		<input ref="input" type="file" accept="image/*" capture="environment" hidden @change="onFiles" />
		<p class="hint">
			<template v-if="waiting">{{ waiting }} capture{{ waiting > 1 ? "s" : "" }} waiting for a connection. </template>
			<template v-else-if="!state.settings.has_openrouter_key">No OpenRouter key: photos wait for an agent to identify them.</template>
			<template v-else>The photo saves first. Identification follows.</template>
		</p>

		<article v-for="photo in session" :key="photo.id" class="shot">
			<img :src="`/media/${photo.id}/preview`" alt="" />
			<div>
				<p v-if="stalled.has(photo.id)" class="warn">Identification did not finish. <a @click="retag(photo)">Retry</a></p>
				<p v-else-if="photo.tag_status === 'queued'" class="pulse">Identifying…</p>
				<p v-else-if="photo.tag_status === 'untagged'" class="muted">Saved. Waiting for identification.</p>
				<p v-else-if="photo.tag_status === 'error'" class="warn">{{ photo.tag_error }} <a @click="retag(photo)">Retry</a></p>
				<p v-else-if="!photo.entries.length" class="muted">No organism found. <a @click="retag(photo)">Retry</a></p>
				<button v-for="e in photo.entries" :key="e.id" class="found" @click="open(photo, e.id)">
					<i class="dot" :class="e.confidence" />
					<span><b>{{ e.common_name ?? "Unknown" }}</b><em>{{ e.scientific_name }}</em></span>
					<small>{{ e.review_status === "confirmed" ? "✓" : "review" }}</small>
				</button>
				<small class="muted">{{ photo.zone ?? "No zone" }}</small>
			</div>
		</article>
	</section>
</template>

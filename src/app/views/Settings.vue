<script setup lang="ts">
import { ref, watch } from "vue";
import { api, send } from "../api.ts";
import { refresh, SKETCH, state, toast } from "../state.ts";

const areaName = ref(state.area.name);
const key = ref("");
const model = ref(state.settings.openrouter_model);
const newZone = ref("");
const renaming = ref<number | null>(null);
const renameTo = ref("");
const removing = ref<number | null>(null);
const removingKey = ref(false);
const markingExported = ref(false);
const busy = ref(false);
const sketchVersion = ref(0);
const sketchInput = ref<HTMLInputElement | null>(null);
const origin = location.origin;
const vFocus = { mounted: (el: HTMLElement) => el.focus() };

watch(() => state.area.name, (name) => (areaName.value = name));
watch(() => state.settings.openrouter_model, (name) => (model.value = name));

async function run(done: string, work: () => Promise<unknown>) {
	if (busy.value) return false;
	busy.value = true;
	try {
		await work();
		toast(done);
		return true;
	} catch (err) {
		toast((err as Error).message, "error");
		return false;
	} finally {
		busy.value = false;
	}
}

const save = (body: Record<string, string>, done: string) =>
	run(done, async () => {
		await send("PUT", "/api/settings", body);
		await refresh();
	});

async function saveKey() {
	if (await save({ openrouter_api_key: key.value }, "Key saved")) key.value = "";
}
async function removeKey() {
	if (await save({ openrouter_api_key: "" }, "Key removed")) removingKey.value = false;
}

async function addZone() {
	const name = newZone.value.trim();
	if (!name) return;
	if (state.zones.some((z) => z.name.toLowerCase() === name.toLowerCase())) return toast(`A zone named ${name} exists already`, "error");
	if (await run("Zone added", async () => (state.zones = await send("POST", "/api/zones", { name })))) newZone.value = "";
}

function startRename(id: number, current: string) {
	removing.value = null;
	renaming.value = id;
	renameTo.value = current;
}
async function renameZone(id: number, current: string) {
	const name = renameTo.value.trim();
	if (!name || name === current) return void (renaming.value = null);
	const saved = await run("Zone renamed", async () => {
		await send("PATCH", `/api/zones/${id}`, { name });
		await refresh();
	});
	if (saved) renaming.value = null;
}

function startRemove(id: number) {
	renaming.value = null;
	removing.value = id;
}
async function removeZone(id: number) {
	const removed = await run("Zone removed", async () => {
		await send("DELETE", `/api/zones/${id}`);
		await refresh();
	});
	if (removed) removing.value = null;
	if (removed && state.catalogFilter.zone_id === id) state.catalogFilter.zone_id = null;
}

async function uploadSketch(event: Event) {
	const input = event.target as HTMLInputElement;
	const file = input.files?.[0];
	input.value = "";
	if (!file) return;
	const saved = await run("Sketch saved", async () => {
		await api("/api/sketch", { method: "PUT", body: file, headers: { "Content-Type": file.type } });
		await refresh();
	});
	if (saved) sketchVersion.value++;
}

async function markExported() {
	if (await run("All entries marked as exported", () => send("POST", "/api/export/mark-synced"))) markingExported.value = false;
}
</script>

<template>
	<section class="settings">
		<header class="bar"><h2>Setup</h2></header>
		<p v-if="state.offline" class="muted">You are offline. Changes cannot be saved now.</p>

		<h3 class="section">Places</h3>
		<form @submit.prevent="save({ area_name: areaName.trim() }, 'Saved')">
			<label for="area-name">Area name</label>
			<div class="pair">
				<input id="area-name" v-model="areaName" />
				<button :disabled="busy || !areaName.trim()">Save</button>
			</div>
		</form>

		<h4>Zones</h4>
		<p v-if="!state.zones.length" class="muted">No zones yet. Add the first one below.</p>
		<template v-for="z in state.zones" :key="z.id">
			<form v-if="renaming === z.id" class="confirm" @submit.prevent="renameZone(z.id, z.name)">
				<label :for="`rename-${z.id}`">New name for {{ z.name }}</label>
				<div class="pair">
					<input :id="`rename-${z.id}`" v-model="renameTo" v-focus />
					<button :disabled="busy || !renameTo.trim()">Save</button>
				</div>
				<button type="button" class="link" @click="renaming = null">Cancel</button>
			</form>
			<div v-else-if="removing === z.id" class="confirm" role="group" :aria-label="`Remove ${z.name}`">
				<p>Remove {{ z.name }}? Its entries keep their photos but lose the zone.</p>
				<button v-focus class="danger" :disabled="busy" @click="removeZone(z.id)">Remove</button>
				<button :disabled="busy" @click="removing = null">Keep</button>
			</div>
			<div v-else class="line">
				<span>{{ z.name }} <small class="muted">{{ z.entries }} {{ Number(z.entries) === 1 ? "entry" : "entries" }}</small></span>
				<button class="link" :aria-label="`Rename ${z.name}`" @click="startRename(z.id, z.name)">Rename</button>
				<button class="link warn" :aria-label="`Remove ${z.name}`" @click="startRemove(z.id)">Remove</button>
			</div>
		</template>
		<form @submit.prevent="addZone">
			<label for="new-zone">New zone name</label>
			<div class="pair">
				<input id="new-zone" v-model="newZone" placeholder="For example: East balcony" />
				<button :disabled="busy || !newZone.trim()">Add zone</button>
			</div>
		</form>

		<h4>Sketch of your home</h4>
		<p class="muted">A drawing or a wide photo. The Map shows your pins on it.</p>
		<img v-if="state.settings.has_sketch" class="thumb" :src="`${SKETCH}?v=${sketchVersion}`" alt="Current sketch" />
		<button class="wide" :disabled="busy" @click="sketchInput?.click()">{{ state.settings.has_sketch ? "Replace sketch" : "Choose a sketch" }}</button>
		<input ref="sketchInput" type="file" accept="image/*" hidden @change="uploadSketch" />

		<h3 class="section">Identification</h3>
		<p class="muted">{{ state.settings.has_openrouter_key ? "A key is saved. The app identifies each photo you capture." : "No key saved. Photos stay unidentified until you add a key or an assistant identifies them." }}</p>
		<form @submit.prevent="saveKey">
			<label for="id-key">Identification key</label>
			<div class="pair">
				<input id="id-key" v-model="key" type="password" autocomplete="off" aria-describedby="id-key-hint" />
				<button :disabled="busy || !key.trim()">Save key</button>
			</div>
			<p id="id-key-hint" class="hint-line">An OpenRouter API key. The server uses it to identify your photos. It is not shown again after you save it.</p>
		</form>
		<template v-if="state.settings.has_openrouter_key">
			<div v-if="removingKey" class="confirm" role="group" aria-label="Remove key">
				<p>Remove the key? The app stops identifying photos until you save a new key.</p>
				<button v-focus class="danger" :disabled="busy" @click="removeKey">Remove</button>
				<button :disabled="busy" @click="removingKey = false">Keep</button>
			</div>
			<button v-else class="link warn" @click="removingKey = true">Remove key</button>
		</template>
		<form @submit.prevent="save({ openrouter_model: model.trim() }, 'Saved')">
			<label for="id-model">Model</label>
			<div class="pair">
				<input id="id-model" v-model="model" autocapitalize="none" autocomplete="off" spellcheck="false" aria-describedby="id-model-hint" />
				<button :disabled="busy">Save</button>
			</div>
			<p id="id-model-hint" class="hint-line">The OpenRouter vision model that identifies photos. Leave it empty to use the default model.</p>
		</form>

		<h3 class="section">Export</h3>
		<p class="muted">The CSV has all your entries, up to the newest 1,000. Paste it into a spreadsheet such as Google Sheets.</p>
		<a class="file" href="/api/export.csv" download>Download CSV</a>
		<div v-if="markingExported" class="confirm" role="group" aria-label="Mark all as exported">
			<p>Mark all entries as exported? You cannot undo this.</p>
			<button v-focus :disabled="busy" @click="markExported">Mark all</button>
			<button :disabled="busy" @click="markingExported = false">Cancel</button>
		</div>
		<button v-else class="wide" @click="markingExported = true">Mark all as exported</button>
		<p class="hint-line">Use this after you paste the CSV into your sheet. It does not change what the CSV contains. It sets the export status that a connected assistant reads to find new or changed entries.</p>

		<details>
			<summary>Advanced</summary>
			<h4>Connect an AI assistant</h4>
			<p class="muted">An assistant can read your photos and add entries through this API. It must send a bearer token. The token is set on the server (the AGENT_TOKEN secret) and is not shown here.</p>
			<p class="field">API base URL</p>
			<code>{{ origin }}/api/agent</code>
			<p class="field">MCP endpoint</p>
			<code>{{ origin }}/mcp</code>
			<p><a :href="`${origin}/api/agent/openapi.json`" target="_blank" rel="noopener">Open the API schema</a></p>
		</details>
	</section>
</template>

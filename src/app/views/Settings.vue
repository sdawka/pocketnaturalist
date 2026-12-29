<script setup lang="ts">
import { ref } from "vue";
import { api, send } from "../api.ts";
import { refresh, SKETCH, state, toast } from "../state.ts";

const areaName = ref(state.area.name);
const key = ref("");
const model = ref(state.settings.openrouter_model);
const origin = location.origin;

async function save(body: Record<string, string>, done: string) {
	try {
		await send("PUT", "/api/settings", body);
		key.value = "";
		await refresh();
		toast(done);
	} catch (err) {
		toast((err as Error).message);
	}
}

async function uploadSketch(event: Event) {
	const file = (event.target as HTMLInputElement).files?.[0];
	if (!file) return;
	await api("/api/sketch", { method: "PUT", body: file, headers: { "Content-Type": file.type } });
	await refresh();
	toast("Sketch saved");
}

async function renameZone(id: number, current: string) {
	const name = prompt("Zone name", current)?.trim();
	if (name && name !== current) state.zones = await send("PATCH", `/api/zones/${id}`, { name });
}

async function removeZone(id: number, name: string) {
	if (confirm(`Remove the zone "${name}"? Its entries stay in the catalog without a zone.`)) state.zones = await send("DELETE", `/api/zones/${id}`);
}
</script>

<template>
	<section class="settings">
		<header class="bar"><h2>Setup</h2></header>

		<p class="label">Area</p>
		<div class="pair">
			<input v-model="areaName" />
			<button @click="save({ area_name: areaName }, 'Area saved')">Save</button>
		</div>

		<p class="label">Zones</p>
		<div v-for="z in state.zones" :key="z.id" class="line">
			<span>{{ z.name }} <small class="muted">{{ z.entries }} entries</small></span>
			<a @click="renameZone(z.id, z.name)">Rename</a>
			<a class="warn" @click="removeZone(z.id, z.name)">Remove</a>
		</div>
		<p v-if="!state.zones.length" class="muted">Add zones on the Capture tab.</p>

		<p class="label">Identification in the app</p>
		<p class="muted">{{ state.settings.has_openrouter_key ? "An OpenRouter key is saved." : "No key yet. Photos wait for an agent." }}</p>
		<div class="pair">
			<input v-model="key" type="password" placeholder="OpenRouter API key" autocomplete="off" />
			<button :disabled="!key" @click="save({ openrouter_api_key: key }, 'Key saved')">Save</button>
		</div>
		<div class="pair">
			<input v-model="model" placeholder="Vision model" autocapitalize="none" />
			<button @click="save({ openrouter_model: model }, 'Model saved')">Save</button>
		</div>
		<a v-if="state.settings.has_openrouter_key" class="warn" @click="save({ openrouter_api_key: '' }, 'Key removed')">Remove the key</a>

		<p class="label">Yard sketch</p>
		<img v-if="state.settings.has_sketch" class="thumb" :src="SKETCH" alt="" />
		<label class="file">{{ state.settings.has_sketch ? "Replace the sketch" : "Choose a sketch or wide photo" }}<input type="file" accept="image/*" hidden @change="uploadSketch" /></label>

		<p class="label">Google Sheet</p>
		<a class="file" href="/api/export.csv">Download CSV</a>
		<a class="file" @click="send('POST', '/api/export/mark-synced').then(() => toast('All entries marked as synced'))">Mark all as synced</a>

		<p class="label">For other agents</p>
		<p class="muted">Agents use a bearer token. The token is the AGENT_TOKEN secret of the Worker.</p>
		<code>{{ origin }}/api/agent/openapi.json</code>
		<code>{{ origin }}/mcp</code>
	</section>
</template>

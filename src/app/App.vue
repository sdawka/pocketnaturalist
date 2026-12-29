<script setup lang="ts">
import { onMounted } from "vue";
import { flush } from "./outbox.ts";
import { refresh, state, toast, type Tab } from "./state.ts";
import Capture from "./views/Capture.vue";
import Catalog from "./views/Catalog.vue";
import EntrySheet from "./views/EntrySheet.vue";
import Home from "./views/Home.vue";
import MapView from "./views/MapView.vue";
import Settings from "./views/Settings.vue";

const tabs: { id: Tab; label: string; icon: string }[] = [
	{ id: "home", label: "Atlas", icon: "M4 11 12 4l8 7v9h-5v-6H9v6H4z" },
	{ id: "catalog", label: "Catalog", icon: "M5 5h14M5 12h14M5 19h14" },
	{ id: "capture", label: "Capture", icon: "" },
	{ id: "map", label: "Map", icon: "M12 21s-6-5.5-6-11a6 6 0 1 1 12 0c0 5.500-6 11-6 11zm0-8.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z" },
	{ id: "settings", label: "Setup", icon: "M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6" },
];

async function sync() {
	const sent = await flush().catch(() => 0);
	if (sent) toast(`${sent} saved capture${sent > 1 ? "s" : ""} uploaded`);
	await refresh();
}

onMounted(() => {
	sync();
	addEventListener("online", sync);
});
</script>

<template>
	<main class="view">
		<Home v-if="state.tab === 'home'" />
		<Catalog v-else-if="state.tab === 'catalog'" />
		<MapView v-else-if="state.tab === 'map'" />
		<Settings v-else-if="state.tab === 'settings'" />
		<!-- Capture stays mounted so the session list and the GPS fix survive tab changes. -->
		<Capture v-show="state.tab === 'capture'" />
	</main>

	<p v-if="state.qa" class="qa">QA · sample data</p>
	<p v-if="state.error" class="toast" @click="state.error = ''">{{ state.error }}</p>

	<nav class="tabs">
		<button v-for="t in tabs" :key="t.id" :class="{ on: state.tab === t.id, shutter: t.id === 'capture' }" @click="state.tab = t.id">
			<span v-if="t.id === 'capture'" class="lens" />
			<svg v-else viewBox="0 0 24 24"><path :d="t.icon" /></svg>
			<small>{{ t.label }}</small>
		</button>
	</nav>

	<EntrySheet v-if="state.openEntry" />
</template>

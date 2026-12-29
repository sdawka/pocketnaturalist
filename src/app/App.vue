<script setup lang="ts">
import { onMounted } from "vue";
import { flush } from "./outbox.ts";
import { dismissToast, go, refresh, state, toast, type Tab } from "./state.ts";
import Capture from "./views/Capture.vue";
import Catalog from "./views/Catalog.vue";
import EntrySheet from "./views/EntrySheet.vue";
import Home from "./views/Home.vue";
import MapView from "./views/MapView.vue";
import Settings from "./views/Settings.vue";

const tabs: { id: Tab; label: string; icon: string }[] = [
	{ id: "home", label: "Overview", icon: "M4 11 12 4l8 7v9h-5v-6H9v6H4z" },
	{ id: "catalog", label: "Entries", icon: "M5 5h14M5 12h14M5 19h14" },
	{ id: "capture", label: "Capture", icon: "" },
	{ id: "map", label: "Map", icon: "M12 21s-6-5.5-6-11a6 6 0 1 1 12 0c0 5.500-6 11-6 11zm0-8.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z" },
	{ id: "settings", label: "Setup", icon: "M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6" },
];

async function sync() {
	const sent = await flush().catch(() => 0);
	if (sent) toast(`${sent} saved capture${sent > 1 ? "s" : ""} uploaded`);
	await refresh();
}

function tap(tab: Tab) {
	if (tab === "capture" && state.tab === "capture") state.shutter++;
	else go(tab);
}

onMounted(() => {
	sync();
	addEventListener("online", sync);
});
</script>

<template>
	<p v-if="state.offline" class="offline" role="status">Offline. Showing the last saved list.</p>
	<main class="view">
		<div v-if="state.error" class="load-error" role="alert">
			<p>The app could not load. {{ state.error }}</p>
			<button @click="sync">Try again</button>
		</div>
		<Home v-if="state.tab === 'home'" />
		<Catalog v-else-if="state.tab === 'catalog'" />
		<MapView v-else-if="state.tab === 'map'" />
		<Settings v-else-if="state.tab === 'settings'" />
		<!-- Capture stays mounted so the session list and the GPS fix survive tab changes. -->
		<Capture v-show="state.tab === 'capture'" />
	</main>

	<p v-if="state.qa" class="qa">QA · sample data</p>
	<div v-for="kind in (['info', 'error'] as const)" :key="kind" class="toasts" :role="kind === 'error' ? 'alert' : 'status'">
		<p v-if="state.toast?.kind === kind" class="toast" :class="kind">
			<span>{{ state.toast.message }}</span>
			<button aria-label="Dismiss" @click="dismissToast">×</button>
		</p>
	</div>

	<nav class="tabs" aria-label="Main">
		<button v-for="t in tabs" :key="t.id" :class="{ on: state.tab === t.id, shutter: t.id === 'capture' }" :aria-current="state.tab === t.id ? 'page' : undefined" @click="tap(t.id)">
			<span v-if="t.id === 'capture'" class="lens" />
			<svg v-else viewBox="0 0 24 24" aria-hidden="true"><path :d="t.icon" /></svg>
			<small>{{ t.label }}</small>
		</button>
	</nav>

	<EntrySheet v-if="state.openEntry" :key="state.openEntry.id" />
</template>

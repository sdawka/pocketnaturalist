<script lang="ts">
// Open sheets, oldest first. Only the last one answers the keyboard.
const open: symbol[] = [];
</script>

<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from "vue";

const props = defineProps<{ label: string; dirty?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLElement>();
const keep = ref<HTMLElement>();
const asking = ref(false);
const me = Symbol();
let before: Element | null = null;

function requestClose() {
	if (!props.dirty) return emit("close");
	asking.value = true;
	nextTick(() => keep.value?.focus());
}

function stay() {
	asking.value = false;
	panel.value?.focus();
}

function onKey(event: KeyboardEvent) {
	if (open.at(-1) !== me || !panel.value) return;
	if (event.key === "Escape") {
		event.preventDefault();
		return asking.value ? stay() : requestClose();
	}
	if (event.key !== "Tab") return;
	const items = [...panel.value.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]")].filter(
		(el) => !el.hasAttribute("disabled") && el.tabIndex >= 0 && el.getClientRects().length > 0,
	);
	const first = items[0] ?? panel.value;
	const last = items.at(-1) ?? panel.value;
	const at = document.activeElement;
	const outside = !panel.value.contains(at) || at === panel.value;
	if (outside || at === (event.shiftKey ? first : last)) {
		event.preventDefault();
		(event.shiftKey ? last : first).focus();
	}
}

onMounted(() => {
	before = document.activeElement;
	open.push(me);
	document.body.style.overflow = "hidden";
	document.addEventListener("keydown", onKey);
	panel.value?.focus();
});

onUnmounted(() => {
	open.splice(open.indexOf(me), 1);
	if (!open.length) document.body.style.overflow = "";
	document.removeEventListener("keydown", onKey);
	if (before instanceof HTMLElement && before.isConnected) before.focus();
});

defineExpose({ requestClose });
</script>

<template>
	<Teleport to="body">
		<div class="scrim" @click.self="asking || requestClose()">
			<aside ref="panel" class="sheet" role="dialog" aria-modal="true" :aria-label="label" tabindex="-1">
				<div v-if="asking" class="sheet-head confirm" role="alert">
					<b>Discard changes?</b>
					<button ref="keep" @click="stay">Keep editing</button>
					<button class="danger" @click="emit('close')">Discard</button>
				</div>
				<div v-else class="sheet-head">
					<button class="close" @click="requestClose">Close</button>
				</div>
				<slot />
			</aside>
		</div>
	</Teleport>
</template>

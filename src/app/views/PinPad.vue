<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { get, Offline } from "../api.ts";
import Sheet from "../Sheet.vue";
import { SKETCH, toast, type Photo } from "../state.ts";

const props = defineProps<{ x: number | null; y: number | null; photoId?: number | null }>();
const emit = defineEmits<{ pick: [point: { x: number; y: number }]; close: [] }>();
const point = ref(props.x != null && props.y != null ? { x: props.x, y: props.y } : null);
const others = ref<Photo[]>([]);
const sketch = ref<HTMLElement>();
const moved = computed(() => point.value != null && (point.value.x !== props.x || point.value.y !== props.y));
let dragging = false;

const clamp = (n: number) => Math.min(1, Math.max(0, n));

// Positions are stored as 0-1 fractions of the sketch, so they survive any screen size.
function place(event: MouseEvent) {
	const box = sketch.value!.getBoundingClientRect();
	point.value = { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
}

function grab(event: PointerEvent) {
	dragging = true;
	(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function drag(event: PointerEvent) {
	if (dragging) place(event);
}

function drop() {
	dragging = false;
}

function nudge(event: KeyboardEvent) {
	const step = event.shiftKey ? 0.05 : 0.01;
	const by = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, number[]>)[event.key];
	if (!by || !point.value) return;
	event.preventDefault();
	point.value = { x: clamp(point.value.x + by[0]), y: clamp(point.value.y + by[1]) };
}

onMounted(async () => {
	try {
		others.value = (await get<Photo[]>("/api/photos?limit=200")).filter((p) => p.id !== props.photoId && p.map_x != null && p.map_y != null);
	} catch (err) {
		if (!(err instanceof Offline)) toast(`The other pins did not load. ${(err as Error).message}`, "error");
	}
});
</script>

<template>
	<Sheet label="Pin on map" :dirty="moved" @close="emit('close')">
		<p>{{ point ? "Drag the pin, or tap a new place." : "Tap where this lives." }}<template v-if="others.length"> Faded pins show other entries.</template></p>
		<div ref="sketch" class="sketch" @click="place">
			<img :src="SKETCH" alt="Sketch of the area" draggable="false" />
			<i v-for="p in others" :key="p.id" class="pin other" aria-hidden="true" :style="{ left: `${p.map_x! * 100}%`, top: `${p.map_y! * 100}%` }" />
			<button
				v-if="point"
				class="pin-hit drag"
				aria-label="Pin. Drag it, or move it with the arrow keys."
				:style="{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }"
				@click.stop
				@pointerdown="grab"
				@pointermove="drag"
				@pointerup="drop"
				@pointercancel="drop"
				@keydown="nudge"
			>
				<i class="pin on" />
			</button>
		</div>
		<div class="actions stick">
			<button @click="emit('close')">Cancel</button>
			<button class="primary" :disabled="!point" @click="emit('pick', point!)">Save pin</button>
		</div>
	</Sheet>
</template>

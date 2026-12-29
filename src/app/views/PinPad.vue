<script setup lang="ts">
import { ref } from "vue";
import Sheet from "../Sheet.vue";
import { SKETCH } from "../state.ts";

const props = defineProps<{ x: number | null; y: number | null }>();
const emit = defineEmits<{ pick: [point: { x: number; y: number }]; close: [] }>();
const point = ref(props.x != null && props.y != null ? { x: props.x, y: props.y } : null);

// Positions are stored as 0-1 fractions of the sketch, so they survive any screen size.
function tap(event: MouseEvent) {
	const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
	point.value = { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
}
</script>

<template>
	<Sheet label="Pin on map" @close="emit('close')">
		<p>Tap where this lives</p>
		<div class="sketch" @click="tap">
			<img :src="SKETCH" alt="Yard sketch" />
			<i v-if="point" class="pin on" :style="{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }" />
		</div>
		<div class="actions">
			<button @click="emit('close')">Cancel</button>
			<button class="primary" :disabled="!point" @click="emit('pick', point!)">Save pin</button>
		</div>
	</Sheet>
</template>

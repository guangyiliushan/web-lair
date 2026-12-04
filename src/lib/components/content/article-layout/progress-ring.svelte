<script lang="ts">
	import { cn } from '$lib/utils';

	interface Props {
		/** Reading progress, 0–100. */
		percent: number;
		class?: string;
	}

	let { percent, class: className }: Props = $props();

	const RADIUS = 6;
	const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
	const clamped = $derived(Math.min(100, Math.max(0, percent)));
</script>

<svg viewBox="0 0 16 16" class={cn('-rotate-90', className)} aria-hidden="true">
	<circle
		cx="8"
		cy="8"
		r={RADIUS}
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		class="opacity-20"
	/>
	<circle
		cx="8"
		cy="8"
		r={RADIUS}
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		stroke-linecap="round"
		stroke-dasharray={CIRCUMFERENCE}
		stroke-dashoffset={CIRCUMFERENCE * (1 - clamped / 100)}
		class="transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none"
	/>
</svg>

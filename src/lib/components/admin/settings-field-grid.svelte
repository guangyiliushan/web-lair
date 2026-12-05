<script lang="ts">
	import { cn } from '$lib/utils.js';
	import type { Snippet } from 'svelte';

	/**
	 * Container for `SettingsField` cells: three columns on lg, two on sm, one
	 * on a narrow viewport (WCAG 1.4.10 reflow at 320px).
	 *
	 * Deliberately a plain `div` with `role="group"` rather than `Field.Group`:
	 * the latter's `gap-5` survives tailwind-merge next to `gap-x-6 gap-y-1.5`
	 * and would win or lose by stylesheet order. `role="group"` is what the
	 * shadcn Field docs describe for grouping, and it needs no legend.
	 */
	let {
		label,
		class: className,
		children
	}: { label: string; class?: string; children: Snippet } = $props();
</script>

<div
	role="group"
	aria-label={label}
	data-slot="settings-field-grid"
	class={cn('grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3', className)}
>
	{@render children()}
</div>

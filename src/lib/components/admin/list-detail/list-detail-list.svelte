<script lang="ts">
	import { cn, type WithElementRef } from '$lib/utils.js';
	import type { HTMLAttributes } from 'svelte/elements';
	import { getContext } from 'svelte';

	/**
	 * The list pane. Below 840px it is the only pane and **fills the shell** —
	 * without `flex-1` it sizes to its content and leaves dead space beside it.
	 * At 840px and up it becomes a fixed 20rem column beside the detail.
	 *
	 * A `<nav>` because the rows are links into records; the label keeps the
	 * landmark distinguishable from the app sidebar.
	 */
	let {
		ref = $bindable(null),
		label,
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLElement>> & {
		/** Accessible name for the region, e.g. the collection's own title. */
		label?: string;
	} = $props();

	const shell = getContext<{ detailOpen: boolean }>('list-detail:shell');
</script>

<nav
	bind:this={ref}
	aria-label={label}
	data-slot="list-detail-list"
	class={cn(
		'min-w-0 flex-1 flex-col',
		// Single pane: step aside while a detail is showing.
		shell.detailOpen ? 'hidden' : 'flex',
		// Two panes: always present, fixed column.
		'@min-[840px]/list-detail:flex @min-[840px]/list-detail:w-80 @min-[840px]/list-detail:flex-none @min-[840px]/list-detail:shrink-0 @min-[840px]/list-detail:border-r',
		className
	)}
	{...restProps}
>
	{@render children?.()}
</nav>

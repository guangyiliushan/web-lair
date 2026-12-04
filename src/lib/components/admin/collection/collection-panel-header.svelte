<script lang="ts">
	import { cn, type WithElementRef } from '$lib/utils.js';
	import type { HTMLAttributes } from 'svelte/elements';
	import type { Snippet } from 'svelte';

	/**
	 * The 44px bar at the top of a detail pane.
	 *
	 * The `<h1 tabindex="-1">` is the focus target `ListDetail.Detail` moves to
	 * when the selection changes — so a record panel gets an announced,
	 * focusable heading without the page repeating the contract.
	 */
	let {
		ref = $bindable(null),
		title,
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
		title: string;
		/** Meta badges, slug, counts, and panel-local actions. */
		children?: Snippet;
	} = $props();
</script>

<div
	bind:this={ref}
	data-slot="collection-panel-header"
	class={cn('flex h-11 shrink-0 items-center gap-2 border-b px-4', className)}
	{...restProps}
>
	<h1 class="min-w-0 flex-1 truncate text-sm font-semibold" tabindex="-1">{title}</h1>
	{@render children?.()}
</div>

<script lang="ts">
	import { cn, type WithElementRef } from '$lib/utils.js';
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * The body under a panel header.
	 *
	 * `scroll` (the default) is for panes whose whole content scrolls as one
	 * block (settings sections, a reader profile). Pass `scroll={false}` for
	 * record workspaces that give each section its own scroller — the column
	 * still fills the pane so those sections can use `flex-1`.
	 *
	 * `padded` matches the settings pages, which are plain stacked forms;
	 * record panes run edge-to-edge and own their inset.
	 */
	let {
		ref = $bindable(null),
		scroll = true,
		padded = false,
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
		scroll?: boolean;
		padded?: boolean;
	} = $props();
</script>

<div
	bind:this={ref}
	data-slot="collection-panel-body"
	class={cn(
		'min-h-0 flex-1',
		scroll ? 'overflow-y-auto' : 'flex flex-col',
		padded && 'p-4',
		className
	)}
	{...restProps}
>
	{@render children?.()}
</div>

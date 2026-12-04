<script lang="ts">
	import { cn, type WithElementRef } from '$lib/utils.js';
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * The detail pane's layout box: a `detail` container for the
	 * `@min-[32rem]/detail` variants plus the column every panel uses.
	 *
	 * `ListDetail.Detail` already renders a `flex flex-col min-h-0 flex-1`
	 * child; this one only adds the named container and the record panes'
	 * own stacking context.
	 */
	let {
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> = $props();
</script>

<div
	bind:this={ref}
	data-slot="collection-panel"
	class={cn('@container/detail flex min-h-0 flex-1 flex-col', className)}
	{...restProps}
>
	{@render children?.()}
</div>

<script lang="ts">
	import { cn, type WithElementRef } from '$lib/utils.js';
	import type { HTMLAttributes } from 'svelte/elements';
	import { setContext } from 'svelte';

	/**
	 * Admin list-detail shell.
	 *
	 * One markup tree owns both the two-pane and the single-pane layout. The
	 * pane count is decided by a **container** query at 840px — Material 3's
	 * Expanded lower bound, where two panes become recommended — not by a
	 * viewport query. The admin sidebar is collapsible, so the space actually
	 * available to this shell is not the window width.
	 *
	 * Under 840px only one pane shows at a time: the list when nothing is
	 * selected, the detail when something is ("Only one view is
	 * visible at a time, either list or detail"). `detailOpen` drives that.
	 */
	let {
		ref = $bindable(null),
		detailOpen = false,
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
		/** Whether a detail is currently shown. Drives single-pane switching. */
		detailOpen?: boolean;
	} = $props();

	// A plain getter, not a mirrored `$state`. The prop already is the state, so
	// reading it here keeps SSR and the first client paint in agreement — a
	// `$effect` sync would not run on the server, and a `false` seed rendered
	// the wrong pane on a deep link until hydration.
	const shell = {
		get detailOpen() {
			return detailOpen;
		}
	};
	setContext('list-detail:shell', shell);
</script>

<div
	bind:this={ref}
	data-slot="list-detail"
	data-detail-open={detailOpen ? '' : undefined}
	class={cn('@container/list-detail flex min-h-0 flex-1', className)}
	{...restProps}
>
	{@render children?.()}
</div>

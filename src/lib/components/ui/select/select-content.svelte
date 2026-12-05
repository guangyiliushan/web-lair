<script lang="ts">
	// Content already wraps `SelectPrimitive.Content` in `SelectPortal`, so a
	// caller-side `<Select.Portal>` would nest a second portal and break the
	// layer (the dropdown never opens). Never wrap this component
	// in a portal; to relocate the layer inside a Sheet/Dialog use `portalProps`.
	import { Select as SelectPrimitive } from 'bits-ui';
	import SelectPortal from './select-portal.svelte';
	import SelectScrollUpButton from './select-scroll-up-button.svelte';
	import SelectScrollDownButton from './select-scroll-down-button.svelte';
	import { cn, type WithoutChild } from '$lib/utils.js';
	import type { ComponentProps } from 'svelte';
	import type { WithoutChildrenOrChild } from '$lib/utils.js';

	let {
		ref = $bindable(null),
		class: className,
		sideOffset = 4,
		portalProps,
		children,
		preventScroll = true,
		// Keep the (clamped) list off the viewport edge. The clamp above reads
		// the same boundary, so a larger padding here means the `max-h` and the
		// placement agree instead of the list hanging 20px past the top.
		collisionPadding = 8,
		...restProps
	}: WithoutChild<SelectPrimitive.ContentProps> & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof SelectPortal>>;
	} = $props();
</script>

<SelectPortal {...portalProps}>
	<SelectPrimitive.Content
		bind:ref
		{sideOffset}
		{preventScroll}
		{collisionPadding}
		data-slot="select-content"
		class={cn(
			'relative isolate z-50 max-h-(--bits-select-content-available-height) min-w-36 overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
			className
		)}
		{...restProps}
	>
		<SelectScrollUpButton />
		<!-- `flex-none!` beats bits-ui's inline `flex: 1 1 0%`, so the viewport
		     sizes to its items and the clamped listbox above is the only scroll
		     container. That is deliberate: a scrollable `role="presentation"`
		     wrapper trips axe's `scrollable-region-focusable`, and making it
		     focusable instead turns it into an illegal listbox child
		     (`aria-required-children`). Keyboard navigation is unaffected —
		     bits-ui scrolls the highlighted row with `scrollIntoView`, which
		     walks up to whichever ancestor scrolls. -->
		<SelectPrimitive.Viewport
			class={cn('w-full min-w-(--bits-select-anchor-width) flex-none! scroll-my-1 p-1')}
		>
			{@render children?.()}
		</SelectPrimitive.Viewport>
		<SelectScrollDownButton />
	</SelectPrimitive.Content>
</SelectPortal>

<script lang="ts">
	import { Empty } from '$lib/components/ui/empty';
	import type { Component } from 'svelte';

	/** The "nothing selected" placeholder the four collection index pages share. */
	let { Icon, title, hint }: { Icon: Component; title: string; hint?: string } = $props();
</script>

<div class="flex h-full items-center justify-center">
	<Empty>
		<div class="flex flex-col items-center gap-1">
			<Icon class="size-8 text-muted-foreground/40" />
			<h3 class="text-lg font-semibold tracking-tight">{title}</h3>
			{#if hint}<p class="text-sm text-muted-foreground">{hint}</p>{/if}
		</div>
	</Empty>
</div>

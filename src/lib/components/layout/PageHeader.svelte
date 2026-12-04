<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		title,
		id,
		description,
		meta,
		controls
	}: {
		title: string;
		id?: string;
		description?: string;
		/** 标题右侧的计数或徽标，与标题基线对齐。 */
		meta?: Snippet;
		/** 分隔线下方的一行控件（筛选胶囊等），与内容同列同轴。 */
		controls?: Snippet;
	} = $props();

	const fallbackId = $props.id();
	const headingId = $derived(id ?? fallbackId);
</script>

<header class="mb-6 min-w-0">
	<div class="flex items-baseline justify-between gap-4">
		<h1 id={headingId} class="text-3xl font-normal text-balance">{title}</h1>
		{#if meta}
			<div class="shrink-0">{@render meta()}</div>
		{/if}
	</div>
	{#if description}
		<p class="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">{description}</p>
	{/if}
	<div class="mt-6 h-px w-8 bg-primary/70"></div>
	{#if controls}
		<div class="mt-4">{@render controls()}</div>
	{/if}
</header>

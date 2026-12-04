<script lang="ts">
	import { SeoHead } from '$lib/components/seo';
	import PageHeader from '$lib/components/layout/PageHeader.svelte';
	import PageShell from '$lib/components/layout/PageShell.svelte';
	import ProjectCard from '$lib/components/projects/ProjectCard.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import { m } from '$lib/paraglide/messages';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const headingId = $props.id();
	const pageTitle = m.projects_title();
</script>

<SeoHead path="/projects" title={pageTitle} />

<PageShell>
	<PageHeader id={headingId} title={pageTitle} description={m.projects_desc()} />

	{#await data.rows}
		<div class="grid grid-cols-1 gap-4 sm:grid-cols-2" aria-hidden="true">
			{#each [0, 1, 2, 3, 4, 5] as i (i)}
				<Skeleton class="h-40 w-full" />
			{/each}
		</div>
	{:then rows}
		{#if rows.length === 0}
			<p class="pb-6 text-sm text-muted-foreground">{m.projects_empty()}</p>
		{:else}
			<div class="grid grid-cols-1 gap-4 sm:grid-cols-2" role="list" aria-labelledby={headingId}>
				{#each rows as row (row.id)}
					<ProjectCard project={row} />
				{/each}
			</div>
		{/if}
	{/await}
</PageShell>

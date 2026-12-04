<script lang="ts">
	import { SeoHead } from '$lib/components/seo';
	import PageHeader from '$lib/components/layout/PageHeader.svelte';
	import PageShell from '$lib/components/layout/PageShell.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import { m } from '$lib/paraglide/messages';
	import { siteHref } from '$lib/utils/href';
	import IconBulb from '@tabler/icons-svelte-runes/icons/bulb';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const headingId = $props.id();
	const pageTitle = m.thoughts_title();
</script>

<SeoHead path="/thoughts" title={pageTitle} />

<PageShell>
	<PageHeader id={headingId} title={pageTitle} description={m.nav_more_thoughts_desc()} />

	{#await data.rows}
		<div class="flex flex-col gap-4 pb-6" aria-hidden="true">
			{#each [0, 1, 2, 3] as i (i)}
				<Skeleton class="h-20 w-full" />
			{/each}
		</div>
	{:then rows}
		{#if rows.length === 0}
			<p class="pb-6 text-sm text-muted-foreground">{m.thoughts_empty()}</p>
		{:else}
			<div class="divide-y divide-border/60" role="list" aria-labelledby={headingId}>
				{#each rows as row (row.id)}
					<article role="listitem" class="group py-6">
						<a href={siteHref(`/thoughts/${row.id}`)} class="block">
							<div class="flex items-start gap-3">
								<IconBulb class="mt-1 size-4 shrink-0 text-muted-foreground/60" />
								<div class="min-w-0 flex-1">
									<p class="text-base leading-7 wrap-break-word whitespace-pre-wrap">
										{row.content}
									</p>
									<span class="mt-2 block text-xs text-muted-foreground">{row.dateLabel}</span>
								</div>
							</div>
						</a>
					</article>
				{/each}
			</div>
		{/if}
	{/await}
</PageShell>

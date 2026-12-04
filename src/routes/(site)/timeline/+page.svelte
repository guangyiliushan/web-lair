<script lang="ts">
	import { resolve } from '$app/paths';
	import { SeoHead } from '$lib/components/seo';
	import PageHeader from '$lib/components/layout/PageHeader.svelte';
	import PageShell from '$lib/components/layout/PageShell.svelte';
	import FilterChips from '$lib/components/layout/FilterChips.svelte';
	import { m } from '$lib/paraglide/messages';
	import { siteHref } from '$lib/utils/href';
	import LockMark from '$lib/components/notes/LockMark.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const pageTitle = m.nav_timeline();

	// Locale-prefixed paths are runtime aliases; resolve still adds SvelteKit's configured base.
	const filters = [
		{ key: 'all', label: m.timeline_filter_all() },
		{ key: 'post', label: m.nav_timeline_posts() },
		{ key: 'note', label: m.nav_timeline_notes() }
	] as const;

	const typeChips = $derived(
		filters.map((filter) => ({
			href:
				filter.key === 'all'
					? resolve(siteHref('/timeline') as '/timeline')
					: filter.key === 'post'
						? resolve(siteHref('/timeline?type=post') as '/timeline?type=post')
						: resolve(siteHref('/timeline?type=note') as '/timeline?type=note'),
			label: filter.label,
			active: data.type === filter.key
		}))
	);
</script>

<!-- Filtered views canonicalise on the unfiltered path. -->
<SeoHead path="/timeline" title={pageTitle} />

<PageShell>
	<PageHeader title={pageTitle}>
		{#snippet meta()}
			<span class="text-xs text-muted-foreground">
				{m.timeline_entry_count({ count: data.totalCount })}
			</span>
		{/snippet}
		{#snippet controls()}
			<FilterChips items={typeChips} ariaLabel={m.nav_timeline()} />
		{/snippet}
	</PageHeader>

	{#if data.totalCount > 0}
		<div class="min-w-0">
			{#each data.years as year (year.year)}
				<section class="mb-9 last:mb-0" aria-labelledby={`timeline-year-${year.year}`}>
					<div class="mb-3 flex items-baseline justify-between gap-4">
						<h2
							id={`timeline-year-${year.year}`}
							class="text-2xl leading-none font-medium tracking-tight"
						>
							{year.year}
						</h2>
						<span class="text-xs text-muted-foreground">
							{m.timeline_entry_count({ count: year.count })}
						</span>
					</div>

					{#each year.months as month (`${year.year}-${month.month}`)}
						<div class="timeline-month">
							<h3 class="timeline-month-heading py-2 text-sm text-muted-foreground">
								{month.label}
							</h3>
							<ul>
								{#each month.items as item (item.kind + item.slug)}
									<li>
										<a
											href={item.kind === 'note'
												? resolve(siteHref(`/notes/${item.slug}`) as '/notes/[slug]')
												: resolve(siteHref(`/posts/${item.slug}`) as '/posts/[slug]')}
											class="timeline-entry group grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-baseline gap-x-3 border-b border-foreground/5 px-2.5 py-3 text-sm transition-colors hover:bg-primary/5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
										>
											<time
												datetime={item.dateTime}
												aria-label={item.date}
												title={item.date}
												class="text-xs font-medium text-muted-foreground/65 tabular-nums"
											>
												{item.day}
											</time>
											<span
												class="flex min-w-0 items-center gap-1.5 text-foreground/85 transition-colors group-hover:text-primary group-focus-visible:text-primary"
											>
												<span class="min-w-0 text-pretty">{item.title}</span>
												{#if item.locked}
													<LockMark class="size-3.5 shrink-0 text-muted-foreground/60" />
												{/if}
											</span>
											<span
												class="rounded-md bg-primary/5 px-1.5 py-0.5 text-[10px] whitespace-nowrap text-muted-foreground"
											>
												{item.kind === 'post' ? m.nav_timeline_posts() : m.nav_timeline_notes()}
											</span>
										</a>
									</li>
								{/each}
							</ul>
						</div>
					{/each}
				</section>
			{/each}
		</div>
	{:else}
		<p class="text-sm text-muted-foreground">{m.timeline_empty()}</p>
	{/if}
</PageShell>

<style>
	.timeline-month {
		position: relative;
		margin-left: 0.25rem;
		padding-left: 1.25rem;
		border-left: 1px solid color-mix(in oklch, var(--border-strong) 55%, transparent);
	}

	.timeline-month + .timeline-month {
		margin-top: 1rem;
	}

	.timeline-month-heading {
		position: relative;
	}

	.timeline-month-heading::before {
		position: absolute;
		top: 50%;
		left: -1.58rem;
		width: 0.44rem;
		height: 0.44rem;
		border-radius: 50%;
		background: var(--primary-text);
		box-shadow: 0 0 0 4px var(--background);
		content: '';
		transform: translateY(-50%);
	}
</style>

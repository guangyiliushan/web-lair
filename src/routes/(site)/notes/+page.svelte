<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { SeoHead } from '$lib/components/seo';
	import PageHeader from '$lib/components/layout/PageHeader.svelte';
	import PageShell from '$lib/components/layout/PageShell.svelte';
	import FilterChips from '$lib/components/layout/FilterChips.svelte';
	import NoteRows from '$lib/components/notes/NoteRows.svelte';
	import NotePagination from '$lib/components/notes/NotePagination.svelte';
	import { m } from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import { siteHref } from '$lib/utils/href';
	import { NOTE_PAGE_SIZE } from '$lib/utils/note-meta';
	import { notesFilterHref } from '$lib/utils/note-links';
	import LockMark from '$lib/components/notes/LockMark.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const pageTitle = m.notes_title();

	// Paginated views are self-canonical; filters consolidate on `/notes`.
	const listPath = $derived(`/notes${data.page > 1 ? `?page=${data.page}` : ''}`);

	const topicChips = $derived([
		{
			href: siteHref(notesFilterHref(data.filters, { topic: null })),
			label: m.notes_filter_all(),
			active: !data.filters.topic
		},
		...data.topics.map((topic) => ({
			href: siteHref(notesFilterHref(data.filters, { topic: topic.slug })),
			label: topic.name,
			hint: topic.total,
			active: data.filters.topic === topic.slug
		}))
	]);

	const yearChips = $derived([
		{
			href: siteHref(notesFilterHref(data.filters, { year: null })),
			label: m.notes_filter_all(),
			active: data.filters.year === null
		},
		...data.years.map((year) => ({
			href: siteHref(notesFilterHref(data.filters, { year })),
			label: String(year),
			active: data.filters.year === year
		}))
	]);
</script>

<SeoHead path={listPath} title={pageTitle} />

<PageShell>
	<PageHeader title={pageTitle}>
		{#snippet controls()}
			{#if data.topics.length > 0}
				<FilterChips items={topicChips} ariaLabel={m.notes_topic_heading()} />
			{/if}
			{#if data.years.length > 1 || data.filters.year !== null}
				<FilterChips class="mt-1.5" items={yearChips} ariaLabel={m.notes_filter_years()} />
			{/if}
		{/snippet}
	</PageHeader>

	{#if data.pinnedNote}
		<Card.Root
			class="overflow-hidden rounded-lg border bg-card/50 p-0 transition-all duration-200 hover:-translate-y-px hover:bg-card/70 hover:shadow-[0_2px_16px_rgba(0,0,0,0.05)] dark:border-white/5 dark:bg-white/4 dark:hover:bg-white/6"
		>
			<a
				href={siteHref(`/notes/${data.pinnedNote.slug}`)}
				class="block rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
			>
				{#if data.pinnedNote.image}
					<img
						src={data.pinnedNote.image}
						alt=""
						loading="eager"
						fetchpriority="high"
						decoding="async"
						class="aspect-video w-full object-cover"
					/>
				{/if}
				<div class="p-5">
					<Card.Header class="p-0">
						<div class="mb-2 text-xs font-medium tracking-[1px] text-primary">
							{m.notes_pinned()}
						</div>
						<Card.Title class="flex items-center gap-2 text-lg font-medium">
							{data.pinnedNote.title}
							{#if data.pinnedNote.locked}
								<LockMark class="size-4 text-muted-foreground" />
							{/if}
						</Card.Title>
					</Card.Header>
					{#if data.pinnedNote.excerpt}
						<Card.Content class="mt-2 p-0">
							<p class="line-clamp-2 text-sm leading-relaxed text-muted-foreground">
								{data.pinnedNote.excerpt}
							</p>
						</Card.Content>
					{/if}
					<Card.Footer class="mt-3 p-0 text-xs">
						<span class="whitespace-nowrap text-muted-foreground">{data.pinnedNote.date}</span>
					</Card.Footer>
				</div>
			</a>
		</Card.Root>
	{/if}

	<div
		class={cn('flex items-center justify-between border-b border-border/50 pb-3', {
			'mt-5': Boolean(data.pinnedNote)
		})}
	>
		<span class="text-xs text-muted-foreground">{m.notes_count({ count: data.total })}</span>
	</div>

	{#if data.notes.length > 0}
		<NoteRows items={data.notes} />
	{:else if !data.pinnedNote}
		<p class="mt-10 text-sm text-muted-foreground">
			{data.filters.topic || data.filters.year !== null ? m.notes_filter_empty() : m.notes_empty()}
		</p>
	{/if}

	<NotePagination
		page={data.page}
		totalPages={data.totalPages}
		total={data.total}
		perPage={NOTE_PAGE_SIZE}
		href={(target) => notesFilterHref(data.filters, { page: target })}
	/>
</PageShell>

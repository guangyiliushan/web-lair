<script lang="ts">
	import { SeoHead } from '$lib/components/seo';
	import PageHeader from '$lib/components/layout/PageHeader.svelte';
	import PageShell from '$lib/components/layout/PageShell.svelte';
	import FilterChips from '$lib/components/layout/FilterChips.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import { m } from '$lib/paraglide/messages';
	import { siteHref } from '$lib/utils/href';
	import { MOMENT_KINDS, type MomentKind } from '$lib/utils/moment-meta';
	import IconWriting from '@tabler/icons-svelte-runes/icons/writing';
	import IconThumbUp from '@tabler/icons-svelte-runes/icons/thumb-up';
	import IconThumbDown from '@tabler/icons-svelte-runes/icons/thumb-down';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const kindLabels: Record<MomentKind, () => string> = {
		life: m.moments_kind_life,
		tech: m.moments_kind_tech,
		media: m.moments_kind_media,
		other: m.moments_kind_other
	};

	const headingId = $props.id();
	const pageTitle = m.moments_title();

	const kindChips = $derived([
		{ href: siteHref('/moments'), label: m.moments_kind_all(), active: !data.kind },
		...MOMENT_KINDS.map((kind) => ({
			href: siteHref(`/moments?kind=${kind}`),
			label: kindLabels[kind](),
			active: data.kind === kind
		}))
	]);
</script>

<SeoHead path="/moments" title={pageTitle} />

<PageShell>
	<PageHeader id={headingId} title={pageTitle}>
		{#snippet controls()}
			<FilterChips items={kindChips} ariaLabel={m.moments_kind_heading()} />
		{/snippet}
	</PageHeader>

	{#await data.rows}
		<div class="flex flex-col gap-4 pb-6" aria-hidden="true">
			{#each [0, 1, 2, 3] as i (i)}
				<Skeleton class="h-20 w-full" />
			{/each}
		</div>
	{:then rows}
		{#if rows.length === 0}
			<p class="pb-6 text-sm text-muted-foreground">{m.moments_empty()}</p>
		{:else}
			<div class="flex flex-col gap-4 pb-6" role="list" aria-labelledby={headingId}>
				{#each rows as row (row.id)}
					<article
						role="listitem"
						class="rounded-lg border border-border/60 p-4 transition-colors hover:border-border hover:bg-muted/30"
					>
						<a href={siteHref(`/moments/${row.id}`)} class="block">
							<div class="flex items-start gap-3">
								<IconWriting class="mt-0.5 size-4 shrink-0 text-muted-foreground/60" />
								<div class="min-w-0 flex-1">
									<p class="text-base leading-7 wrap-break-word whitespace-pre-wrap">
										{row.excerpt}
									</p>
									<div
										class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground"
									>
										<span class="rounded border px-1.5 py-0.5">
											{kindLabels[row.type as MomentKind]?.() ?? row.type}
										</span>
										<span>{row.dateLabel}</span>
										<span class="inline-flex items-center gap-2">
											<span class="inline-flex items-center gap-1">
												<IconThumbUp class="size-3.5" aria-hidden="true" />
												<span class="sr-only">{m.moments_vote_up()} </span>{row.up}
											</span>
											<span class="h-3 w-px bg-border"></span>
											<span class="inline-flex items-center gap-1">
												<IconThumbDown class="size-3.5" aria-hidden="true" />
												<span class="sr-only">{m.moments_vote_down()} </span>{row.down}
											</span>
										</span>
									</div>
								</div>
							</div>
						</a>
					</article>
				{/each}
			</div>
		{/if}
	{/await}
</PageShell>

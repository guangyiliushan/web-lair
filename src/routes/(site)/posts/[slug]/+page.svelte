<script lang="ts">
	import { browser } from '$app/environment';
	import { CommentsSection, SegmentCommentLayer } from '$lib/components/comments';
	import { ContentLicense } from '$lib/components/content';
	import { InlineToc, createArticleLayout } from '$lib/components/content/article-layout';
	import { MarkdownRenderer } from '$lib/components/markdown';
	import { PostTranslationMenu } from '$lib/components/posts';
	import ContentPresence from '$lib/components/presence/content-presence.svelte';
	import { SeoHead } from '$lib/components/seo';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { localizeHref } from '$lib/paraglide/runtime';
	import { m } from '$lib/paraglide/messages';
	import { licenseUrl } from '$lib/utils/content-license';
	import IconEye from '@tabler/icons-svelte-runes/icons/eye';
	import IconHeart from '@tabler/icons-svelte-runes/icons/heart';
	import IconSparkles from '@tabler/icons-svelte-runes/icons/sparkles';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// Segment comments need the live article root (selection -> anchor).
	let articleHost = $state<HTMLElement | null>(null);
	const layout = createArticleLayout(() => data.headings.length);

	function writingText(origin: string | null | undefined): string {
		switch (origin) {
			case 'none':
				return m.post_provenance_writing_none();
			case 'assist':
				return m.post_provenance_writing_assist();
			case 'mostly_ai':
				return m.post_provenance_writing_mostly();
			case 'ai_full':
				return m.post_provenance_writing_full();
			default:
				return m.post_provenance_writing_undisclosed();
		}
	}

	function translationText(
		origin: string | null | undefined,
		isTranslation: boolean
	): string | null {
		if (!isTranslation) return null;
		switch (origin) {
			case 'ai':
				return m.post_provenance_translation_ai();
			case 'machine':
				return m.post_provenance_translation_machine();
			case 'human':
				return m.post_provenance_translation_human();
			default:
				return m.post_provenance_translation_undisclosed();
		}
	}

	// The AI trigger is always rendered: an undisclosed post must say so
	// (null ≠ none), and the disclosure value is the button's accessible name.
</script>

{#snippet articleActions(variant: 'rail' | 'inline')}
	{#await import('$lib/components/content/article-layout/article-actions.svelte') then module}
		{@const ArticleActions = module.default}
		<ArticleActions
			{variant}
			title={data.post.title}
			commentsHref={data.discussion ? '#comments' : null}
			subscribeHref={localizeHref('/subscribe')}
			rssHref={localizeHref('/rss.xml')}
			class={variant === 'inline' ? 'mt-10' : undefined}
		/>
	{/await}
{/snippet}

<SeoHead
	path={data.seo.path}
	alternates={data.seo.alternates}
	title={data.post.title}
	ogTitle={data.post.title}
	ogType="article"
	ogDescription={data.post.summary}
	image={data.seo.image}
	article={{
		publishedAt: data.post.publishedAt,
		updatedAt: data.post.updatedAt,
		timeRequiredSeconds: data.readingSeconds,
		section: data.post.category,
		authorName: data.siteOwner?.name,
		licenseUrl: data.license ? licenseUrl(data.license) : null
	}}
/>

{#if layout.current.showProgressRail}
	{#await import('$lib/components/presence/reader-progress-rail.svelte') then module}
		{@const ReaderProgressRail = module.default}
		<ReaderProgressRail
			readingSeconds={data.readingSeconds}
			container={articleHost}
			contentId={data.post.id}
			presence={data.presence}
		/>
	{/await}
{/if}

<article class="article-shell mx-auto mt-6 px-4 lg:mt-20 lg:px-0">
	<div
		class="article-layout-grid"
		data-locked="false"
		data-toc={data.headings.length >= 2 ? 'true' : 'false'}
	>
		<aside class="article-layout-left" data-slot="article-left">
			{#if layout.current.showLeftColumn}
				<div class="sticky top-24 flex max-h-[calc(100svh-8rem)] flex-col gap-4 overflow-y-auto">
					{#await import('$lib/components/content/article-layout/article-progress-card.svelte') then module}
						{@const ArticleProgressCard = module.default}
						<ArticleProgressCard container={articleHost} />
					{/await}
				</div>
			{/if}
		</aside>

		<div class="article-layout-main">
			<header class="relative border-b border-border/50 pb-6">
				<h1 class="text-center text-3xl font-normal">{data.post.title}</h1>
				<div
					data-testid="post-detail-meta"
					class="mt-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
				>
					<span
						data-testid="post-detail-date"
						class="flex basis-full items-center justify-center gap-x-2 whitespace-nowrap md:basis-auto"
					>
						<span>{data.post.date}</span>
						{#if data.post.edited}
							<span class="flex items-center gap-x-2">
								<span aria-hidden="true">·</span>
								<span>edited</span>
							</span>
						{/if}
					</span>

					<!-- Taxonomy: its own full-width row on mobile, inline from md up. -->
					<span
						data-testid="post-detail-tags"
						class="order-last flex min-w-0 basis-full items-center justify-center gap-x-2 md:order-0 md:basis-auto"
					>
						<span aria-hidden="true" class="hidden shrink-0 md:inline">·</span>
						<span class="min-w-0 truncate">
							<span class="text-primary-text">{data.post.category}</span>
							{#each data.post.tags as tag, i (tag)}<span>{i === 0 ? ' / ' : ', '}</span><span
									class="text-primary-text">{tag}</span
								>{/each}
						</span>
					</span>

					<!-- Stats + provenance: one row of their own on mobile, inline from md up. -->
					<span
						data-testid="post-detail-stats"
						class="flex basis-full flex-wrap items-center justify-center gap-x-2 gap-y-1 md:basis-auto"
					>
						<span class="flex items-center gap-x-2 whitespace-nowrap">
							<span aria-hidden="true" class="hidden md:inline">·</span>
							<span data-testid="post-views" class="inline-flex items-center gap-1 tabular-nums">
								<IconEye class="size-3.5" />
								<span>{data.post.views}</span>
								<span class="hidden sm:inline">reads</span>
							</span>
						</span>
						<span class="flex items-center gap-x-2 whitespace-nowrap">
							<span aria-hidden="true">·</span>
							<span data-testid="post-likes" class="inline-flex items-center gap-1 tabular-nums">
								<IconHeart class="size-3.5" />
								<span>{data.post.likes}</span>
								<span class="hidden sm:inline">likes</span>
							</span>
						</span>
						{#key data.post.id}
							<ContentPresence contentId={data.post.id} config={data.presence} strip={false} />
						{/key}
						<Tooltip.Root>
							<Tooltip.Trigger>
								{#snippet child({ props })}
									<button
										{...props}
										data-testid="post-ai-trigger"
										type="button"
										class="inline-flex items-center gap-1 rounded-sm whitespace-nowrap transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground"
										aria-label={m.post_provenance_show_disclosure({
											label: writingText(data.provenance.writingOrigin)
										})}
									>
										<IconSparkles class="size-3.5" />
										<span>{writingText(data.provenance.writingOrigin)}</span>
									</button>
								{/snippet}
							</Tooltip.Trigger>
							<Tooltip.Content
								data-testid="post-ai-card"
								side="bottom"
								class="pointer-events-none w-80 max-w-[calc(100vw-2rem)] flex-col items-stretch gap-2 rounded-lg border border-border bg-card p-3 text-left text-xs text-card-foreground shadow-lg"
							>
								<div class="flex flex-col gap-1">
									<strong class="font-medium">{m.post_provenance_tooltip_writing()}</strong>
									<span class="text-muted-foreground">
										{writingText(data.provenance.writingOrigin)}
										{#if data.provenance.aiHelp?.length}
											{m.post_provenance_ai_helped({ items: data.provenance.aiHelp.join(', ') })}
										{/if}
									</span>
								</div>
							</Tooltip.Content>
						</Tooltip.Root>
						{#if data.provenance.isTranslation && data.provenance.translationOrigin}
							<span data-testid="post-translation" class="hidden whitespace-nowrap md:inline">
								{translationText(data.provenance.translationOrigin, true)}
							</span>
						{/if}
						{#if data.post.translations.length > 1}
							<PostTranslationMenu translations={data.post.translations} current={data.post.lang} />
						{/if}
						{#if data.license && data.licensePlacement === 'meta'}
							<span aria-hidden="true">·</span>
							<ContentLicense license={data.license} />
						{/if}
					</span>
				</div>
			</header>

			<!-- AI-adopted summaries only: pre-existing human summaries keep the legacy
	     page shape, so no article gains new visible UI. -->
			{#if data.post.summary && data.post.summaryAi}
				<div class="mt-6 rounded-lg border border-border/60 bg-muted/20 px-4 py-3">
					<p class="text-sm leading-relaxed text-muted-foreground">{data.post.summary}</p>
					{#if data.post.summaryAi}
						<span
							class="mt-2 inline-flex items-center gap-1 rounded-full border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground"
						>
							<IconSparkles class="size-3" />
							{m.post_summary_ai_badge()}
						</span>
					{/if}
				</div>
			{/if}

			<InlineToc headings={data.headings} />

			<div class="mt-8" bind:this={articleHost}>
				<MarkdownRenderer html={data.html} prose />
			</div>

			{#if browser && layout.current.showInlineActions}
				{@render articleActions('inline')}
			{/if}
		</div>

		<aside class="article-layout-right" data-slot="article-right">
			{#if layout.current.showSidebar}
				{#await import('$lib/components/content/table-of-contents/article-toc.svelte') then module}
					{@const ArticleToc = module.default}
					<ArticleToc headings={data.headings} container={articleHost}>
						{#if layout.current.showSideActions}
							{@render articleActions('rail')}
						{/if}
					</ArticleToc>
				{/await}
			{/if}
		</aside>
	</div>

	{#if data.discussion && articleHost}
		<SegmentCommentLayer
			container={articleHost}
			threads={data.discussion}
			canComment={data.viewer.canComment}
			loginUrl={data.viewer.loginUrl}
			form={form ?? null}
		/>
	{/if}

	<div
		class="article-layout-grid article-layout-comments"
		data-toc={data.headings.length >= 2 ? 'true' : 'false'}
	>
		<div class="article-layout-main">
			<!-- "Read next": author-picked, already filtered to visible posts. Hidden
			     when empty so a post without picks keeps the old page shape. -->
			{#if data.related.length > 0}
				<section class="mt-12 border-t border-border/50 pt-6" data-testid="post-related">
					<h2 class="text-xs font-medium tracking-[2.5px] text-muted-foreground uppercase">
						{m.post_related_heading()}
					</h2>
					<ul class="mt-4 flex flex-col gap-3">
						{#each data.related as entry (entry.href)}
							<li>
								<a href={entry.href} class="group block" data-testid="post-related-link">
									<span
										class="text-base font-medium transition-colors group-hover:text-primary-text"
									>
										{entry.title}
									</span>
									{#if entry.summary}
										<span class="mt-0.5 line-clamp-2 block text-sm text-muted-foreground">
											{entry.summary}
										</span>
									{/if}
								</a>
							</li>
						{/each}
					</ul>
				</section>
			{/if}

			{#if data.discussion}
				<CommentsSection
					targetType="post"
					threads={data.discussion}
					canComment={data.viewer.canComment}
					emailVerified={data.viewer.emailVerified}
					loginUrl={data.viewer.loginUrl}
					form={form ?? null}
					privacyNotice={data.viewer.privacyNotice}
					countryOptIn={data.viewer.countryOptIn}
					commentsClosed={data.viewer.commentsClosed}
				/>
			{/if}

			<footer class="mt-16 border-t border-border/40 pt-5">
				<div class="flex flex-wrap items-center justify-between gap-3">
					<a
						href={localizeHref('/posts')}
						class="text-xs font-medium tracking-[2.5px] text-muted-foreground uppercase transition-colors hover:text-primary-text"
					>
						← Back to posts
					</a>
					<div class="flex flex-wrap items-center gap-4">
						{#if data.license && data.licensePlacement === 'footer'}
							<ContentLicense license={data.license} />
						{/if}
						<a
							href={localizeHref('/ai-disclosure')}
							class="text-xs text-muted-foreground underline underline-offset-4 transition-colors hover:text-primary-text"
						>
							{m.ai_disclosure_link()}
						</a>
					</div>
				</div>
			</footer>
		</div>
	</div>
</article>

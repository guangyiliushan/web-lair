<script lang="ts">
	import { browser } from '$app/environment';
	import { CommentsSection, SegmentCommentLayer } from '$lib/components/comments';
	import { ContentLicense } from '$lib/components/content';
	import { InlineToc, createArticleLayout } from '$lib/components/content/article-layout';
	import TranslationMenu from '$lib/components/content/TranslationMenu.svelte';
	import { MarkdownRenderer } from '$lib/components/markdown';
	import ContentPresence from '$lib/components/presence/content-presence.svelte';
	import { SeoHead } from '$lib/components/seo';
	import { getLocale, localizeHref } from '$lib/paraglide/runtime';
	import { m } from '$lib/paraglide/messages';
	import { licenseUrl } from '$lib/utils/content-license';
	import {
		NOTE_EMOTION_LABELS,
		NOTE_MOOD_LABELS,
		noteWeatherLabel,
		type NoteLang,
		type NoteMood
	} from '$lib/utils/note-meta';
	import IconPin from '@tabler/icons-svelte-runes/icons/pin';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// Segment comments need the live article root (selection -> anchor).
	let articleHost = $state<HTMLElement | null>(null);
	const layout = createArticleLayout(() => data.headings.length);

	const lang = getLocale() as NoteLang;
	const gateClosed = $derived(data.gate.locked && !data.gate.unlocked);
	const moodLabel = $derived(
		data.note.mood ? NOTE_MOOD_LABELS[data.note.mood as NoteMood]?.[lang] : null
	);
	const emotionText = $derived(
		data.note.emotions
			? data.note.emotions
					.map(
						(token) =>
							NOTE_EMOTION_LABELS[token as keyof typeof NOTE_EMOTION_LABELS]?.[lang] ?? token
					)
					.join(' / ')
			: null
	);
	const weatherLabel = $derived(noteWeatherLabel(data.note.weatherCode, lang));
	const temperature = $derived(
		data.note.temperatureC !== null && data.note.temperatureC !== undefined
			? `${data.note.temperatureC}°C`
			: null
	);
	// The unlock failure shape ({message}) and the comment form shape are
	// different action results; pick the gate message explicitly.
	const gateMessage = $derived(
		form && 'message' in form && typeof form.message === 'string' ? form.message : null
	);
</script>

{#snippet articleActions(variant: 'rail' | 'inline')}
	{#await import('$lib/components/content/article-layout/article-actions.svelte') then module}
		{@const ArticleActions = module.default}
		<ArticleActions
			{variant}
			title={data.note.title}
			commentsHref={!gateClosed && data.discussion ? '#comments' : null}
			subscribeHref={localizeHref('/subscribe')}
			rssHref={localizeHref('/rss.xml')}
			class={variant === 'inline' ? 'mt-10' : undefined}
		/>
	{/await}
{/snippet}

<svelte:head>
	{#if gateClosed}
		<meta name="robots" content="noindex" />
	{/if}
</svelte:head>

<SeoHead
	path={data.seo.path}
	alternates={data.seo.alternates}
	title={data.note.title}
	ogTitle={data.note.title}
	ogType="article"
	image={data.seo.image}
	imageAlt={data.seo.imageAlt}
	article={gateClosed
		? null
		: {
				publishedAt: data.note.publishedAt,
				timeRequiredSeconds: data.readingSeconds,
				section: data.note.topic?.name ?? null,
				authorName: data.siteOwner?.name,
				licenseUrl: data.license ? licenseUrl(data.license) : null
			}}
/>

{#if !gateClosed && layout.current.showProgressRail}
	{#await import('$lib/components/presence/reader-progress-rail.svelte') then module}
		{@const ReaderProgressRail = module.default}
		<ReaderProgressRail
			readingSeconds={data.readingSeconds}
			container={articleHost}
			contentId={data.note.id}
			presence={data.presence}
		/>
	{/await}
{/if}

<article class="article-shell mx-auto mt-6 px-4 lg:mt-20 lg:px-0">
	<div
		class="article-layout-grid"
		data-locked={gateClosed ? 'true' : 'false'}
		data-toc={data.headings.length >= 2 ? 'true' : 'false'}
	>
		<aside class="article-layout-left" data-slot="article-left">
			{#if !gateClosed && layout.current.showLeftColumn}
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
				<div class="flex items-center gap-2">
					<h1 class="text-3xl font-normal">{data.note.title}</h1>
					{#if !gateClosed && data.note.pinAt}
						<IconPin
							class="size-4 shrink-0 text-primary/70"
							role="img"
							aria-label={m.notes_pinned()}
						/>
					{/if}
				</div>
				{#if !gateClosed}
					<div
						class="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
					>
						<span class="whitespace-nowrap">{data.note.date}</span>
						{#if moodLabel}
							<span class="text-muted-foreground/40">·</span>
							<span>{moodLabel}</span>
						{/if}
						{#if emotionText}
							<span class="text-muted-foreground/40">·</span>
							<span>{emotionText}</span>
						{/if}
						{#if weatherLabel}
							<span class="text-muted-foreground/40">·</span>
							<span>{weatherLabel}</span>
						{/if}
						{#if temperature}
							<span class="text-muted-foreground/40">·</span>
							<span>{temperature}</span>
						{/if}
						{#if data.note.location}
							<span class="text-muted-foreground/40">·</span>
							<span>{data.note.location}</span>
						{/if}
						{#if data.note.topic}
							<span class="text-muted-foreground/40">·</span>
							<a href={localizeHref(`/notes/topics/${data.note.topic.slug}`)} class="text-primary">
								{data.note.topic.name}
							</a>
						{/if}
						<!-- Only a real family offers a switch: a single-language note keeps
				     the header clean, exactly like the posts surface. -->
						{#if data.translations.length > 1}
							<span class="text-muted-foreground/40">·</span>
							<TranslationMenu
								translations={data.translations}
								current={data.note.lang}
								testId="note-translation"
							/>
						{/if}
						{#if data.license && data.licensePlacement === 'meta'}
							<span class="text-muted-foreground/40">·</span>
							<ContentLicense license={data.license} />
						{/if}
						{#key data.note.id}
							<span class="ml-auto">
								<ContentPresence contentId={data.note.id} config={data.presence} />
							</span>
						{/key}
					</div>
				{/if}
			</header>

			{#if gateClosed}
				<section class="mt-10">
					<p class="text-sm text-muted-foreground">{m.notes_locked_hint()}</p>
					<form method="POST" action="?/unlock" class="mt-6 flex max-w-sm flex-col gap-3">
						<label class="text-xs text-muted-foreground" for="note-password">
							{m.notes_unlock_prompt()}
						</label>
						<input
							id="note-password"
							name="password"
							type="password"
							autocomplete="off"
							required
							aria-invalid={gateMessage ? true : undefined}
							aria-describedby={gateMessage ? 'note-unlock-error' : undefined}
							class="rounded-md border border-border bg-card px-3 py-2 text-sm"
						/>
						<button
							type="submit"
							class="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
						>
							{m.notes_unlock_submit()}
						</button>
						{#if gateMessage}
							<p id="note-unlock-error" class="text-xs text-destructive" role="alert">
								{gateMessage}
							</p>
						{/if}
					</form>
				</section>
			{:else}
				{#if data.note.coverImage}
					<figure class="mt-8 overflow-hidden rounded-xl border border-border/40">
						<img
							src={data.note.coverImage}
							alt={data.note.coverAlt ?? ''}
							class="aspect-video w-full object-cover"
							loading="eager"
							fetchpriority="high"
							decoding="async"
						/>
					</figure>
				{/if}
				<InlineToc headings={data.headings} />
				<div class="mt-8" bind:this={articleHost}>
					<MarkdownRenderer html={data.html} prose />
				</div>
				{#if browser && layout.current.showInlineActions}
					{@render articleActions('inline')}
				{/if}
			{/if}
		</div>

		<aside class="article-layout-right" data-slot="article-right">
			{#if !gateClosed && layout.current.showSidebar}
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

	{#if !gateClosed && data.discussion && articleHost}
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
		data-locked={gateClosed ? 'true' : 'false'}
		data-toc={data.headings.length >= 2 ? 'true' : 'false'}
	>
		<div class="article-layout-main">
			{#if !gateClosed && data.discussion}
				<CommentsSection
					targetType="note"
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
						href={localizeHref('/notes')}
						class="text-xs font-medium tracking-[2.5px] text-muted-foreground uppercase transition-colors hover:text-primary"
					>
						← {m.notes_back_to_all()}
					</a>
					<!-- The header meta row is withheld while the gate is closed, so a
					     gated note falls back to the footer even in "meta" placement. -->
					{#if data.license && (data.licensePlacement === 'footer' || gateClosed)}
						<ContentLicense license={data.license} />
					{/if}
				</div>
			</footer>
		</div>
	</div>
</article>

<script lang="ts">
	/**
	 * Embed card mounted over the remark-image-embed placeholder anchors: the static
	 * baseline renders from the URL alone (no fetch, no third-party script) until a
	 * facade click; youtube/bilibili mount a sandboxed iframe then, tweets load a
	 * static card, and every other provider stays a readable link card.
	 * Progressive enrichment: the four GitHub cards (gh-repo / gh-commit / gh-pr /
	 * gh-issue) fetch metadata after mount from our cached, rate-limit-safe proxy
	 * (/api/embed-meta) and upgrade to the rich layout; failure keeps the static form.
	 * The tweet facade loads public post metadata from /api/tweet-meta after the
	 * explicit click and renders a theme-aware TweetCard. This avoids the
	 * fixed-height platform.twitter.com iframe (and its empty white area) and
	 * still injects no third-party script.
	 */
	import {
		canonicalHost,
		EMBED_PROVIDER_DOMAINS,
		type EmbedProviderId
	} from '$lib/components/markdown/embed/registry';
	import { EMBED_MOUNT_CLASS } from '$lib/components/markdown/embed/mount-class';
	import { Input } from '$lib/components/ui/input';
	import { Button } from '$lib/components/ui/button';
	import * as Avatar from '$lib/components/ui/avatar';
	import TweetCard from '$lib/components/markdown/embed/TweetCard.svelte';
	import { languageColor } from '$lib/components/markdown/embed/language-colors';
	import type { TweetMeta } from '$lib/components/markdown/embed/tweet-types';
	import { m } from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';

	let {
		provider,
		url,
		title,
		editable = false,
		onUrlChange
	}: {
		provider: EmbedProviderId | 'generic';
		url: string;
		title: string;
		/** Editor-context affordances: in-place edit; host handles click-select. */
		editable?: boolean;
		onUrlChange?: (url: string, title: string) => void;
	} = $props();

	// ── Editor-side in-place edit state ──
	let editing = $state(false);
	let draftUrl = $state('');
	let draftTitle = $state('');
	function startEdit() {
		draftUrl = url;
		// prefill with the VISIBLE title so editing matches what is on screen
		draftTitle = displayTitle;
		editing = true;
	}
	function applyEdit() {
		const nextUrl = draftUrl.trim();
		const nextTitle = draftTitle.trim();
		// title untouched == still the displayed value: keep the node's alt
		const resolvedTitle = nextTitle === displayTitle ? title : nextTitle;
		if (nextUrl && (nextUrl !== url || resolvedTitle !== title)) {
			onUrlChange?.(nextUrl, resolvedTitle);
		}
		editing = false;
	}

	/** The only providers that may hit /api/embed-meta; everything else stays static. */
	const ENRICHED_PROVIDERS: ReadonlySet<string> = new Set([
		'gh-repo',
		'gh-commit',
		'gh-pr',
		'gh-issue'
	]);

	/** Whitelisted projection of /api/embed-meta (mirrors the server payload). */
	interface EmbedMeta {
		kind: 'repo' | 'commit' | 'pr' | 'issue';
		title?: string;
		description?: string;
		stars?: number;
		language?: string;
		additions?: number;
		deletions?: number;
		sha?: string;
		state?: string;
		avatarUrl?: string | null;
		repoName?: string;
	}

	let meta = $state<EmbedMeta | null>(null);
	let faviconFailed = $state(false);
	$effect(() => {
		meta = null;
		faviconFailed = false;
		if (!ENRICHED_PROVIDERS.has(provider)) return;
		const controller = new AbortController();
		fetch(`/api/embed-meta?url=${encodeURIComponent(url)}`, {
			signal: controller.signal,
			headers: { accept: 'application/json' }
		})
			.then((response) => (response.status === 200 ? response.json() : null))
			.then((json) => {
				if (json && typeof json === 'object') meta = json as EmbedMeta;
			})
			.catch(() => {
				/* network failure keeps the static card */
			});
		return () => controller.abort();
	});

	/** Accent: repo language when known, theme primary otherwise. */
	const langColor = $derived(languageColor(meta?.language));
	const cardStyle = $derived(
		meta?.kind === 'repo' && langColor
			? `--lang-color: ${langColor}; --embed-accent: ${langColor};`
			: undefined
	);

	// ── Spotlight: card-level mousemove, rAF-throttled CSS-variable update ──
	let cardEl: HTMLDivElement | undefined = $state();
	let rafId: number | null = null;
	$effect(() => {
		const el = cardEl;
		if (!el) return;
		const reduced =
			typeof window.matchMedia === 'function'
				? window.matchMedia('(prefers-reduced-motion: reduce)')
				: null;
		const onMove = (event: MouseEvent) => {
			if (reduced?.matches) return;
			const x = event.clientX;
			const y = event.clientY;
			if (rafId !== null) return;
			rafId = requestAnimationFrame(() => {
				rafId = null;
				const rect = el.getBoundingClientRect();
				el.style.setProperty('--mx', `${(((x - rect.left) / rect.width) * 100).toFixed(2)}%`);
				el.style.setProperty('--my', `${(((y - rect.top) / rect.height) * 100).toFixed(2)}%`);
			});
		};
		el.addEventListener('mousemove', onMove, { passive: true });
		return () => {
			el.removeEventListener('mousemove', onMove);
			if (rafId !== null) cancelAnimationFrame(rafId);
			rafId = null;
		};
	});

	/**
	 * Provider labels carry the brand name only (the type suffix lives nowhere
	 * visible); functional text - the generic and own-site labels, the load
	 * button - goes through paraglide.
	 */
	const PROVIDER_BRANDS = {
		'gh-repo': 'GitHub',
		'gh-commit': 'GitHub',
		'gh-pr': 'GitHub',
		'gh-issue': 'GitHub',
		'gh-discussion': 'GitHub',
		'gh-file': 'GitHub',
		'gh-gist': 'GitHub',
		tweet: 'X',
		youtube: 'YouTube',
		bilibili: m.editor_embed_bilibili(),
		codesandbox: 'CodeSandbox',
		arxiv: 'arXiv',
		tmdb: 'TMDB',
		bangumi: 'Bangumi',
		'qq-music': m.editor_embed_qq_music(),
		'netease-music': m.editor_embed_netease(),
		leetcode: 'LeetCode'
	} satisfies Record<Exclude<EmbedProviderId, 'lair'>, string>;
	const label = $derived(
		provider === 'generic'
			? m.md_embed_link()
			: provider === 'lair'
				? m.md_embed_own_site()
				: PROVIDER_BRANDS[provider]
	);
	const providerInitial = $derived(label.trim().charAt(0).toUpperCase() || '?');

	function facadeSrc(): string | null {
		if (provider === 'youtube') {
			const id = url.match(/(?:v=|youtu\.be\/)([A-Za-z0-9_-]{6,})/)?.[1];
			return id ? `https://www.youtube.com/embed/${id}` : null;
		}
		if (provider === 'bilibili') {
			const bv = url.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1];
			return bv ? `https://player.bilibili.com/player.html?bvid=${bv}` : null;
		}
		return null;
	}
	const src = $derived(facadeSrc());
	// The tweet facade is not an iframe: it loads a static, theme-aware card
	// from our metadata proxy. Other facade providers keep their sandboxed frame.
	const canLoad = $derived(provider === 'tweet' || !!src);
	// Cards with their own controls (facade/editor) keep the title link; only
	// control-free cards get the reference-style full-card hit area.
	const actionable = $derived(!editable && !canLoad);
	let loaded = $state(false);
	let iframeEl: HTMLIFrameElement | undefined = $state();
	let tweetMeta = $state<TweetMeta | null>(null);
	let tweetState = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
	let tweetShellEl: HTMLDivElement | undefined = $state();

	$effect(() => {
		if (!loaded || provider !== 'tweet') {
			tweetMeta = null;
			tweetState = 'idle';
			return;
		}
		const controller = new AbortController();
		tweetMeta = null;
		tweetState = 'loading';
		fetch(`/api/tweet-meta?url=${encodeURIComponent(url)}`, {
			signal: controller.signal,
			headers: { accept: 'application/json' }
		})
			.then((response) => (response.status === 200 ? response.json() : null))
			.then((json) => {
				if (controller.signal.aborted) return;
				if (json && typeof json === 'object') {
					tweetMeta = json as TweetMeta;
					tweetState = 'ready';
				} else {
					tweetState = 'error';
				}
			})
			.catch(() => {
				if (!controller.signal.aborted) tweetState = 'error';
			});
		return () => controller.abort();
	});

	$effect(() => {
		if ((tweetState === 'ready' || tweetState === 'error') && tweetShellEl) {
			tweetShellEl.focus();
		}
	});

	/** Move focus into the freshly loaded frame (aria-continuity). */
	$effect(() => {
		if (loaded && iframeEl) iframeEl.focus();
	});

	// Favicons only ever come from registry domains (spec 6): the proxy's
	// allowlist is derived from the same registry, and generic cards never
	// request one. Native lazy loading defers the request until the image is
	// near the viewport.
	const faviconSrc = $derived.by(() => {
		try {
			const parsed = new URL(url);
			if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
			return EMBED_PROVIDER_DOMAINS.has(canonicalHost(parsed.hostname))
				? `/api/favicon?url=${encodeURIComponent(parsed.origin)}`
				: null;
		} catch {
			return null;
		}
	});

	// display: the enriched title is the card headline (the design intent
	// locked by embed-card-rich.spec); what is SAVED stays the markdown alt —
	// the edit row edits the visible title and only writes it back on change
	const displayTitle = $derived(meta?.title || title);
	const linkHost = $derived.by(() => {
		try {
			return new URL(url).hostname.replace(/^www\./, '');
		} catch {
			return url;
		}
	});

	// Avatar fallback initial (shadcn Avatar always pairs Image with Fallback)
	const avatarInitial = $derived(
		(meta?.repoName ?? meta?.title ?? '?').trim().charAt(0).toUpperCase() || '?'
	);
</script>

{#if loaded && provider === 'tweet'}
	<div
		bind:this={tweetShellEl}
		class="embed-tweet-shell not-prose"
		tabindex="-1"
		aria-live="polite"
	>
		{#if tweetState === 'ready' && tweetMeta}
			<TweetCard tweet={tweetMeta} {url} />
		{:else if tweetState === 'error'}
			<div class="embed-tweet-status" role="alert">
				<span class="embed-tweet-status-mark" aria-hidden="true">X</span>
				<span>{m.md_embed_tweet_error()}</span>
				<a class="embed-tweet-status-link" href={url} target="_blank" rel="noopener noreferrer">
					{m.md_embed_tweet_view()} ↗
				</a>
			</div>
		{:else}
			<div class="embed-tweet-status" role="status">
				<span class="embed-tweet-status-mark" aria-hidden="true">X</span>
				<span>{m.md_embed_tweet_loading()}</span>
			</div>
		{/if}
	</div>
{:else if loaded && src}
	<iframe
		bind:this={iframeEl}
		tabindex="-1"
		class="embed-iframe"
		{src}
		{title}
		loading="lazy"
		referrerpolicy="no-referrer"
		sandbox="allow-scripts allow-same-origin allow-presentation"
		allow="accelerometer; encrypted-media; gyroscope; picture-in-picture"
	></iframe>
{:else}
	<div
		bind:this={cardEl}
		class={cn(EMBED_MOUNT_CLASS, 'not-prose')}
		class:embed-enriched={!!meta}
		class:embed-actionable={actionable}
		style={cardStyle}
	>
		<div class="embed-tint" aria-hidden="true"></div>
		<div class="embed-spotlight" aria-hidden="true"></div>
		{#if actionable}
			<a
				class="embed-link embed-card-hit"
				href={url}
				target="_blank"
				rel="noopener noreferrer"
				aria-label={displayTitle}
				title={url}
			></a>
		{/if}
		<div class="embed-card-content">
			<div class="embed-card-head">
				<span class="embed-badge">{label}</span>
			</div>
			{#if actionable}
				<span class="embed-title" aria-hidden="true">{displayTitle}</span>
			{:else}
				<a
					class="embed-title embed-link"
					href={url}
					target="_blank"
					rel="noopener noreferrer"
					aria-label={displayTitle}
					title={url}
				>
					{displayTitle}
				</a>
			{/if}
			{#if meta?.description}
				<p class="embed-desc">{meta.description}</p>
			{/if}
			<div class="embed-meta">
				<div class="embed-meta-items">
					{#if meta?.kind === 'repo' && meta.language}
						<span class="embed-chip">
							<span class="embed-lang-dot" aria-hidden="true" style="background: {langColor}"
							></span>
							{meta.language}
						</span>
					{/if}
					{#if meta?.kind === 'repo' && typeof meta.stars === 'number'}
						<span class="embed-stars">
							<span aria-hidden="true">★</span>
							{meta.stars.toLocaleString()}
						</span>
					{/if}
					{#if (meta?.kind === 'commit' || meta?.kind === 'pr') && typeof meta.additions === 'number'}
						<span class="embed-chip">+{meta.additions}</span>
					{/if}
					{#if (meta?.kind === 'commit' || meta?.kind === 'pr') && typeof meta.deletions === 'number'}
						<span class="embed-chip">-{meta.deletions}</span>
					{/if}
					{#if meta?.sha}
						<span class="embed-chip">{meta.sha}</span>
					{/if}
					{#if meta?.repoName}
						<span class="embed-chip">{meta.repoName}</span>
					{/if}
					{#if meta?.kind === 'issue' && meta.state}
						<span class="embed-chip">{meta.state}</span>
					{/if}
					<span class="embed-host">
						<span class="embed-host-name">{linkHost}</span>
						<span class="embed-host-arrow" aria-hidden="true">↗</span>
					</span>
				</div>
				<div class="embed-actions">
					{#if editable && !editing}
						<Button variant="ghost" size="xs" class="embed-edit" onclick={startEdit}
							>{m.md_embed_edit()}</Button
						>
					{/if}
					{#if canLoad}
						<Button variant="secondary" size="xs" class="embed-load" onclick={() => (loaded = true)}
							>{m.md_embed_load()}</Button
						>
					{/if}
				</div>
			</div>
			{#if editing}
				<div class="embed-edit-row">
					<Input
						class="embed-edit-input"
						bind:value={draftUrl}
						aria-label={m.md_link_url()}
						onkeydown={(e) => {
							if (e.key === 'Enter') applyEdit();
							else if (e.key === 'Escape') editing = false;
						}}
					/>
					<Input
						class="embed-edit-input embed-edit-title"
						bind:value={draftTitle}
						aria-label={m.md_embed_edit_title()}
						onkeydown={(e) => {
							if (e.key === 'Enter') applyEdit();
							else if (e.key === 'Escape') editing = false;
						}}
					/>
					<Button variant="ghost" size="xs" class="embed-edit" onclick={applyEdit}
						>{m.md_link_apply()}</Button
					>
					<Button variant="ghost" size="xs" class="embed-edit" onclick={() => (editing = false)}
						>{m.md_link_cancel()}</Button
					>
				</div>
			{/if}
		</div>
		<div class="embed-media" class:embed-avatar={!!meta} aria-hidden="true">
			{#if meta}
				<Avatar.Root>
					{#if meta.avatarUrl}
						<Avatar.Image src={meta.avatarUrl} alt="" referrerpolicy="no-referrer" />
					{/if}
					<Avatar.Fallback>{avatarInitial}</Avatar.Fallback>
				</Avatar.Root>
			{:else if faviconSrc && !faviconFailed}
				<img
					class="embed-favicon embed-media-icon"
					src={faviconSrc}
					alt=""
					width="16"
					height="16"
					loading="lazy"
					referrerpolicy="no-referrer"
					onerror={(event) => {
						faviconFailed = true;
						(event.currentTarget as HTMLImageElement).remove();
					}}
				/>
			{:else if provider !== 'generic' && provider !== 'lair'}
				<span class="embed-media-initial">{providerInitial}</span>
			{:else}
				<svg
					class="embed-favicon embed-favicon-default embed-media-icon"
					viewBox="0 0 16 16"
					aria-hidden="true"
				>
					<path
						fill="none"
						stroke="currentColor"
						stroke-width="1.4"
						stroke-linecap="round"
						d="M6.5 9.5 9.5 6.5M6 3.5 7.8 1.7a3 3 0 0 1 4.2 4.2L10.2 7.7M10 12.5l-1.8 1.8a3 3 0 0 1-4.2-4.2l1.8-1.8"
					/>
				</svg>
			{/if}
		</div>
	</div>
{/if}

<style>
	.embed-card-mount {
		--embed-border: color-mix(in oklab, var(--border-strong) 85%, var(--prose-muted) 15%);
		--embed-accent: var(--primary-text);

		position: relative;
		display: flex;
		align-items: center;
		gap: 1.25rem;
		inline-size: 100%;
		max-inline-size: 36rem;
		min-block-size: 6.5rem;
		margin-block: 1rem;
		padding: 1rem 1.5rem;
		overflow: hidden;
		border: 1px solid var(--embed-border);
		border-radius: var(--radius-xl);
		background: var(--card);
		color: var(--prose-fg);
		font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
		font-size: 0.875rem;
		font-style: normal;
		line-height: 1.5;
		letter-spacing: normal;
		transition: border-color 0.2s ease;
	}
	.embed-card-mount:hover {
		border-color: var(--ring);
	}
	.embed-card-mount.embed-actionable {
		cursor: pointer;
	}
	.embed-card-mount:has(.embed-card-hit:focus-visible),
	.embed-card-mount:has(.embed-title.embed-link:focus-visible) {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.embed-card-content {
		position: relative;
		z-index: 1;
		display: flex;
		flex: 1 1 auto;
		flex-direction: column;
		gap: 0.3rem;
		min-inline-size: 0;
	}
	.embed-card-head {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		min-inline-size: 0;
		color: var(--prose-muted);
		font-size: 0.75rem;
		font-weight: 500;
		line-height: 1.2;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}
	.embed-favicon {
		display: block;
		flex: none;
		inline-size: 16px;
		block-size: 16px;
		margin: 0;
		border-radius: 4px;
	}
	.embed-favicon-default {
		color: var(--prose-muted);
	}
	.embed-badge {
		display: inline-block;
		min-inline-size: 0;
		overflow: hidden;
		color: inherit;
		font: inherit;
		letter-spacing: inherit;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.embed-stars {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 0.2rem;
		color: inherit;
		font: inherit;
		letter-spacing: 0;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.embed-title {
		display: -webkit-box;
		overflow: hidden;
		color: var(--prose-fg);
		font-size: 1rem;
		font-weight: 600;
		line-height: 1.4;
		letter-spacing: -0.01em;
		overflow-wrap: anywhere;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.embed-title.embed-link {
		text-decoration: none;
	}
	.embed-title.embed-link:hover,
	.embed-card-mount.embed-actionable:hover .embed-title {
		text-decoration: underline;
		text-underline-offset: 0.18em;
	}
	.embed-desc {
		display: -webkit-box;
		margin: 0;
		overflow: hidden;
		color: var(--prose-muted);
		font-size: 0.875rem;
		line-height: 1.55;
		overflow-wrap: anywhere;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.embed-meta {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 0.35rem 0.75rem;
		min-inline-size: 0;
		color: var(--prose-muted);
		font-size: 0.8125rem;
		line-height: 1.4;
	}
	.embed-meta-items {
		display: flex;
		flex: 1 1 auto;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem 0.65rem;
		min-inline-size: 0;
	}
	.embed-meta-items > * + *::before {
		content: '·';
		margin-inline-end: 0.4rem;
		color: color-mix(in oklab, var(--prose-muted) 55%, transparent);
	}
	.embed-host {
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		max-inline-size: 14rem;
		min-inline-size: 0;
		overflow: hidden;
		color: inherit;
		white-space: nowrap;
	}
	.embed-host-name {
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.embed-host-arrow {
		flex: none;
	}
	.embed-card-mount:not(.embed-actionable) .embed-host-arrow {
		display: none;
	}
	.embed-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		min-inline-size: 0;
		max-inline-size: 100%;
		overflow: hidden;
		color: inherit;
		font: inherit;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.embed-lang-dot {
		flex: none;
		inline-size: 0.5rem;
		block-size: 0.5rem;
		border-radius: 50%;
	}
	.embed-link {
		color: inherit;
		text-decoration: none;
	}
	.embed-card-hit {
		position: absolute;
		inset: 0;
		z-index: 3;
		border-radius: inherit;
		cursor: pointer;
	}
	.embed-card-hit:focus {
		outline: none;
	}
	.embed-actions {
		display: flex;
		flex: none;
		align-items: center;
		gap: 0.35rem;
		margin-inline-start: auto;
	}
	.embed-actions:empty {
		display: none;
	}
	.embed-load,
	.embed-edit {
		flex: none;
		cursor: pointer;
	}
	/* ── Editor-side in-place edit row ── */
	.embed-edit-row {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
		padding-top: 0.35rem;
		border-top: 1px dashed var(--border);
	}
	.embed-edit-input {
		flex: 1 1 12rem;
		min-width: 0;
		height: 1.75rem;
		border-radius: var(--radius-sm, 6px);
		border: 1px solid var(--border);
		background: var(--background);
		padding: 0 0.5rem;
		font-size: 0.8125rem;
		color: var(--foreground);
	}
	.embed-edit-input:focus {
		outline: 2px solid var(--ring);
		outline-offset: -1px;
	}
	.embed-edit-title {
		flex: 1 1 8rem;
	}
	/* ── Card decorations ──
	   Layers are absolutely positioned and pointer-transparent so they never
	   intercept clicks; the card keeps its static layout as the base state. */
	.embed-tint {
		position: absolute;
		inset: 0;
		background: linear-gradient(
			105deg,
			color-mix(in oklab, var(--embed-accent) 5%, transparent) 0%,
			transparent 62%
		);
		pointer-events: none;
	}
	.embed-spotlight {
		position: absolute;
		inset: 0;
		background: radial-gradient(
			26rem circle at var(--mx, 50%) var(--my, 50%),
			color-mix(in oklab, var(--embed-accent) 12%, transparent) 0%,
			transparent 62%
		);
		opacity: 0;
		transition: opacity 0.25s ease;
		pointer-events: none;
	}
	@media (hover: hover) and (pointer: fine) {
		.embed-card-mount:hover .embed-spotlight {
			opacity: 0.85;
		}
	}
	.embed-media {
		position: relative;
		z-index: 1;
		display: flex;
		flex: none;
		align-items: center;
		justify-content: center;
		inline-size: 3.5rem;
		block-size: 3.5rem;
		overflow: hidden;
		border-radius: var(--radius-lg);
		background: color-mix(in oklab, var(--embed-accent) 9%, var(--muted));
		box-shadow: 0 0 0 1px var(--embed-border);
	}
	.embed-media .embed-favicon,
	.embed-media-icon {
		inline-size: 1.375rem;
		block-size: 1.375rem;
		margin: 0;
		border-radius: 4px;
	}
	.embed-media-initial {
		display: block;
		color: var(--prose-fg);
		font-size: 1rem;
		font-weight: 600;
		line-height: 1;
		letter-spacing: 0;
		text-transform: uppercase;
	}
	.embed-media :global([data-slot='avatar']) {
		inline-size: 100%;
		block-size: 100%;
		border-radius: inherit;
	}
	.embed-media :global([data-slot='avatar'])::after {
		display: none;
	}
	.embed-media :global([data-slot='avatar-image']),
	.embed-media :global([data-slot='avatar-fallback']) {
		margin: 0;
		border-radius: inherit;
	}
	.embed-media :global([data-slot='avatar-image']) {
		object-fit: cover;
	}
	.embed-media :global([data-slot='avatar-fallback']) {
		color: var(--prose-muted);
		font-size: 0.875rem;
		font-weight: 600;
	}
	.embed-tweet-shell {
		--embed-border: color-mix(in oklab, var(--border-strong) 85%, var(--prose-muted) 15%);

		inline-size: 100%;
		max-inline-size: 36rem;
		margin-block: 1rem;
	}
	.embed-tweet-shell:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.embed-tweet-status {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
		min-block-size: 5rem;
		padding: 1rem 1.25rem;
		border: 1px solid var(--embed-border);
		border-radius: var(--radius-xl);
		background: var(--card);
		color: var(--prose-muted);
		font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
		font-size: 0.875rem;
		line-height: 1.5;
	}
	.embed-tweet-status-mark {
		display: grid;
		flex: none;
		place-items: center;
		inline-size: 1.75rem;
		block-size: 1.75rem;
		border-radius: 999px;
		background: var(--muted);
		color: var(--prose-fg);
		font-size: 0.75rem;
		font-weight: 700;
	}
	.embed-tweet-status-link {
		margin-inline-start: auto;
		color: var(--prose-link);
		text-decoration: none;
	}
	.embed-tweet-status-link:hover {
		text-decoration: underline;
		text-underline-offset: 0.18em;
	}
	.embed-iframe {
		display: block;
		width: 100%;
		aspect-ratio: 16 / 9;
		border: 0;
		border-radius: var(--radius-md);
		margin-block: 1rem;
	}
	@media (max-width: 30rem) {
		.embed-card-mount {
			gap: 0.75rem;
			padding: 0.875rem 1rem;
		}
		.embed-card-head {
			font-size: 0.6875rem;
			letter-spacing: 0.06em;
		}
		.embed-stars {
			font-size: 0.6875rem;
		}
		.embed-media {
			align-self: flex-start;
			inline-size: 2.75rem;
			block-size: 2.75rem;
		}
		.embed-title {
			font-size: 0.9375rem;
		}
		.embed-meta {
			font-size: 0.75rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.embed-iframe,
		.embed-card-mount,
		.embed-link,
		.embed-spotlight {
			transition: none;
		}
		.embed-spotlight {
			display: none;
		}
	}
</style>

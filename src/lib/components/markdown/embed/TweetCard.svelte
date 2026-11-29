<script lang="ts">
	import IconBrandX from '@tabler/icons-svelte-runes/icons/brand-x';
	import IconExternalLink from '@tabler/icons-svelte-runes/icons/external-link';
	import IconHeart from '@tabler/icons-svelte-runes/icons/heart';
	import IconMessageCircle from '@tabler/icons-svelte-runes/icons/message-circle';
	import { m } from '$lib/paraglide/messages';
	import { formatDateTime, formatNumber } from '$lib/utils/i18n';
	import { TWEET_CARD_MOUNT_CLASS } from './tweet-card-mount';
	import type { TweetMeta } from './tweet-types';

	let { tweet, url }: { tweet: TweetMeta; url: string } = $props();

	const avatarInitial = $derived(tweet.user.name.trim().charAt(0).toUpperCase() || '?');
	const authorUrl = $derived(`https://x.com/${tweet.user.screenName}`);
	const mediaCount = $derived(Math.min(tweet.media.length, 4));

	function compactCount(count: number): string {
		return formatNumber(count, { notation: 'compact', maximumFractionDigits: 1 });
	}

	const formattedDate = $derived.by(() => {
		if (!tweet.createdAt) return null;
		const date = new Date(tweet.createdAt);
		if (Number.isNaN(date.getTime())) return null;
		return formatDateTime(date, {
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		});
	});

	const likes = $derived(
		tweet.favoriteCount === undefined
			? null
			: {
					display: compactCount(tweet.favoriteCount),
					label: `${formatNumber(tweet.favoriteCount)} ${m.md_embed_tweet_likes()}`
				}
	);
	const replies = $derived(
		tweet.replyCount === undefined
			? null
			: {
					display: compactCount(tweet.replyCount),
					label: `${formatNumber(tweet.replyCount)} ${m.md_embed_tweet_replies()}`
				}
	);
</script>

<article
	class="{TWEET_CARD_MOUNT_CLASS} tweet-card not-prose"
	aria-label={m.md_embed_tweet_by({ name: tweet.user.name })}
>
	<header class="tweet-card-head">
		<a class="tweet-author" href={authorUrl} target="_blank" rel="noopener noreferrer">
			<span class="tweet-avatar" aria-hidden="true">
				{#if tweet.user.avatarUrl}
					<img
						src={tweet.user.avatarUrl}
						alt=""
						loading="lazy"
						decoding="async"
						referrerpolicy="no-referrer"
					/>
				{:else}
					<span class="tweet-avatar-fallback">{avatarInitial}</span>
				{/if}
			</span>
			<span class="tweet-author-text">
				<span class="tweet-name">{tweet.user.name}</span>
				<span class="tweet-handle">@{tweet.user.screenName}</span>
			</span>
		</a>
		<a class="tweet-brand" href={url} target="_blank" rel="noopener noreferrer" aria-label="X">
			<IconBrandX size={18} stroke={1.6} aria-hidden="true" />
		</a>
	</header>

	{#if tweet.text}
		<p class="tweet-text" lang={tweet.lang}>{tweet.text}</p>
	{/if}

	{#if tweet.media.length > 0}
		<div class="tweet-media" data-count={mediaCount}>
			{#each tweet.media as item (item.url)}
				{#if item.kind === 'photo'}
					<img
						class="tweet-media-item"
						src={item.url}
						alt={item.alt ?? ''}
						loading="lazy"
						decoding="async"
						referrerpolicy="no-referrer"
					/>
				{:else}
					<video
						class="tweet-media-item tweet-video"
						controls
						playsinline
						preload="metadata"
						loop={item.gif}
						poster={item.poster}
						aria-label={item.alt || m.md_embed_tweet_media()}
					>
						<source src={item.url} type="video/mp4" />
					</video>
				{/if}
			{/each}
		</div>
	{/if}

	<footer class="tweet-card-foot">
		<div class="tweet-stats">
			{#if likes}
				<span class="tweet-stat" aria-label={likes.label} title={likes.label}>
					<IconHeart size={15} aria-hidden="true" />
					<span>{likes.display}</span>
				</span>
			{/if}
			{#if replies}
				<span class="tweet-stat" aria-label={replies.label} title={replies.label}>
					<IconMessageCircle size={15} aria-hidden="true" />
					<span>{replies.display}</span>
				</span>
			{/if}
		</div>
		{#if formattedDate}
			<time class="tweet-time" datetime={tweet.createdAt}>{formattedDate}</time>
		{/if}
		<a class="tweet-view" href={url} target="_blank" rel="noopener noreferrer">
			{m.md_embed_tweet_view()}
			<IconExternalLink size={13} aria-hidden="true" />
		</a>
	</footer>
</article>

<style>
	.tweet-card {
		--tweet-border: color-mix(in oklab, var(--border-strong) 85%, var(--prose-muted) 15%);
		--tweet-divider: color-mix(in oklab, var(--border-strong) 65%, transparent);

		display: flex;
		flex-direction: column;
		gap: 0.7rem;
		inline-size: 100%;
		max-inline-size: 36rem;
		margin: 0;
		padding: 1rem 1.25rem;
		overflow: hidden;
		border: 1px solid var(--tweet-border);
		border-radius: var(--radius-xl);
		background: var(--card);
		color: var(--prose-fg);
		font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
		font-size: 0.9375rem;
		font-style: normal;
		line-height: 1.5;
		letter-spacing: normal;
	}
	.tweet-card-head {
		display: flex;
		align-items: flex-start;
		gap: 0.75rem;
		min-inline-size: 0;
	}
	.tweet-author {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		min-inline-size: 0;
		color: inherit;
		text-decoration: none;
	}
	.tweet-author:hover .tweet-name {
		text-decoration: underline;
		text-underline-offset: 0.18em;
	}
	.tweet-avatar {
		display: grid;
		flex: none;
		place-items: center;
		inline-size: 2.5rem;
		block-size: 2.5rem;
		overflow: hidden;
		border-radius: 999px;
		background: var(--muted);
	}
	.tweet-avatar img {
		display: block;
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
	}
	.tweet-avatar-fallback {
		color: var(--prose-muted);
		font-size: 0.875rem;
		font-weight: 600;
	}
	.tweet-author-text {
		display: flex;
		flex-direction: column;
		gap: 0.05rem;
		min-inline-size: 0;
	}
	.tweet-name,
	.tweet-handle {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.tweet-name {
		color: var(--prose-fg);
		font-size: 0.9375rem;
		font-weight: 600;
		line-height: 1.3;
	}
	.tweet-handle {
		color: var(--prose-muted);
		font-size: 0.8125rem;
		line-height: 1.3;
	}
	.tweet-brand {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		inline-size: 1.75rem;
		block-size: 1.75rem;
		margin-inline-start: auto;
		border-radius: 999px;
		color: var(--prose-muted);
		text-decoration: none;
	}
	.tweet-brand:hover {
		background: var(--muted);
		color: var(--prose-fg);
	}
	.tweet-text {
		margin: 0;
		color: var(--prose-fg);
		font-size: 0.9375rem;
		line-height: 1.6;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
	}
	.tweet-media {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 2px;
		overflow: hidden;
		border: 1px solid var(--tweet-border);
		border-radius: var(--radius-lg);
		background: var(--muted);
	}
	.tweet-media[data-count='1'] {
		grid-template-columns: 1fr;
	}
	.tweet-media[data-count='3'] .tweet-media-item:first-child {
		grid-column: span 2;
	}
	.tweet-media-item {
		display: block;
		inline-size: 100%;
		max-block-size: 24rem;
		margin: 0;
		border: 0;
		object-fit: cover;
	}
	.tweet-media:not([data-count='1']) .tweet-media-item:not(.tweet-video) {
		aspect-ratio: 1;
	}
	.tweet-media .tweet-video {
		aspect-ratio: 16 / 9;
		block-size: auto;
		background: #000;
	}
	.tweet-card-foot {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.45rem 0.9rem;
		padding-top: 0.65rem;
		border-top: 1px solid var(--tweet-divider);
		color: var(--prose-muted);
		font-size: 0.75rem;
		line-height: 1.4;
	}
	.tweet-stats {
		display: flex;
		align-items: center;
		gap: 0.9rem;
	}
	.tweet-stat {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		color: inherit;
		font-variant-numeric: tabular-nums;
	}
	.tweet-time {
		margin-inline-start: auto;
		color: inherit;
		white-space: nowrap;
	}
	.tweet-view {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		color: inherit;
		text-decoration: none;
	}
	.tweet-view:hover {
		color: var(--prose-fg);
		text-decoration: underline;
		text-underline-offset: 0.18em;
	}
	.tweet-author:focus-visible,
	.tweet-brand:focus-visible,
	.tweet-view:focus-visible,
	.tweet-video:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	@media (max-width: 30rem) {
		.tweet-card {
			padding: 0.875rem 1rem;
		}
		.tweet-avatar {
			inline-size: 2.25rem;
			block-size: 2.25rem;
		}
		.tweet-text {
			font-size: 0.875rem;
		}
		.tweet-time {
			margin-inline-start: 0;
		}
	}
</style>

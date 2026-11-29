<script lang="ts">
	/**
	 * Static generic link card (a bare URL alone on its line): pure markup, zero requests of its
	 * own. The server-projected metadata is rendered as-is; images are only
	 * emitted for absolute http(s) URLs, and the card is one external link.
	 */
	import { cn } from '$lib/utils';

	let {
		url,
		title,
		description,
		siteName,
		imageUrl,
		faviconUrl,
		class: className
	}: {
		url: string;
		title: string;
		description?: string;
		siteName?: string;
		imageUrl?: string;
		faviconUrl?: string;
		class?: string;
	} = $props();

	function httpUrl(value: string | undefined): string | null {
		if (!value) return null;
		try {
			const parsed = new URL(value);
			return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? value : null;
		} catch {
			return null;
		}
	}

	const safeImageUrl = $derived(httpUrl(imageUrl));
	const safeFaviconUrl = $derived(httpUrl(faviconUrl));

	// siteName is optional: fall back to the URL's hostname (raw URL when it
	// does not parse — never a fabricated host).
	const displaySiteName = $derived.by(() => {
		const named = siteName?.trim();
		if (named) return named;
		try {
			return new URL(url).hostname;
		} catch {
			return url;
		}
	});
</script>

<a class={cn('link-card', className)} href={url} target="_blank" rel="noopener noreferrer">
	{#if safeImageUrl}
		<span class="link-card-media">
			<img src={safeImageUrl} alt="" loading="lazy" referrerpolicy="no-referrer" />
		</span>
	{/if}
	<span class="link-card-body">
		<span class="link-card-site">
			{#if safeFaviconUrl}
				<img
					class="link-card-favicon"
					src={safeFaviconUrl}
					alt=""
					width="16"
					height="16"
					loading="lazy"
					referrerpolicy="no-referrer"
				/>
			{/if}
			<span class="link-card-site-name">{displaySiteName}</span>
		</span>
		<span class="link-card-title">{title}</span>
		{#if description}
			<span class="link-card-description">{description}</span>
		{/if}
		<span class="link-card-url">{url}</span>
	</span>
</a>

<style>
	.link-card {
		display: flex;
		gap: 0.875rem;
		align-items: stretch;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		padding: 0.75rem 1rem;
		margin-block: 1rem;
		background: var(--card);
		color: var(--foreground);
		text-decoration: none;
		overflow: hidden;
		transition: border-color 0.2s ease;
	}
	.link-card:hover {
		border-color: var(--ring);
	}
	.link-card-media {
		flex: 0 0 7.5rem;
		align-self: stretch;
		min-height: 4.5rem;
		border-radius: var(--radius-sm, 6px);
		overflow: hidden;
		background: var(--muted);
	}
	.link-card-media img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.link-card-body {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		flex: 1 1 auto;
		min-width: 0;
		justify-content: center;
	}
	.link-card-site {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		min-width: 0;
		font-size: 0.75rem;
		color: var(--muted-foreground);
	}
	.link-card-favicon {
		flex: none;
		width: 16px;
		height: 16px;
		border-radius: 4px;
	}
	.link-card-site-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.link-card-title {
		font-weight: 600;
		line-height: 1.4;
		overflow-wrap: anywhere;
		word-break: break-word;
	}
	.link-card-description {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		overflow-wrap: anywhere;
		font-size: 0.8125rem;
		line-height: 1.5;
		color: var(--muted-foreground);
	}
	.link-card-url {
		font-family: var(--font-mono, monospace);
		font-size: 0.75rem;
		color: var(--muted-foreground);
		overflow-wrap: anywhere;
	}
	@media (max-width: 480px) {
		.link-card {
			flex-direction: column;
		}
		.link-card-media {
			flex: none;
			width: 100%;
			aspect-ratio: 2 / 1;
		}
	}
</style>

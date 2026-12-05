<script lang="ts">
	import { page } from '$app/state';
	import { isLocaleFreePath } from '$lib/config/locale-surfaces';
	import { getLocale, localizeHref, locales } from '$lib/paraglide/runtime';
	import { toIsoDuration } from '$lib/utils/reading-time';

	/**
	 * The one place a route writes its document head: title, meta description,
	 * robots, canonical, hreflang alternates and the Open Graph card. Every page
	 * must render it (see scripts/check-titles.ts), so a page never needs a raw
	 * `<svelte:head>` of its own.
	 *
	 * hreflang set: detail pages pass their translation group's per-language
	 * paths (slugs may differ), aggregate pages default to the same path in
	 * every locale. x-default stays deferred until a second language has
	 * published content. Canonical is always self-referencing.
	 */
	interface Alternate {
		/** Locale tag (en | zh-cn | ja). */
		lang: string;
		/** Neutral path of that locale's version. */
		path: string;
	}

	/**
	 * Article structured data for indexable detail pages. `timeRequired` is
	 * the same reading-time estimate the reader progress rail displays, so
	 * search and the UI cannot drift apart.
	 */
	interface ArticleMeta {
		/** ISO 8601 first-publication date. */
		publishedAt?: string | null;
		/** ISO 8601 last-edit date; falls back to `publishedAt`. */
		updatedAt?: string | null;
		/** Full-article reading time in seconds (schema.org timeRequired). */
		timeRequiredSeconds?: number | null;
		/** Category or section shown in the article header. */
		section?: string | null;
		/** Public author name (the site owner). */
		authorName?: string | null;
		/** Canonical license URL (schema.org `license`). */
		licenseUrl?: string | null;
	}

	interface Props {
		/** Document title; every route must set one (see scripts/check-titles.ts). */
		title: string;
		/** Meta description for search results; also the og:description fallback. */
		description?: string | null;
		/**
		 * Neutral path of this page (no locale prefix) for the canonical link.
		 * Omit on language-free or non-indexable surfaces (auth, admin, demo):
		 * without it no canonical/hreflang pair is emitted.
		 */
		path?: string;
		/** Keep this page out of search indexes (auth, admin, transient states). */
		noindex?: boolean;
		/**
		 * Explicit robots directive for the cases the boolean cannot express,
		 * e.g. `noindex, follow` on filtered listings or bare `noindex` on a
		 * gated note. Wins over `noindex`; suppresses no canonical/alternates,
		 * so pass `noindex` too when the pair must stay out.
		 */
		robots?: string | null;
		/** Published alternates, self included. Defaults to `path` per locale. */
		alternates?: Alternate[];
		/** Optional Open Graph title (the text half of #62). */
		ogTitle?: string;
		/** Open Graph object type; pages with an article opt into `article`. */
		ogType?: 'website' | 'article';
		/** Optional Open Graph description; defaults to `description`. */
		ogDescription?: string | null;
		/** Optional share image (site-internal path or absolute https URL). */
		image?: string | null;
		/** Alt text for the share image. */
		imageAlt?: string | null;
		/** Article JSON-LD; omitted on noindex pages and without a canonical path. */
		article?: ArticleMeta | null;
	}

	let {
		title,
		description,
		path,
		noindex = false,
		robots,
		alternates,
		ogTitle,
		ogType = 'website',
		ogDescription,
		image,
		imageAlt,
		article
	}: Props = $props();

	/**
	 * Absolute-URL origin: the (site) layout provides ORIGIN when configured
	 * (single source shared with feeds/robots), otherwise the request origin
	 * is the fallback. page.url.origin alone can advertise an
	 * internal host behind a proxy while the sitemap uses ORIGIN.
	 */
	const publicOrigin = $derived(page.data.siteOrigin ?? page.url.origin);

	function absolute(href: string): string {
		return `${publicOrigin}${href}`;
	}

	/** og:image must be absolute; stored covers are either /i/ or https. */
	const imageUrl = $derived(image ? (/^https?:\/\//i.test(image) ? image : absolute(image)) : null);

	/**
	 * Language-free surfaces (home, auth, account, admin, demo — see
	 * locale-surfaces.ts) answer one URL for every locale: localizing the
	 * canonical would advertise a /{lang} twin that does not exist.
	 */
	const localeFree = $derived(path !== undefined && isLocaleFreePath(path));

	const canonical = $derived(
		path === undefined ? null : absolute(localeFree ? path : localizeHref(path))
	);

	const altLinks = $derived(
		path === undefined || noindex || localeFree
			? []
			: (alternates ?? locales.map((lang) => ({ lang, path }))).map((alt) => ({
					lang: alt.lang,
					href: absolute(localizeHref(alt.path, { locale: alt.lang as (typeof locales)[number] }))
				}))
	);

	/** A full directive beats the convenience flag; neither is emitted when both are unset. */
	const robotsContent = $derived(robots ?? (noindex ? 'noindex,nofollow' : null));

	const ogDescriptionText = $derived(ogDescription ?? description ?? null);

	/**
	 * Article JSON-LD. The payload carries author-provided text, so `&` and `<`
	 * become JSON `\u` escapes: the script's content is raw text, where an
	 * unescaped closing tag would break out and an entity would not decode.
	 */
	const articleJsonLd = $derived.by(() => {
		if (!article || canonical === null || robotsContent?.includes('noindex')) return null;
		const payload: Record<string, unknown> = {
			'@context': 'https://schema.org',
			'@type': 'Article',
			headline: title,
			url: canonical,
			mainEntityOfPage: canonical,
			inLanguage: getLocale()
		};
		if (ogDescriptionText) payload.description = ogDescriptionText;
		if (imageUrl) payload.image = imageUrl;
		if (article.publishedAt) payload.datePublished = article.publishedAt;
		const modified = article.updatedAt ?? article.publishedAt;
		if (modified) payload.dateModified = modified;
		if (article.timeRequiredSeconds) {
			payload.timeRequired = toIsoDuration(article.timeRequiredSeconds);
		}
		if (article.section) payload.articleSection = article.section;
		if (article.authorName) payload.author = { '@type': 'Person', name: article.authorName };
		if (article.licenseUrl) payload.license = article.licenseUrl;
		return JSON.stringify(payload).replace(/[&<]/g, (char) =>
			char === '&' ? '\\u0026' : '\\u003c'
		);
	});
</script>

<svelte:head>
	<title>{title}</title>
	{#if description}
		<meta name="description" content={description} />
	{/if}
	{#if robotsContent}
		<meta name="robots" content={robotsContent} />
	{/if}
	{#if canonical}
		<link rel="canonical" href={canonical} />
	{/if}
	{#if article?.licenseUrl}
		<link rel="license" href={article.licenseUrl} />
	{/if}
	{#if ogTitle}
		<meta property="og:title" content={ogTitle} />
		<meta property="og:type" content={ogType} />
		<meta property="og:url" content={canonical ?? absolute(page.url.pathname)} />
		{#if ogDescriptionText}<meta property="og:description" content={ogDescriptionText} />{/if}
	{/if}
	{#if imageUrl}
		<meta property="og:image" content={imageUrl} />
		{#if imageAlt}<meta property="og:image:alt" content={imageAlt} />{/if}
	{/if}
	{#each altLinks as alt (alt.lang)}
		<link rel="alternate" hreflang={alt.lang} href={alt.href} />
	{/each}
	{#if articleJsonLd}
		<svelte:element this={"script"} type="application/ld+json">{articleJsonLd}</svelte:element>
	{/if}
</svelte:head>

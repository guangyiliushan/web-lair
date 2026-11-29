<script lang="ts">
	import { page } from '$app/state';
	import { isLocaleFreePath } from '$lib/config/locale-surfaces';
	import { localizeHref, locales } from '$lib/paraglide/runtime';

	/**
	 * hreflang set: detail pages pass their translation group's
	 * per-language paths (slugs may differ), aggregate pages default to the
	 * same path in every locale. x-default stays deferred until a second
	 * language has published content. Canonical is always self-referencing.
	 */
	interface Alternate {
		/** Locale tag (en | zh-cn | ja). */
		lang: string;
		/** Neutral path of that locale's version. */
		path: string;
	}

	interface Props {
		/** Document title; every route must set one (see scripts/check-titles.ts). */
		title: string;
		/**
		 * Neutral path of this page (no locale prefix) for the canonical link.
		 * Omit on language-free or non-indexable surfaces (auth, admin, demo):
		 * without it no canonical/hreflang pair is emitted.
		 */
		path?: string;
		/** Keep this page out of search indexes (auth, admin, transient states). */
		noindex?: boolean;
		/** Published alternates, self included. Defaults to `path` per locale. */
		alternates?: Alternate[];
		/** Optional Open Graph title (the text half of #62). */
		ogTitle?: string;
		/** Optional Open Graph description. */
		ogDescription?: string | null;
		/** Optional share image (site-internal path or absolute https URL). */
		image?: string | null;
		/** Alt text for the share image. */
		imageAlt?: string | null;
	}

	let {
		title,
		path,
		noindex = false,
		alternates,
		ogTitle,
		ogDescription,
		image,
		imageAlt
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
</script>

<svelte:head>
	<title>{title}</title>
	{#if noindex}
		<meta name="robots" content="noindex,nofollow" />
	{/if}
	{#if canonical}
		<link rel="canonical" href={canonical} />
	{/if}
	{#if ogTitle}
		<meta property="og:title" content={ogTitle} />
		<meta property="og:type" content="article" />
		<meta property="og:url" content={canonical ?? absolute(page.url.pathname)} />
		{#if ogDescription}<meta property="og:description" content={ogDescription} />{/if}
	{/if}
	{#if imageUrl}
		<meta property="og:image" content={imageUrl} />
		{#if imageAlt}<meta property="og:image:alt" content={imageAlt} />{/if}
	{/if}
	{#each altLinks as alt (alt.lang)}
		<link rel="alternate" hreflang={alt.lang} href={alt.href} />
	{/each}
</svelte:head>

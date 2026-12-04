import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { overwriteGetLocale } from '$lib/paraglide/runtime';

/**
 * Client-side tests for the SEO head: the canonical
 * is self-referencing and absolute, alternates default to the same path in
 * every locale, and the origin comes from the (site) layout's ORIGIN when
 * configured — falling back to the request origin otherwise. The title is
 * required; noindex pages emit robots but no canonical/alternate pair.
 */
const { pageState } = vi.hoisted(() => ({
	pageState: { data: {} as Record<string, unknown> }
}));

vi.mock('$app/state', () => ({
	page: {
		get url() {
			return new URL('http://localhost:4173/en/posts/hello');
		},
		get data() {
			return pageState.data;
		}
	}
}));

// Pin the UI locale for deterministic hrefs (official paraglide escape
// hatch; the browser environment's navigator language is not stable).
overwriteGetLocale(() => 'en');

import SeoHead from './SeoHead.svelte';

function headLinks(rel: string): { hreflang: string | null; href: string | null }[] {
	return [...document.head.querySelectorAll(`link[rel="${rel}"]`)].map((element) => ({
		hreflang: element.getAttribute('hreflang'),
		href: element.getAttribute('href')
	}));
}

function robots(): string[] {
	return [...document.head.querySelectorAll('meta[name="robots"]')].map(
		(element) => element.getAttribute('content') ?? ''
	);
}

function documentTitle(): string {
	return document.head.querySelector('title')?.textContent ?? '';
}

afterEach(() => {
	document.head
		.querySelectorAll(
			'link[rel="canonical"], link[rel="alternate"], meta[name="robots"], meta[name="description"], meta[property^="og:"], title'
		)
		.forEach((element) => element.remove());
	for (const key of Object.keys(pageState.data)) delete pageState.data[key];
});

describe('SeoHead', () => {
	it('renders the document title and a self-referencing canonical with per-locale alternates', async () => {
		await render(SeoHead, { props: { title: 'Hello', path: '/posts/hello' } });

		expect(documentTitle()).toBe('Hello');
		expect(headLinks('canonical')).toEqual([
			{ hreflang: null, href: 'http://localhost:4173/en/posts/hello' }
		]);
		expect(headLinks('alternate')).toEqual([
			{ hreflang: 'en', href: 'http://localhost:4173/en/posts/hello' },
			{ hreflang: 'zh-cn', href: 'http://localhost:4173/zh-cn/posts/hello' },
			{ hreflang: 'ja', href: 'http://localhost:4173/ja/posts/hello' }
		]);
	});

	it('prefers the single public origin from the layout data (review finding)', async () => {
		pageState.data.siteOrigin = 'https://public.example';
		await render(SeoHead, {
			props: {
				title: 'Hello',
				path: '/posts/a',
				alternates: [
					{ lang: 'en', path: '/posts/a' },
					{ lang: 'zh-cn', path: '/posts/a-zh' }
				]
			}
		});

		expect(headLinks('canonical')).toEqual([
			{ hreflang: null, href: 'https://public.example/en/posts/a' }
		]);
		expect(headLinks('alternate')).toEqual([
			{ hreflang: 'en', href: 'https://public.example/en/posts/a' },
			{ hreflang: 'zh-cn', href: 'https://public.example/zh-cn/posts/a-zh' }
		]);
	});

	it('keeps language-free surfaces bare: home canonical is "/" with no alternates', async () => {
		await render(SeoHead, { props: { title: 'Home', path: '/' } });

		expect(headLinks('canonical')).toEqual([{ hreflang: null, href: 'http://localhost:4173/' }]);
		expect(headLinks('alternate')).toEqual([]);
	});

	it('emits robots noindex,nofollow and no canonical/alternates without a path', async () => {
		await render(SeoHead, { props: { title: 'Sign in', noindex: true } });

		expect(documentTitle()).toBe('Sign in');
		expect(robots()).toEqual(['noindex,nofollow']);
		expect(headLinks('canonical')).toEqual([]);
		expect(headLinks('alternate')).toEqual([]);
	});

	it('suppresses alternates on a noindex page that still declares its path', async () => {
		await render(SeoHead, { props: { title: 'Setup', path: '/admin/setup', noindex: true } });

		expect(robots()).toEqual(['noindex,nofollow']);
		expect(headLinks('canonical')).toEqual([
			{ hreflang: null, href: 'http://localhost:4173/admin/setup' }
		]);
		expect(headLinks('alternate')).toEqual([]);
	});

	it('passes an explicit robots directive through verbatim, including follow', async () => {
		await render(SeoHead, { props: { title: 'Posts', path: '/posts', robots: 'noindex, follow' } });

		expect(robots()).toEqual(['noindex, follow']);
		// `robots` alone does not suppress the canonical of a real path.
		expect(headLinks('canonical')).toEqual([
			{ hreflang: null, href: 'http://localhost:4173/en/posts' }
		]);
	});

	it('lets the directive win over the noindex shorthand instead of emitting two tags', async () => {
		await render(SeoHead, {
			props: { title: 'Post', path: '/posts', noindex: true, robots: 'noindex, follow' }
		});

		expect(robots()).toEqual(['noindex, follow']);
	});

	it('emits the meta description and reuses it as the og:description fallback', async () => {
		await render(SeoHead, {
			props: {
				title: 'Friends',
				path: '/friends',
				description: 'A bosom friend afar brings a distant land near.',
				ogTitle: 'Friends'
			}
		});

		const meta = document.head.querySelector('meta[name="description"]');
		expect(meta?.getAttribute('content')).toBe('A bosom friend afar brings a distant land near.');
		expect(
			document.head.querySelector('meta[property="og:description"]')?.getAttribute('content')
		).toBe('A bosom friend afar brings a distant land near.');
	});

	it('prefers an explicit og:description over the meta description', async () => {
		await render(SeoHead, {
			props: {
				title: 'Friends',
				description: 'Short for search.',
				ogTitle: 'Friends',
				ogDescription: 'Longer for sharing.'
			}
		});

		expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(
			'Short for search.'
		);
		expect(
			document.head.querySelector('meta[property="og:description"]')?.getAttribute('content')
		).toBe('Longer for sharing.');
	});

	it('omits the description meta when no description is given', async () => {
		await render(SeoHead, { props: { title: 'Home' } });

		expect(document.head.querySelector('meta[name="description"]')).toBeNull();
	});
});

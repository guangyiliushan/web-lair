import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';

/**
 * SSR proof for the missing-in-SSR regression class: the title/meta tags must be in the
 * server-rendered head, not only appear after hydration. The client spec
 * covers the DOM behaviour; this one pins the wire format.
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

overwriteGetLocale(() => 'en');

import SeoHead from './SeoHead.svelte';

describe('SeoHead SSR', () => {
	it('emits the document title, canonical and alternates in the server head', () => {
		const { head } = render(SeoHead, { props: { title: 'Hello', path: '/posts/hello' } });

		expect(head).toContain('<title>Hello</title>');
		expect(head).toContain('rel="canonical"');
		expect(head).toContain('http://localhost:4173/en/posts/hello');
		expect(head).toContain('hreflang="zh-cn"');
		expect(head).toContain('http://localhost:4173/zh-cn/posts/hello');
	});

	it('emits robots noindex,nofollow and no canonical without a path', () => {
		const { head } = render(SeoHead, { props: { title: 'Sign in', noindex: true } });

		expect(head).toContain('<title>Sign in</title>');
		expect(head).toContain('content="noindex,nofollow"');
		expect(head).not.toContain('rel="canonical"');
	});

	it('emits an absolute og:image for site paths and passes https through', () => {
		const internal = render(SeoHead, {
			props: { title: 'Hello', image: '/i/ab/x.png', imageAlt: 'A quiet street' }
		});
		expect(internal.head).toContain(
			'property="og:image" content="http://localhost:4173/i/ab/x.png"'
		);
		expect(internal.head).toContain('property="og:image:alt" content="A quiet street"');

		const external = render(SeoHead, {
			props: { title: 'Hello', image: 'https://cdn.example/x.png' }
		});
		expect(external.head).toContain('property="og:image" content="https://cdn.example/x.png"');
		expect(external.head).not.toContain('og:image:alt');
	});
});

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

	it('writes a meta description and an explicit robots directive in the server head', () => {
		const { head } = render(SeoHead, {
			props: {
				title: 'Posts',
				path: '/posts',
				description: 'Everything I have written.',
				robots: 'noindex, follow'
			}
		});

		expect(head).toContain('<meta name="description" content="Everything I have written."');
		expect(head).toContain('content="noindex, follow"');
		expect(head).toContain('rel="canonical"');
	});

	it('never emits two robots tags when both the shorthand and the directive are set', () => {
		const { head } = render(SeoHead, {
			props: { title: 'Post', noindex: true, robots: 'noindex, follow' }
		});

		expect(head.match(/name="robots"/g)).toHaveLength(1);
		expect(head).toContain('content="noindex, follow"');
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

	it('defaults og:type to website and lets an article opt in', () => {
		const photo = render(SeoHead, { props: { title: 'Photo', ogTitle: 'Photo' } });
		expect(photo.head).toContain('property="og:type" content="website"');

		const post = render(SeoHead, {
			props: { title: 'Post', ogTitle: 'Post', ogType: 'article' }
		});
		expect(post.head).toContain('property="og:type" content="article"');
	});

	it('emits Article JSON-LD with the shared reading time on an indexable detail page', () => {
		const { head } = render(SeoHead, {
			props: {
				title: 'Hello',
				path: '/posts/hello',
				description: 'A post',
				article: {
					publishedAt: '2026-01-02T03:04:05.000Z',
					updatedAt: '2026-02-03T04:05:06.000Z',
					timeRequiredSeconds: 90,
					section: 'Life',
					authorName: 'Koi'
				}
			}
		});

		expect(head).toContain('<script type="application/ld+json">');
		expect(head).toContain('"@type":"Article"');
		expect(head).toContain('"headline":"Hello"');
		expect(head).toContain('"inLanguage":"en"');
		expect(head).toContain('"timeRequired":"PT2M"');
		expect(head).toContain('"datePublished":"2026-01-02T03:04:05.000Z"');
		expect(head).toContain('"dateModified":"2026-02-03T04:05:06.000Z"');
		expect(head).toContain('"articleSection":"Life"');
		expect(head).toContain('"name":"Koi"');
	});

	it('omits Article JSON-LD on noindex pages and without a canonical path', () => {
		const noindex = render(SeoHead, {
			props: {
				title: 'Post',
				path: '/posts/x',
				noindex: true,
				article: { timeRequiredSeconds: 60 }
			}
		});
		expect(noindex.head).not.toContain('application/ld+json');

		const bare = render(SeoHead, {
			props: { title: 'Post', article: { timeRequiredSeconds: 60 } }
		});
		expect(bare.head).not.toContain('application/ld+json');
	});

	it('escapes markup in the JSON-LD so a title cannot close the script', () => {
		const { head } = render(SeoHead, {
			props: {
				title: '</script><script>alert(1)</script>',
				path: '/posts/x',
				article: { timeRequiredSeconds: 60 }
			}
		});

		expect(head).toContain('\\u003c/script>');
		expect(head).not.toContain('</script><script>alert(1)');
	});

	it('keeps the emitted JSON-LD parseable when metadata contains HTML-sensitive text', () => {
		const title = 'A & B < C > D "quoted"';
		const { head } = render(SeoHead, {
			props: { title, path: '/posts/x', article: { timeRequiredSeconds: 60 } }
		});

		const match = head.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
		expect(match).not.toBeNull();
		const payload = JSON.parse(match![1]) as { headline: string };
		expect(payload.headline).toBe(title);
	});
});

import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount } from 'svelte';
import LinkCard from '$lib/components/markdown/link-card/LinkCard.svelte';

// Static card contract: one external link, metadata rendered as-is, images
// only for absolute http(s) URLs, hostname fallback when siteName is absent.

const instances: Array<Record<string, unknown>> = [];

function mountCard(props: {
	url: string;
	title: string;
	description?: string;
	siteName?: string;
	imageUrl?: string;
	faviconUrl?: string;
	class?: string;
}): HTMLElement {
	const host = document.createElement('div');
	document.body.appendChild(host);
	instances.push(mount(LinkCard, { target: host, props }) as never);
	return host;
}

afterEach(() => {
	while (instances.length > 0) unmount(instances.pop() as never);
	document.body.innerHTML = '';
});

describe('LinkCard', () => {
	it('renders title, description and site name as one safe external link', () => {
		const card = mountCard({
			url: 'https://example.com/post/1',
			title: '示例标题',
			description: '示例描述',
			siteName: '示例站点'
		});
		const link = card.querySelector('a');
		expect(link).not.toBeNull();
		expect(link!.getAttribute('href')).toBe('https://example.com/post/1');
		expect(link!.getAttribute('target')).toBe('_blank');
		expect(link!.getAttribute('rel')?.split(/\s+/)).toEqual(
			expect.arrayContaining(['noopener', 'noreferrer'])
		);
		expect(link!.textContent).toContain('示例标题');
		expect(link!.textContent).toContain('示例描述');
		expect(link!.textContent).toContain('示例站点');
		// no image props: nothing to render
		expect(card.querySelectorAll('img')).toHaveLength(0);
	});

	it('falls back to the hostname when siteName is missing', () => {
		const card = mountCard({
			url: 'https://news.example.com/a/b?x=1',
			title: '只有标题'
		});
		expect(card.querySelector('.link-card-site-name')?.textContent).toBe('news.example.com');
	});

	it('never renders javascript: or data: images', () => {
		const card = mountCard({
			url: 'https://example.com/',
			title: '标题',
			imageUrl: 'javascript:alert(1)',
			faviconUrl: 'data:image/png;base64,AAAA'
		});
		expect(card.querySelectorAll('img')).toHaveLength(0);
	});

	it('renders http(s) images with lazy, no-referrer loading', () => {
		const card = mountCard({
			url: 'https://example.com/',
			title: '标题',
			imageUrl: 'https://cdn.example.com/cover.png',
			faviconUrl: 'http://example.com/favicon.ico'
		});
		const images = [...card.querySelectorAll('img')];
		expect(images).toHaveLength(2);
		for (const image of images) {
			expect(image.getAttribute('loading')).toBe('lazy');
			expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
			expect(image.getAttribute('alt')).toBe('');
		}
		expect(images.map((image) => image.getAttribute('src'))).toEqual([
			'https://cdn.example.com/cover.png',
			'http://example.com/favicon.ico'
		]);
	});

	it('keeps a very long title inside the card structure', () => {
		const title = 'A'.repeat(500);
		const card = mountCard({ url: 'https://example.com/long', title });
		const link = card.querySelector('a');
		const titleEl = card.querySelector<HTMLElement>('.link-card-title');
		expect(link).not.toBeNull();
		expect(titleEl).not.toBeNull();
		expect(titleEl!.textContent).toBe(title);
		expect(card.querySelectorAll('a')).toHaveLength(1);
		expect(link!.contains(titleEl)).toBe(true);
		// The title wraps instead of pushing the card wider than its container.
		expect(titleEl!.scrollWidth).toBeLessThanOrEqual(titleEl!.clientWidth + 1);
	});
});

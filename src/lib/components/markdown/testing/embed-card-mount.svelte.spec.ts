import { page } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import MarkdownRenderer from '$lib/components/markdown/editor/MarkdownRenderer.svelte';
import LifecycleFixture from '$lib/components/markdown/testing/embed-lifecycle-fixture.svelte';

import { overwriteGetLocale } from '$lib/paraglide/runtime';
overwriteGetLocale(() => 'zh-cn');

// Browser-project spec: mounts the real Svelte component (not a raw HTML
// string) so the client-side enhancement layer is exercised end to end —
// placeholder anchors must be upgraded to card components, facades must not
// create any iframe before a click (spec 6 / 7).

async function mountRenderer(source: string): Promise<HTMLElement> {
	const host = document.createElement('div');
	document.body.appendChild(host);
	const instance = mount(MarkdownRenderer, { target: host, props: { source } });
	// The mounting effect runs onMount; give the microtask queue a beat.
	await new Promise((resolve) => setTimeout(resolve, 0));
	// Keep the instance alive for the assertions; teardown happens per test.
	unmountFns.push(() => unmount(instance));
	return host;
}

const unmountFns: Array<() => void> = [];

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

const TWEET_PAYLOAD = {
	id: '1234567890',
	text: 'Hello from X',
	createdAt: '2009-02-21T16:55:22.000Z',
	lang: 'en',
	user: {
		name: 'Pathfinder Sports',
		screenName: 'pathfinderSport',
		avatarUrl: 'https://pbs.twimg.com/profile_images/71248884/icon_normal.jpg'
	},
	favoriteCount: 7532,
	replyCount: 14516,
	media: [
		{
			kind: 'photo',
			url: 'https://pbs.twimg.com/media/example.jpg',
			alt: 'A test image'
		}
	]
};

afterEach(() => {
	vi.unstubAllGlobals();
	while (unmountFns.length > 0) unmountFns.pop()!();
});

describe('embed card mounting (spec 3.4/7)', () => {
	it('upgrades the placeholder anchor to a card component', async () => {
		const host = await mountRenderer('![repo](https://github.com/foo/bar)');
		try {
			const card = host.querySelector('.embed-card-mount');
			expect(card, 'card component must be mounted over the anchor').not.toBeNull();
			expect(host.querySelector('a.embed-card')).toBeNull();
			expect(card!.textContent).toContain('repo');
			const link = card!.querySelector('a');
			expect(link?.getAttribute('href')).toBe('https://github.com/foo/bar');
			expect(link?.getAttribute('rel')).toContain('noopener');
		} finally {
			unmountFns.pop()?.();
		}
	});

	it('does not create an iframe before a facade click', async () => {
		const host = await mountRenderer('![video](https://youtu.be/aaaaaaaaaaa)');
		try {
			expect(host.querySelector('.embed-card-mount')).not.toBeNull();
			expect(host.querySelector('.embed-card-hit')).toBeNull();
			expect(host.querySelector('a.embed-title.embed-link')).not.toBeNull();
			expect(host.querySelector('iframe')).toBeNull();
			const loadButton = host.querySelector('button.embed-load') as HTMLButtonElement | null;
			expect(loadButton, 'a facade must offer an explicit click-to-load control').not.toBeNull();
			loadButton!.click();
			await new Promise((resolve) => setTimeout(resolve, 0));
			const iframe = host.querySelector('iframe');
			expect(iframe).not.toBeNull();
			expect(iframe!.getAttribute('src')).toContain('youtube.com/embed/aaaaaaaaaaa');
			expect(iframe!.getAttribute('sandbox')).toContain('allow-scripts');
		} finally {
			unmountFns.pop()?.();
		}
	});

	it('loads the /i/web/status form as a static tweet after the click', async () => {
		const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ ...TWEET_PAYLOAD, id: '42' }));
		vi.stubGlobal('fetch', fetchMock);
		const host = await mountRenderer('![t](https://x.com/i/web/status/42)');
		try {
			const loadButton = host.querySelector('button.embed-load') as HTMLButtonElement | null;
			expect(loadButton).not.toBeNull();
			expect(fetchMock).not.toHaveBeenCalled();
			loadButton!.click();
			await expect.poll(() => host.querySelector('.tweet-card'), { timeout: 5000 }).not.toBeNull();
			expect(host.querySelector('iframe')).toBeNull();
			const requestUrl = String(fetchMock.mock.calls[0][0]);
			expect(requestUrl).toContain('/api/tweet-meta?url=');
			expect(requestUrl).toContain(encodeURIComponent('https://x.com/i/web/status/42'));
		} finally {
			unmountFns.pop()?.();
		}
	});

	it('loads a static, theme-aware tweet instead of the fixed twitter iframe', async () => {
		const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(TWEET_PAYLOAD));
		vi.stubGlobal('fetch', fetchMock);
		const host = await mountRenderer('![t](https://x.com/someone/status/1234567890)');
		try {
			expect(host.querySelector('.embed-card-mount')).not.toBeNull();
			expect(host.querySelector('iframe')).toBeNull();
			expect(fetchMock).not.toHaveBeenCalled();
			expect(
				performance
					.getEntriesByType('resource')
					.some((entry) => entry.name.includes('platform.twitter.com'))
			).toBe(false);

			const loadButton = host.querySelector('button.embed-load') as HTMLButtonElement | null;
			expect(
				loadButton,
				'a tweet facade must offer an explicit click-to-load control'
			).not.toBeNull();
			loadButton!.click();
			await expect.poll(() => host.querySelector('.tweet-card'), { timeout: 5000 }).not.toBeNull();

			const card = host.querySelector('.tweet-card') as HTMLElement;
			expect(card).not.toBeNull();
			expect(host.querySelector('iframe')).toBeNull();
			expect(host.querySelector('.tweet-text')?.textContent).toContain('Hello from X');
			expect(host.querySelector('.tweet-name')?.textContent).toBe('Pathfinder Sports');
			expect(host.querySelector('.tweet-handle')?.textContent).toBe('@pathfinderSport');
			expect(host.querySelector('.tweet-media img')?.getAttribute('src')).toContain(
				'pbs.twimg.com/media/example.jpg'
			);
			expect(host.querySelector('.tweet-stat')?.textContent).toContain('7532');
			expect(host.querySelector('.tweet-view')?.getAttribute('href')).toBe(
				'https://x.com/someone/status/1234567890'
			);
			expect(card.getBoundingClientRect().height).toBeLessThan(550);
			expect(getComputedStyle(card).fontFamily.toLowerCase()).not.toContain('jetbrains');
			expect(fetchMock).toHaveBeenCalledOnce();

			await page.viewport(360, 720);
			await new Promise<void>((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
			);
			expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1);
			await page.viewport(1280, 720);
		} finally {
			unmountFns.pop()?.();
		}
	});

	it('renders projected video media with native controls', async () => {
		const videoPayload = {
			...TWEET_PAYLOAD,
			media: [
				{
					kind: 'video',
					url: 'https://video.twimg.com/high.mp4',
					poster: 'https://pbs.twimg.com/media/poster.jpg',
					alt: 'A test video'
				}
			]
		};
		const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(videoPayload));
		vi.stubGlobal('fetch', fetchMock);
		const host = await mountRenderer('![t](https://x.com/someone/status/1234567890)');
		try {
			(host.querySelector('button.embed-load') as HTMLButtonElement).click();
			await expect.poll(() => host.querySelector('.tweet-card'), { timeout: 5000 }).not.toBeNull();
			const video = host.querySelector('.tweet-video') as HTMLVideoElement;
			expect(video).not.toBeNull();
			expect(video.controls).toBe(true);
			expect(video.getAttribute('poster')).toContain('pbs.twimg.com/media/poster.jpg');
			expect(video.querySelector('source')?.getAttribute('src')).toContain(
				'video.twimg.com/high.mp4'
			);
			expect(video.getAttribute('aria-label')).toBe('A test video');
		} finally {
			unmountFns.pop()?.();
		}
	});

	it('shows a compact error card when tweet metadata is unavailable', async () => {
		const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
		vi.stubGlobal('fetch', fetchMock);
		const host = await mountRenderer('![t](https://x.com/someone/status/1234567890)');
		try {
			const loadButton = host.querySelector('button.embed-load') as HTMLButtonElement;
			loadButton.click();
			await expect
				.poll(() => host.querySelector('.embed-tweet-status'), { timeout: 5000 })
				.not.toBeNull();
			const status = host.querySelector('.embed-tweet-status') as HTMLElement;
			expect(status.textContent).toContain('无法加载这条推文。');
			expect(status.querySelector('a')?.getAttribute('href')).toBe(
				'https://x.com/someone/status/1234567890'
			);
			expect(host.querySelector('iframe')).toBeNull();
		} finally {
			unmountFns.pop()?.();
		}
	});

	it('badges carry the brand name, functional text follows the locale', async () => {
		const host = await mountRenderer(
			'![a](https://github.com/foo/bar)\n\n![b](https://x.com/u/status/1)\n\n![c](https://unknown.example/p)'
		);
		try {
			const badges = [...host.querySelectorAll('.embed-badge')].map((b) => b.textContent);
			// brand names only, no functional suffixes
			expect(badges).toContain('GitHub');
			expect(badges).toContain('X');
			expect(badges.join(' ')).not.toContain('仓库');
			// the generic card's label is functional text, localised
			expect(badges).toContain('链接');
			const loadButton = host.querySelector('button.embed-load');
			expect(loadButton?.textContent).toBe('点击加载');

			// functional text follows the locale; brands do not
			overwriteGetLocale(() => 'en');
			const hostEn = await mountRenderer('![c](https://unknown.example/p)');
			try {
				expect(hostEn.querySelector('.embed-badge')?.textContent).toBe('Link');
				expect(hostEn.querySelector('button.embed-load')).toBeNull();
			} finally {
				unmountFns.pop()?.();
				overwriteGetLocale(() => 'zh-cn');
			}
		} finally {
			unmountFns.pop()?.();
		}
	});

	it('keeps generic cards free of iframes and favicon fetches', async () => {
		const host = await mountRenderer('![站点](https://unknown.example/page)');
		try {
			expect(host.querySelector('.embed-card-mount')).not.toBeNull();
			expect(host.querySelector('iframe')).toBeNull();
			// generic cards never contact the favicon proxy (spec 6)
			expect(host.querySelector('img[src*="/api/favicon"]')).toBeNull();
		} finally {
			unmountFns.pop()?.();
		}
	});

	it('re-enhances after the source changes (live preview)', async () => {
		const host = document.createElement('div');
		document.body.appendChild(host);
		const instance = mount(LifecycleFixture, {
			target: host,
			props: {
				initial: '![a](https://github.com/foo/bar)',
				next: '![b](https://github.com/foo/baz)'
			}
		});
		unmountFns.push(() => unmount(instance));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(host.querySelectorAll('.embed-card-mount')).toHaveLength(1);
		(host.querySelector('[data-swap]') as HTMLButtonElement).click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(host.querySelectorAll('.embed-card-mount')).toHaveLength(1);
		expect(host.querySelector('.embed-link')?.getAttribute('href')).toBe(
			'https://github.com/foo/baz'
		);
	});

	it('routes provider favicons through the media tile and falls back when broken', async () => {
		const host = await mountRenderer('![repo](https://github.com/foo/bar)');
		const media = host.querySelector('.embed-media') as HTMLElement;
		expect(media).not.toBeNull();
		const favicon = host.querySelector('img.embed-favicon') as HTMLImageElement;
		expect(favicon.getAttribute('src')).toMatch(/^\/api\/favicon\?url=/);
		expect(favicon.getAttribute('src')).toContain(encodeURIComponent('https://github.com'));
		expect(favicon.getAttribute('referrerpolicy')).toBe('no-referrer');
		favicon.dispatchEvent(new Event('error'));
		expect(host.querySelector('img.embed-favicon')).toBeNull();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(host.querySelector('.embed-media-initial')?.textContent).toBe('G');
	});

	it('gives generic cards a media tile and a full-card link without favicon requests', async () => {
		const host = await mountRenderer('![x](https://example.com/some/page)');
		const card = host.querySelector('.embed-card-mount') as HTMLElement;
		const title = host.querySelector('.embed-title') as HTMLElement;
		const link = host.querySelector('a.embed-link') as HTMLAnchorElement;
		expect(card).not.toBeNull();
		expect(card.getBoundingClientRect().height).toBeGreaterThanOrEqual(103.5);
		expect(card.classList.contains('embed-actionable')).toBe(true);
		const media = host.querySelector('.embed-media') as HTMLElement;
		expect(media).not.toBeNull();
		expect(media.getBoundingClientRect().width).toBeCloseTo(56, 0);
		expect(host.querySelector('img.embed-favicon')).toBeNull();
		expect(host.querySelector('svg.embed-favicon-default')).not.toBeNull();
		expect(title.tagName).toBe('SPAN');
		expect(host.querySelector('.embed-host')?.textContent).toContain('example.com');
		expect(link.classList.contains('embed-card-hit')).toBe(true);
		expect(link.getAttribute('aria-label')).toBe('x');
		expect(link.getAttribute('href')).toBe('https://example.com/some/page');
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		const mediaRect = media.getBoundingClientRect();
		expect(
			document.elementFromPoint(
				mediaRect.left + mediaRect.width / 2,
				mediaRect.top + mediaRect.height / 2
			)
		).toBe(link);
	});
});

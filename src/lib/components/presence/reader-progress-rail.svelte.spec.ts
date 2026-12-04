import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import ContentPresence from './content-presence.svelte';
import ReaderProgressRail from './reader-progress-rail.svelte';

/**
 * Browser specs for the reading progress rail: personal progress is measured
 * on the content container (not the comment-wrapped article), the time-left
 * copy is pinned in en, and the aggregate lane only appears for a shared
 * presence snapshot with at least one other reader.
 */

overwriteGetLocale(() => 'en');

const CONTENT = '0d9e4b2a-7c31-4f5e-8a6b-1c2d3e4f5a6b';

interface Rect {
	top: number;
	height: number;
}

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	readyState = 0;
	readonly url: string;
	#listeners = new Map<string, ((event: Event) => void)[]>();

	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}

	addEventListener(type: string, listener: (event: Event) => void) {
		const list = this.#listeners.get(type) ?? [];
		list.push(listener);
		this.#listeners.set(type, list);
	}

	close() {
		this.readyState = 2;
	}

	emit(type: string, data?: string) {
		const event = data === undefined ? new Event(type) : new MessageEvent(type, { data });
		for (const listener of this.#listeners.get(type) ?? []) listener(event);
	}
}

let previousInnerHeight = 0;
let cleanups: Array<() => void> = [];

function mountRail(options: {
	readingSeconds: number;
	contentRect: Rect;
	articleRect?: Rect;
	presence?: { enabled: boolean; readerView: boolean; readerDots?: boolean };
	contentId?: string;
}) {
	const article = document.createElement('article');
	const content = document.createElement('div');
	article.appendChild(content);
	document.body.appendChild(article);

	let contentRect = options.contentRect;
	let articleRect = options.articleRect ?? { top: 0, height: 5_000 };
	const rect = (value: Rect): DOMRect =>
		({
			top: value.top,
			height: value.height,
			left: 0,
			right: 0,
			bottom: value.top + value.height,
			width: 0,
			x: 0,
			y: value.top,
			toJSON: () => ({})
		}) as DOMRect;
	content.getBoundingClientRect = () => rect(contentRect);
	article.getBoundingClientRect = () => rect(articleRect);

	const host = document.createElement('div');
	document.body.appendChild(host);
	const instance = mount(ReaderProgressRail, {
		target: host,
		props: {
			readingSeconds: options.readingSeconds,
			container: content,
			contentId: options.contentId,
			presence: options.presence
		}
	});
	cleanups.push(() => {
		unmount(instance);
		host.remove();
		article.remove();
	});
	return {
		setContentRect(next: Rect) {
			contentRect = next;
		},
		setArticleRect(next: Rect) {
			articleRect = next;
		},
		article
	};
}

async function nextFrames(): Promise<void> {
	await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function pill(): HTMLElement | null {
	return document.querySelector('[data-slot="reader-progress"]');
}

function aggregate(): HTMLElement | null {
	return document.querySelector('[data-slot="reader-progress-aggregate"]');
}

function markers(): HTMLElement[] {
	return [...document.querySelectorAll<HTMLElement>('[data-slot="reader-progress-marker"]')];
}

function markerLabels(): string[] {
	return markers().map((marker) => marker.textContent?.trim() ?? '');
}

describe('reader progress rail', () => {
	beforeEach(() => {
		cleanups = [];
		FakeEventSource.instances = [];
		vi.stubGlobal('EventSource', FakeEventSource);
		previousInnerHeight = window.innerHeight;
		Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1000 });
	});
	afterEach(() => {
		while (cleanups.length > 0) cleanups.pop()!();
		vi.unstubAllGlobals();
		Object.defineProperty(window, 'innerHeight', {
			configurable: true,
			value: previousInnerHeight
		});
	});

	it('stays hidden when the content fits inside the viewport', async () => {
		mountRail({ readingSeconds: 240, contentRect: { top: 100, height: 800 } });
		await nextFrames();
		expect(pill()).toBeNull();
	});

	it('maps content progress to the pill and the estimated time left', async () => {
		const { setContentRect } = mountRail({
			readingSeconds: 240,
			contentRect: { top: 0, height: 3000 }
		});
		await vi.waitFor(() => expect(pill()).not.toBeNull());
		expect(pill()?.getAttribute('aria-valuenow')).toBe('0');
		expect(pill()?.getAttribute('aria-valuetext')).toBe('You 0% · 4 min left');
		expect(pill()?.getAttribute('aria-label')).toBe('Reader position - 0%');

		setContentRect({ top: -1000, height: 3000 });
		window.dispatchEvent(new Event('scroll'));
		await nextFrames();
		expect(pill()?.getAttribute('aria-valuenow')).toBe('50');
		expect(pill()?.getAttribute('aria-valuetext')).toBe('You 50% · 2 min left');

		setContentRect({ top: -2000, height: 3000 });
		window.dispatchEvent(new Event('scroll'));
		await nextFrames();
		expect(pill()?.getAttribute('aria-valuenow')).toBe('100');
		expect(pill()?.getAttribute('aria-valuetext')).toBe('You 100% · 0 s left');
	});

	it('measures the content container, not the comment-wrapped article', async () => {
		// The article is 5000px tall (header + comments), the body only 3000:
		// a whole-article formula would read 20%, the body formula reads 50%.
		const { setContentRect } = mountRail({
			readingSeconds: 240,
			contentRect: { top: 0, height: 3000 },
			articleRect: { top: 0, height: 5000 }
		});
		await vi.waitFor(() => expect(pill()).not.toBeNull());

		setContentRect({ top: -1000, height: 3000 });
		window.dispatchEvent(new Event('scroll'));
		await nextFrames();
		expect(pill()?.getAttribute('aria-valuenow')).toBe('50');
	});

	it('clamps progress at both ends instead of leaving the rail', async () => {
		const { setContentRect } = mountRail({
			readingSeconds: 240,
			contentRect: { top: 0, height: 3000 }
		});
		await vi.waitFor(() => expect(pill()).not.toBeNull());

		setContentRect({ top: 500, height: 3000 });
		window.dispatchEvent(new Event('scroll'));
		await nextFrames();
		expect(pill()?.getAttribute('aria-valuenow')).toBe('0');

		setContentRect({ top: -9000, height: 3000 });
		window.dispatchEvent(new Event('scroll'));
		await nextFrames();
		expect(pill()?.getAttribute('aria-valuenow')).toBe('100');
	});

	it('keeps the rail local when presence is disabled (no stream)', async () => {
		mountRail({
			readingSeconds: 240,
			contentRect: { top: 0, height: 3000 },
			contentId: CONTENT,
			presence: { enabled: false, readerView: true }
		});
		await vi.waitFor(() => expect(pill()).not.toBeNull());
		expect(FakeEventSource.instances).toHaveLength(0);
		expect(aggregate()).toBeNull();
	});

	it('rebuilds one marker per occupied histogram bucket, hiding at one reader', async () => {
		mountRail({
			readingSeconds: 240,
			contentRect: { top: 0, height: 3000 },
			contentId: CONTENT,
			presence: { enabled: true, readerView: true }
		});
		await vi.waitFor(() => expect(pill()).not.toBeNull());
		expect(FakeEventSource.instances).toHaveLength(1);
		const source = FakeEventSource.instances[0];
		expect(source.url).toBe(`/api/presence/stream?c=${CONTENT}`);

		const hist = new Array<number>(20).fill(0);
		hist[3] = 1;
		hist[8] = 3;
		hist[11] = 1;
		source.emit('snapshot', JSON.stringify({ content: { count: 5, hist } }));
		await vi.waitFor(() => expect(markers()).toHaveLength(3));
		expect(markerLabels()).toEqual([
			'18% · 3 min left',
			'3 people · 43% · 2 min left',
			'58% · 1 min left'
		]);
		expect(markers()[0]?.querySelector('[style*="17.5%"]')).not.toBeNull();
		expect(markers()[1]?.querySelector('[style*="42.5%"]')).not.toBeNull();
		expect(markers()[2]?.querySelector('[style*="57.5%"]')).not.toBeNull();
		expect(aggregate()?.className).toContain('opacity-0');
		expect(aggregate()?.className).toContain('group-hover:opacity-100');
		const dot = markers()[0]?.querySelector('.rounded-full');
		expect(dot?.className).toContain('size-1');
		expect(dot?.className).toContain('group-hover:size-2');

		source.emit('snapshot', JSON.stringify({ content: { count: 1, hist } }));
		await vi.waitFor(() => expect(aggregate()).toBeNull());
		expect(markers()).toHaveLength(0);

		source.emit('snapshot', JSON.stringify({ content: null }));
		await vi.waitFor(() => expect(aggregate()).toBeNull());
	});

	it('renders one marker per reader, clustering only same-bucket dots', async () => {
		mountRail({
			readingSeconds: 240,
			contentRect: { top: 0, height: 3000 },
			contentId: CONTENT,
			presence: { enabled: true, readerView: true, readerDots: true }
		});
		await vi.waitFor(() => expect(pill()).not.toBeNull());
		const source = FakeEventSource.instances[0];
		const hist = new Array<number>(20).fill(0);
		hist[3] = 2;
		hist[11] = 1;

		source.emit('snapshot', JSON.stringify({ content: { count: 3, hist }, dots: [3, 3, 11] }));
		await vi.waitFor(() => expect(markers()).toHaveLength(2));
		expect(markerLabels()).toEqual(['2 people · 18% · 3 min left', '58% · 1 min left']);
		expect(markers()[0]?.querySelector('[style*="17.5%"]')).not.toBeNull();
		expect(markers()[1]?.querySelector('[style*="57.5%"]')).not.toBeNull();
	});

	it('falls back to the complete histogram when the per-person list is truncated', async () => {
		mountRail({
			readingSeconds: 240,
			contentRect: { top: 0, height: 3000 },
			contentId: CONTENT,
			presence: { enabled: true, readerView: false, readerDots: true }
		});
		await vi.waitFor(() => expect(pill()).not.toBeNull());
		const source = FakeEventSource.instances[0];
		const hist = new Array<number>(20).fill(0);
		hist[2] = 2;
		hist[9] = 3;
		hist[15] = 2;

		// Seven readers online, but the server only sends the five most recent
		// dots: the histogram is the only complete view.
		source.emit('snapshot', JSON.stringify({ content: { count: 7, hist }, dots: [2, 2, 9, 9, 9] }));
		await vi.waitFor(() => expect(markers()).toHaveLength(3));
		expect(markerLabels()).toEqual([
			'2 people · 13% · 3 min left',
			'3 people · 48% · 2 min left',
			'2 people · 78% · 54 s left'
		]);
	});

	it('subscribes for admin-only dots when readerView is off', async () => {
		mountRail({
			readingSeconds: 240,
			contentRect: { top: 0, height: 3000 },
			contentId: CONTENT,
			presence: { enabled: true, readerView: false, readerDots: true }
		});
		await vi.waitFor(() => expect(pill()).not.toBeNull());
		expect(FakeEventSource.instances).toHaveLength(1);

		const source = FakeEventSource.instances[0];
		const hist = new Array<number>(20).fill(0);
		hist[4] = 1;
		hist[11] = 1;
		source.emit('snapshot', JSON.stringify({ content: { count: 2, hist }, dots: [4, 11] }));
		await vi.waitFor(() => expect(markers()).toHaveLength(2));
	});

	it('does not subscribe to presence when both reader layers are off', async () => {
		mountRail({
			readingSeconds: 240,
			contentRect: { top: 0, height: 3000 },
			contentId: CONTENT,
			presence: { enabled: true, readerView: false }
		});
		await vi.waitFor(() => expect(pill()).not.toBeNull());
		expect(FakeEventSource.instances).toHaveLength(0);
		expect(aggregate()).toBeNull();
	});

	it('shares one stream with ContentPresence on the same article', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(null, { status: 204 }))
		);
		const { article } = mountRail({
			readingSeconds: 240,
			contentRect: { top: 0, height: 3000 },
			contentId: CONTENT,
			presence: { enabled: true, readerView: true }
		});
		await vi.waitFor(() => expect(pill()).not.toBeNull());
		expect(FakeEventSource.instances).toHaveLength(1);

		const presenceHost = document.createElement('div');
		article.appendChild(presenceHost);
		const presence = mount(ContentPresence, {
			target: presenceHost,
			props: {
				contentId: CONTENT,
				config: { enabled: true, readerView: true, readerDots: false }
			}
		});
		cleanups.push(() => unmount(presence));

		await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
	});
});

import { mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import ArticleToc from './article-toc.svelte';
import type { TocHeading } from './types';

overwriteGetLocale(() => 'en');

const HEADINGS: TocHeading[] = [
	{ id: 'alpha', text: 'Alpha', depth: 2 },
	{ id: 'beta', text: 'Beta', depth: 3 },
	{ id: 'gamma', text: 'Gamma', depth: 2 }
];

let instance: ReturnType<typeof mount> | null = null;
let body: HTMLDivElement;
let bodyTop = 0;
let tops: Map<string, number>;

function rect(options: { top?: number; height?: number; right?: number }): DOMRect {
	const top = options.top ?? 0;
	const height = options.height ?? 30;
	const right = options.right ?? 700;
	return {
		top,
		left: 0,
		right,
		bottom: top + height,
		width: right,
		height,
		x: 0,
		y: top,
		toJSON: () => ({})
	} as DOMRect;
}

function mountToc(
	options: {
		headings?: TocHeading[];
		bodyHeight?: number;
		viewportHeight?: number;
	} = {}
): void {
	const host = document.createElement('div');
	host.style.position = 'relative';
	document.body.appendChild(host);

	body = document.createElement('div');
	body.getBoundingClientRect = () =>
		rect({
			top: bodyTop,
			height: options.bodyHeight ?? 3000
		});
	host.appendChild(body);

	tops = new Map();
	for (const heading of options.headings ?? HEADINGS) {
		const element = document.createElement(`h${heading.depth}`);
		element.id = heading.id;
		element.textContent = heading.text;
		tops.set(heading.id, heading.id === 'alpha' ? 80 : heading.id === 'beta' ? 700 : 1400);
		element.getBoundingClientRect = () => rect({ top: tops.get(heading.id) ?? 500 });
		body.appendChild(element);
	}

	Object.defineProperty(window, 'innerHeight', {
		configurable: true,
		value: options.viewportHeight ?? 900
	});
	Object.defineProperty(document.documentElement, 'scrollHeight', {
		configurable: true,
		value: 5000
	});
	Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });

	instance = mount(ArticleToc, {
		target: host,
		props: { headings: options.headings ?? HEADINGS, container: body }
	});
}

async function settle(): Promise<void> {
	await tick();
	await new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
	);
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
	document.body.innerHTML = '';
	bodyTop = 0;
});

afterEach(() => {
	if (instance) unmount(instance);
	instance = null;
	document.body.innerHTML = '';
});

describe('ArticleToc', () => {
	it('renders nothing when the article has a single heading', async () => {
		mountToc({ headings: [{ id: 'alpha', text: 'Alpha', depth: 2 }] });
		await settle();

		expect(document.querySelector('[data-slot="toc"]')).toBeNull();
	});

	it('renders the rail with links and the active heading', async () => {
		mountToc();
		await settle();

		expect(document.querySelector('[data-slot="toc-rail"]')).not.toBeNull();
		const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-toc-id]')];
		expect(links.map((link) => link.getAttribute('href'))).toEqual(['#alpha', '#beta', '#gamma']);
		expect(links[0].getAttribute('title')).toBe('Alpha');
		expect(document.querySelector('[aria-current="location"]')?.getAttribute('data-toc-id')).toBe(
			'alpha'
		);
	});

	it('shows the reading progress at the top of the TOC and follows the scroll', async () => {
		mountToc();
		await settle();

		const progress = document.querySelector('[data-slot="toc-progress"]');
		expect(progress?.getAttribute('role')).toBe('progressbar');
		expect(progress?.getAttribute('aria-valuenow')).toBe('0');
		expect(progress?.textContent?.trim()).toBe('0%');

		bodyTop = -1000;
		window.dispatchEvent(new Event('scroll'));
		await settle();

		expect(Number(progress?.getAttribute('aria-valuenow'))).toBeGreaterThan(0);
	});

	it('follows the reading line and expands the active branch', async () => {
		mountToc();
		await settle();

		tops.set('alpha', -500);
		tops.set('beta', 50);
		window.dispatchEvent(new Event('scroll'));
		await settle();

		expect(document.querySelector('[aria-current="location"]')?.getAttribute('data-toc-id')).toBe(
			'beta'
		);
		const toggle = document.querySelector<HTMLButtonElement>('[data-toc-id="alpha"] ~ button');
		expect(toggle?.getAttribute('aria-expanded')).toBe('true');
	});

	it('collapses a group accordion-style', async () => {
		mountToc();
		await settle();

		const toggle = document.querySelector<HTMLButtonElement>('[data-toc-id="alpha"] ~ button')!;
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		toggle.click();
		await settle();

		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		const panel = document.getElementById(toggle.getAttribute('aria-controls')!);
		expect(panel?.hasAttribute('inert')).toBe(true);
	});
});

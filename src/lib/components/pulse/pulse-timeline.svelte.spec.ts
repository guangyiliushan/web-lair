import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount } from 'svelte';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import { buildPulseModel } from '$lib/utils/pulse';
import PulseTimeline from './pulse-timeline.svelte';

/**
 * Homepage "recent" block: the list carries the content and every rail dot
 * opens that week's publications, so both contracts are pinned here.
 */

overwriteGetLocale(() => 'zh-cn');

const NOW = new Date('2026-12-02T12:00:00.000Z');
const day = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() - days * day);

const cleanups: Array<() => void> = [];

function sampleModel() {
	return buildPulseModel(
		[
			{ kind: 'post', lang: 'en', slug: 'five', title: 'Five', publishedAt: at(1) },
			{ kind: 'post', lang: 'en', slug: 'four', title: 'Four', publishedAt: at(2) },
			{ kind: 'post', lang: 'en', slug: 'three', title: 'Three', publishedAt: at(3) },
			{ kind: 'post', lang: 'en', slug: 'two', title: 'Two', publishedAt: at(4) },
			{ kind: 'note', lang: 'en', slug: 'one', title: 'One', publishedAt: at(5) }
		],
		{ locale: 'en', now: NOW }
	);
}

function render(model: ReturnType<typeof buildPulseModel>) {
	const host = document.createElement('div');
	document.body.appendChild(host);
	const instance = mount(PulseTimeline, { target: host, props: { model } });
	cleanups.push(() => {
		unmount(instance);
		host.remove();
	});
	return host;
}

afterEach(() => {
	while (cleanups.length > 0) cleanups.pop()!();
});

describe('homepage recent block', () => {
	it('lists the four newest entries with locale-prefixed links', () => {
		const host = render(sampleModel());
		const rows = [...host.querySelectorAll('a.group')];

		expect(host.querySelector('h2')?.textContent).toBe('最近');
		expect(rows).toHaveLength(4);
		expect(rows.map((row) => row.getAttribute('href'))).toEqual([
			'/en/posts/five',
			'/en/posts/four',
			'/en/posts/three',
			'/en/posts/two'
		]);
		expect(rows[0]?.textContent).toContain('Five');
		// Locale- and timezone-shaped date, not one frozen label.
		expect(rows[0]?.textContent).toMatch(/\d{1,2}·\d{1,2}/);
		expect(host.querySelector('svg[role="img"]')?.getAttribute('aria-label')).toBe(
			'过去一年的发布节奏'
		);
	});

	it('opens the week list from the rail dot', async () => {
		const host = render(sampleModel());
		const dot = host.querySelector<HTMLButtonElement>('button.recent-dot');

		expect(dot).not.toBeNull();
		expect(dot?.getAttribute('aria-label')).toContain('Five');
		dot!.focus();
		await new Promise((resolve) => setTimeout(resolve, 0));

		const pop = host.querySelector('.recent-pop');
		expect(pop).not.toBeNull();
		const links = [...pop!.querySelectorAll('a')];
		expect(links).toHaveLength(5);
		expect(links[0]?.getAttribute('href')).toBe('/en/posts/five');
		expect(links.at(-1)?.getAttribute('href')).toBe('/en/notes/one');
	});

	it('caps a busy week card and links the rest to the timeline', async () => {
		const model = buildPulseModel(
			Array.from({ length: 7 }, (_, index) => ({
				kind: 'post' as const,
				lang: 'en',
				slug: `p${index}`,
				title: `P${index}`,
				publishedAt: at(index / 10)
			})),
			{ locale: 'en', now: NOW }
		);
		const host = render(model);
		host.querySelector<HTMLButtonElement>('button.recent-dot')!.focus();
		await new Promise((resolve) => setTimeout(resolve, 0));

		const pop = host.querySelector('.recent-pop');
		expect(pop).not.toBeNull();
		expect(pop!.querySelectorAll('a:not(.recent-pop-more)')).toHaveLength(5);
		const more = pop!.querySelector('.recent-pop-more');
		expect(more?.getAttribute('href')).toBe('/zh-cn/timeline');
		expect(more?.textContent).toContain('还有 2 篇');
	});

	it('shows the empty copy and no rail dot when nothing published', () => {
		const host = render(buildPulseModel([], { locale: 'en', now: NOW }));

		expect(host.querySelectorAll('a.group')).toHaveLength(0);
		expect(host.querySelector('button.recent-dot')).toBeNull();
		expect(host.textContent).toContain('这里还什么都没有。');
	});
});

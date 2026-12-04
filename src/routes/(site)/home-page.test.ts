import { beforeEach, describe, expect, it, vi } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';

/**
 * Homepage read path: `home_hero` resolves through the locale → site default →
 * built-in chain, `{name}`/`{label}` render as text, and owner identity plus
 * social links come from the layout (`parent()`) instead of a second profile read.
 */
const { state } = vi.hoisted(() => ({
	state: {
		home: {
			title: {} as Record<string, string>,
			subtitlePrefix: {},
			subtitleHighlight: {},
			description: {},
			welcome: {},
			updatedAt: null as Date | null,
			updatedBy: null as string | null
		},
		siteDefaultLang: 'en',
		pulseEntries: [] as Array<{
			kind: 'post' | 'note';
			lang: string;
			locked?: boolean;
			publishedAt: Date;
			slug: string;
			title: string;
		}>
	}
}));

vi.mock('$lib/server/config/options-registry', () => ({
	getOption: vi.fn(async () => state.siteDefaultLang),
	OPTION_LANGS: ['en', 'zh-cn', 'ja']
}));
vi.mock('$lib/server/services/owner-profile', () => ({
	loadHomeHero: vi.fn(async () => state.home)
}));
vi.mock('$lib/server/services/pulse', () => ({
	loadPulseEntries: vi.fn(async () => state.pulseEntries)
}));

import { load } from './+page.server';

overwriteGetLocale(() => 'en');

function parent(overrides: { name?: string; label?: string | null } = {}) {
	return async () => ({
		siteOwner: {
			name: overrides.name ?? 'guangyiliushan',
			avatar: '',
			headerLabel: overrides.label ?? null
		},
		ownerLinks: [{ platform: 'github', href: 'https://github.com/guang' }]
	});
}

async function run(overrides?: { name?: string; label?: string | null }) {
	return (await load({ parent: parent(overrides) } as never)) as {
		owner: { name: string };
		ownerLinks: { platform: string }[];
		hero: Record<string, string>;
		heroLocale: string;
		pulse: {
			dots: Array<{ entries: Array<{ slug: string }>; count: number }>;
		};
	};
}

describe('homepage hero read', () => {
	beforeEach(() => {
		state.home = {
			title: {},
			subtitlePrefix: {},
			subtitleHighlight: {},
			description: {},
			welcome: {},
			updatedAt: null,
			updatedBy: null
		};
		state.siteDefaultLang = 'en';
		overwriteGetLocale(() => 'en');
		state.pulseEntries = [];
	});

	it('renders the parameterized default title with the current owner name', async () => {
		const data = await run({ name: 'mikoto' });
		expect(data.hero.title).toBe("Hi, I'm mikoto 👋");
		expect(data.heroLocale).toBe('en');
	});

	it('re-renders the default title when the owner name changes', async () => {
		const first = await run({ name: 'guangyiliushan' });
		const second = await run({ name: 'luna' });
		expect(first.hero.title).toBe("Hi, I'm guangyiliushan 👋");
		expect(second.hero.title).toBe("Hi, I'm luna 👋");
	});

	it('prefers a locale override and renders {name}/{label} as text', async () => {
		state.home.title = { 'zh-cn': '你好 {name}（{label}）' };
		overwriteGetLocale(() => 'zh-cn');

		const data = await run({ name: 'mikoto', label: 'shan' });

		expect(data.heroLocale).toBe('zh-cn');
		expect(data.hero.title).toBe('你好 mikoto（shan）');
	});

	it('falls back to a site-default-language override', async () => {
		state.siteDefaultLang = 'zh-cn';
		state.home.description = { 'zh-cn': '站点默认描述' };
		overwriteGetLocale(() => 'en');

		const data = await run();

		expect(data.hero.description).toBe('站点默认描述');
	});

	it('passes the owner social links through without a second profile read', async () => {
		const data = await run();
		expect(data.ownerLinks).toEqual([{ platform: 'github', href: 'https://github.com/guang' }]);
	});

	it('builds the pulse model from the loader entries', async () => {
		state.pulseEntries = [
			{
				kind: 'post',
				lang: 'en',
				slug: 'pulse-post',
				title: 'Pulse post',
				publishedAt: new Date(Date.now() - 60_000),
				locked: false
			}
		];

		const data = await run();

		expect(data.pulse.dots).toHaveLength(1);
		expect(data.pulse.dots[0]?.count).toBe(1);
		expect(data.pulse.dots[0]?.entries[0]?.slug).toBe('pulse-post');
	});
});

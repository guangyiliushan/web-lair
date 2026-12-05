import { beforeEach, describe, expect, it, vi } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';

// The copy resolves from the catalog at call time; pin the locale so the
// assertions stay in sync with the zh-cn catalog (same convention as
// maintenance-form-utils.test.ts).
overwriteGetLocale(() => 'zh-cn');

/**
 * Unit tests for the options registry: defaults, validation on both
 * paths, unknown-key rejection and the defensive default clone. The db module
 * is mocked; the options table object is real so the fake executor can verify
 * the target table.
 */
const { dbMock, state, pgTz } = vi.hoisted(() => ({
	dbMock: {} as Record<string, unknown>,
	state: {
		selectRows: [] as unknown[][],
		insertCalls: [] as { values: unknown; conflict: Record<string, unknown> }[]
	},
	pgTz: { isPgAcceptableTimeZone: vi.fn(async () => true) }
}));

vi.mock('$lib/server/db', () => ({ db: dbMock }));
// The site.timezone write consults pg_timezone_names.
vi.mock('$lib/server/pg-timezone', () => ({
	isPgAcceptableTimeZone: pgTz.isPgAcceptableTimeZone
}));

import { options } from '$lib/server/db/config';
import { getOption, optionKeys, setOption } from './options-registry';

function makeChain(result: unknown[]) {
	const self: unknown = new Proxy(
		{},
		{
			get(_target, prop) {
				if (prop === 'then') {
					return (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
				}
				return () => self;
			}
		}
	);
	return self;
}

describe('options registry', () => {
	beforeEach(() => {
		state.selectRows = [];
		state.insertCalls = [];
		pgTz.isPgAcceptableTimeZone.mockReset();
		pgTz.isPgAcceptableTimeZone.mockResolvedValue(true);
		Object.assign(dbMock, {
			select: vi.fn(() => makeChain(state.selectRows.shift() ?? [])),
			insert: vi.fn((table: unknown) => ({
				values: (values: unknown) => ({
					onConflictDoUpdate: async (conflict: Record<string, unknown>) => {
						if (table !== options) throw new Error('unexpected insert table');
						state.insertCalls.push({ values, conflict });
					}
				})
			}))
		});
	});

	it('ships exactly the planned keys (storage: media.purge + provider control plane; links: friends.* / site.info; micro: ai.translation; projects: projects.sync_targets; realtime: presence.*; notifications.preferences)', () => {
		expect([...optionKeys].sort()).toEqual(
			[
				'ai.assignments',
				'ai.budget',
				'ai.chat',
				'ai.crawl',
				'ai.pricing',
				'ai.styleGuide',
				'ai.summary',
				'ai.translation',
				'comments.enabled',
				'comments.moderation',
				'comments.privacy',
				'content.license',
				'friends.apply',
				'friends.checks',
				'friends.policy',
				'media.purge',
				'notes.gate',
				'notifications.preferences',
				'payments.enabled',
				'presence.enabled',
				'presence.readerDots',
				'presence.readerView',
				'projects.sync_targets',
				'site.default_lang',
				'site.icon',
				'site.info',
				'site.languages',
				'site.legal',
				'site.ownerStatus',
				'site.timezone',
				'storage.active',
				'storage.migration',
				'storage.provider',
				'storage.status',
				'translations.retention'
			].sort()
		);
	});

	it('falls back to defaults when no row exists (§3.3 ledger values)', async () => {
		state.selectRows = [[], [], [], [], [], []];
		await expect(getOption('site.default_lang')).resolves.toBe('en');
		await expect(getOption('site.timezone')).resolves.toBe('UTC');
		await expect(getOption('site.legal')).resolves.toMatchObject({
			enabled: true,
			preset: 'global',
			links: {
				terms: { enabled: true, href: '/terms' },
				privacy: { enabled: true, href: '/privacy' },
				cookies: { enabled: true, href: '/cookies' },
				imprint: { enabled: false, href: '/imprint' }
			}
		});
		await expect(getOption('site.languages')).resolves.toEqual({
			enabled: ['en', 'zh-cn', 'ja']
		});
		// The shipped defaults are part of the contract (comments
		// open by default; privacy collection off until the owner opts in).
		await expect(getOption('comments.enabled')).resolves.toBe(true);
		await expect(getOption('comments.privacy')).resolves.toMatchObject({
			enabled: false,
			collectCountry: false,
			showCountry: false,
			retentionDays: 90,
			blockedCidrs: []
		});
		await expect(getOption('comments.moderation')).resolves.toMatchObject({
			enabled: false,
			shadowMode: true,
			linkThreshold: 2,
			firstCommentHold: true,
			thresholds: { allow: 0.9, block: 0.95 }
		});
		await expect(getOption('media.purge')).resolves.toEqual({
			pendingDays: 7,
			detachedDays: 30
		});
		// Realtime presence (review gate): readerDots is the privacy-facing
		// default — it must stay OFF for readers out of the box.
		await expect(getOption('presence.enabled')).resolves.toBe(true);
		await expect(getOption('presence.readerView')).resolves.toBe(true);
		await expect(getOption('presence.readerDots')).resolves.toBe(false);
	});

	it('returns a valid stored value as-is', async () => {
		state.selectRows = [[{ value: 'zh-cn' }]];
		await expect(getOption('site.default_lang')).resolves.toBe('zh-cn');
	});

	it('ships the micro line ai.translation key with the documented defaults', async () => {
		state.selectRows = [[]];
		await expect(getOption('ai.translation')).resolves.toEqual({
			minChars: 300,
			notesAuto: true,
			defaultMode: 'review'
		});
	});

	it('rejects non-positive or fractional ai.translation thresholds', async () => {
		await expect(
			setOption('ai.translation', { minChars: 0, notesAuto: true, defaultMode: 'review' })
		).rejects.toThrow();
		await expect(
			setOption('ai.translation', { minChars: 12.5, notesAuto: true, defaultMode: 'review' })
		).rejects.toThrow();
		// notesAuto is required (omitting it must not fall through as undefined).
		await expect(setOption('ai.translation', { minChars: 300 } as never)).rejects.toThrow();
		expect(state.insertCalls).toHaveLength(0);
	});

	it('accepts and persists a valid ai.translation write (positive control)', async () => {
		state.selectRows = [];
		await setOption('ai.translation', { minChars: 450, notesAuto: false, defaultMode: 'review' });
		expect(state.insertCalls).toHaveLength(1);
		expect(state.insertCalls[0].values).toEqual({
			name: 'ai.translation',
			value: { minChars: 450, notesAuto: false, defaultMode: 'review' }
		});
	});

	it('falls back to the default (with a warning) on a corrupt stored value', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		state.selectRows = [[{ value: 'fr' }]];
		await expect(getOption('site.default_lang')).resolves.toBe('en');
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it('hands out fresh default copies (mutation-safe)', async () => {
		state.selectRows = [[], []];
		const first = await getOption('comments.moderation');
		first.keywords.push('mutated');
		const second = await getOption('comments.moderation');
		expect(second.keywords).toEqual([]);
	});

	it('rejects unknown keys on read and write', async () => {
		await expect(getOption('nope.option' as never)).rejects.toThrow(/Unknown option key/);
		await expect(setOption('nope.option' as never, 'x' as never)).rejects.toThrow(
			/Unknown option key/
		);
		expect(state.insertCalls).toHaveLength(0);
	});

	it('rejects invalid values before touching the database', async () => {
		await expect(setOption('site.default_lang', 'fr' as never)).rejects.toThrow();
		await expect(setOption('comments.moderation', { enabled: true } as never)).rejects.toThrow();
		expect(state.insertCalls).toHaveLength(0);
	});

	it('rejects non-positive or fractional media.purge TTLs', async () => {
		await expect(setOption('media.purge', { pendingDays: -1, detachedDays: 30 })).rejects.toThrow();
		await expect(setOption('media.purge', { pendingDays: 0, detachedDays: 30 })).rejects.toThrow();
		await expect(setOption('media.purge', { pendingDays: 7, detachedDays: 0 })).rejects.toThrow();
		await expect(
			setOption('media.purge', { pendingDays: 7.5, detachedDays: 30 })
		).rejects.toThrow();
		expect(state.insertCalls).toHaveLength(0);
	});

	it('accepts and persists a valid media.purge write (positive control)', async () => {
		state.selectRows = [];
		await setOption('media.purge', { pendingDays: 14, detachedDays: 60 });
		expect(state.insertCalls).toHaveLength(1);
		expect(state.insertCalls[0].values).toEqual({
			name: 'media.purge',
			value: { pendingDays: 14, detachedDays: 60 }
		});
	});

	it('enforces the allow < block ordering on thresholds', async () => {
		await expect(
			setOption('comments.moderation', {
				enabled: true,
				shadowMode: true,
				keywords: [],
				regexes: [],
				linkThreshold: 2,
				firstCommentHold: true,
				trustedUsers: [],
				thresholds: { allow: 0.99, block: 0.5 }
			})
		).rejects.toThrow(/放行阈值需小于拦截阈值/);
		expect(state.insertCalls).toHaveLength(0);
	});

	it('upserts a validated value keyed by name', async () => {
		await setOption('site.default_lang', 'ja');
		expect(state.insertCalls).toHaveLength(1);
		const [call] = state.insertCalls;
		expect(call.values).toEqual({ name: 'site.default_lang', value: 'ja' });
		expect(call.conflict.target).toBe(options.name);
		expect(call.conflict.set).toEqual({ value: 'ja' });
	});

	it('normalizes unknown fields away on write (schema strip)', async () => {
		await setOption('ai.styleGuide', { text: 'tone: dry', bogus: 1 } as never);
		expect(state.insertCalls[0].values).toEqual({
			name: 'ai.styleGuide',
			value: { text: 'tone: dry' }
		});
	});

	it('validates site.timezone as an IANA zone (default UTC)', async () => {
		await expect(setOption('site.timezone', 'Asia/Taipei')).resolves.toBeUndefined();
		expect(state.insertCalls[0].values).toEqual({
			name: 'site.timezone',
			value: 'Asia/Taipei'
		});
		// The write also consults the PostgreSQL zone set.
		expect(pgTz.isPgAcceptableTimeZone).toHaveBeenCalledWith('Asia/Taipei', undefined);
		await expect(setOption('site.timezone', 'Not/AZone' as never)).rejects.toThrow(
			/无效的 IANA 时区名/
		);
		await expect(setOption('site.timezone', ' Asia/Taipei ' as never)).rejects.toThrow();
		expect(state.insertCalls).toHaveLength(1);
	});

	it('rejects a zone Intl accepts but PostgreSQL rejects', async () => {
		// 'Japan' passes the ICU probe (real-PG probe: AT TIME ZONE rejects it).
		pgTz.isPgAcceptableTimeZone.mockResolvedValueOnce(false);
		await expect(setOption('site.timezone', 'Japan')).rejects.toThrow(/不被 PostgreSQL 接受/);
		expect(state.insertCalls).toHaveLength(0);
	});

	it('does not consult pg_timezone_names for other keys', async () => {
		await setOption('site.default_lang', 'ja');
		expect(pgTz.isPgAcceptableTimeZone).not.toHaveBeenCalled();
	});

	it('ships the links friends / site.info keys with the documented defaults', async () => {
		state.selectRows = [[], [], [], []];
		await expect(getOption('friends.apply')).resolves.toEqual({
			enabled: true,
			allowSubPath: false
		});
		await expect(getOption('friends.checks')).resolves.toEqual({
			enabled: true,
			cadenceHours: 24,
			failStreak: 3,
			backlinkStreak: 2,
			graceDays: 30,
			timeoutMs: 10000,
			concurrency: 2
		});
		const policy = await getOption('friends.policy');
		expect(policy.blockedHostSuffixes).toHaveLength(19);
		expect(policy.blockedHostSuffixes[0]).toBe('github.io');
		expect(policy.blockedHostSuffixes[18]).toBe('firebaseapp.com');
		expect(policy.blockedTlds).toEqual(['.tk', '.ml', '.cf', '.ga', '.gq']);
		expect(policy.acceptedBacklinkHosts).toEqual([]);
		expect(policy.publicBannedList).toBe(true);
		await expect(getOption('site.info')).resolves.toEqual({
			name: 'Web Lair',
			description: '',
			avatar: ''
		});
	});

	it('ships the activity ticket default (site.owner retired)', async () => {
		await expect(getOption('site.ownerStatus')).resolves.toEqual({
			enabled: true,
			kind: 'coding',
			detail: 'VS Code',
			iconUrl: '',
			href: ''
		});
	});

	it('rejects an unknown activity kind before touching the database', async () => {
		await expect(
			setOption('site.ownerStatus', {
				enabled: true,
				kind: 'dancing',
				detail: 'VS Code',
				iconUrl: '',
				href: ''
			} as never)
		).rejects.toThrow();
		expect(state.insertCalls).toHaveLength(0);
	});

	it('rejects zero or too-small friends.checks knobs before touching the database', async () => {
		await expect(
			setOption('friends.checks', {
				enabled: true,
				cadenceHours: 0,
				failStreak: 3,
				backlinkStreak: 2,
				graceDays: 30,
				timeoutMs: 10000,
				concurrency: 2
			})
		).rejects.toThrow();
		await expect(
			setOption('friends.checks', {
				enabled: true,
				cadenceHours: 24,
				failStreak: 3,
				backlinkStreak: 2,
				graceDays: 30,
				timeoutMs: 500,
				concurrency: 2
			})
		).rejects.toThrow();
		await expect(
			setOption('friends.checks', {
				enabled: true,
				cadenceHours: 24,
				failStreak: 0,
				backlinkStreak: 2,
				graceDays: 30,
				timeoutMs: 10000,
				concurrency: 2
			})
		).rejects.toThrow();
		await expect(
			setOption('friends.checks', {
				enabled: true,
				cadenceHours: 24,
				failStreak: 3,
				backlinkStreak: 2,
				graceDays: 0,
				timeoutMs: 10000,
				concurrency: 2
			})
		).rejects.toThrow();
		await expect(
			setOption('friends.checks', {
				enabled: true,
				cadenceHours: 24,
				failStreak: 3,
				backlinkStreak: 2,
				graceDays: 30,
				timeoutMs: 10000,
				concurrency: 0
			})
		).rejects.toThrow();
		expect(state.insertCalls).toHaveLength(0);
	});

	it('accepts a valid friends.checks write (positive control)', async () => {
		await setOption('friends.checks', {
			enabled: false,
			cadenceHours: 48,
			failStreak: 4,
			backlinkStreak: 3,
			graceDays: 14,
			timeoutMs: 15000,
			concurrency: 1
		});
		expect(state.insertCalls).toHaveLength(1);
		expect(state.insertCalls[0].values).toEqual({
			name: 'friends.checks',
			value: {
				enabled: false,
				cadenceHours: 48,
				failStreak: 4,
				backlinkStreak: 3,
				graceDays: 14,
				timeoutMs: 15000,
				concurrency: 1
			}
		});
	});

	it('ships the projects sync_targets key with an empty default', async () => {
		state.selectRows = [[]];
		await expect(getOption('projects.sync_targets')).resolves.toEqual([]);
	});

	it('rejects off-platform, blank or duplicate sync targets before touching the database', async () => {
		await expect(
			setOption('projects.sync_targets', [{ provider: 'site', account: 'x' }] as never)
		).rejects.toThrow();
		await expect(
			setOption('projects.sync_targets', [{ provider: 'github', account: '   ' }])
		).rejects.toThrow(/账号不能为空/);
		await expect(
			setOption('projects.sync_targets', [
				{ provider: 'github', account: 'guang' },
				{ provider: 'github', account: 'guang' }
			])
		).rejects.toThrow(/同一平台账号不能重复/);
		// Case variants share one platform bucket (review: the refresh
		// breaker lowercases accounts, so the editor must too).
		await expect(
			setOption('projects.sync_targets', [
				{ provider: 'github', account: 'guang' },
				{ provider: 'github', account: 'Guang' }
			])
		).rejects.toThrow(/同一平台账号不能重复/);
		// trim interacts with dedupe: whitespace variants of the same pair
		// are duplicates too (the refine sees the trimmed values).
		await expect(
			setOption('projects.sync_targets', [
				{ provider: 'github', account: ' guang ' },
				{ provider: 'github', account: 'guang' }
			])
		).rejects.toThrow(/同一平台账号不能重复/);
		expect(state.insertCalls).toHaveLength(0);
	});

	it('accepts sync targets, trimming accounts and keeping cross-provider entries', async () => {
		await setOption('projects.sync_targets', [
			{ provider: 'github', account: ' guang ' },
			{ provider: 'gitlab', account: 'guang' }
		]);
		expect(state.insertCalls).toHaveLength(1);
		expect(state.insertCalls[0].values).toEqual({
			name: 'projects.sync_targets',
			value: [
				{ provider: 'github', account: 'guang' },
				{ provider: 'gitlab', account: 'guang' }
			]
		});
	});

	it('ships the site.icon key with the bundled-icon fallback (S3)', async () => {
		state.selectRows = [[]];
		await expect(getOption('site.icon')).resolves.toEqual({ url: '', version: 0 });
	});

	it('enforces the site.info name/description bounds and the avatar scheme', async () => {
		await expect(setOption('site.info', { name: '', description: '', avatar: '' })).rejects.toThrow(
			/站点名称不能为空/
		);
		await expect(
			setOption('site.info', { name: '   ', description: '', avatar: '' })
		).rejects.toThrow(/站点名称不能为空/);
		await expect(
			setOption('site.info', { name: 'x'.repeat(81), description: '', avatar: '' })
		).rejects.toThrow(/80/);
		await expect(
			setOption('site.info', { name: 'Site', description: 'a'.repeat(301), avatar: '' })
		).rejects.toThrow(/300/);
		await expect(
			setOption('site.info', { name: 'Site', description: 'two\nlines', avatar: '' })
		).rejects.toThrow(/单行/);
		await expect(
			setOption('site.info', { name: 'Site', description: '', avatar: 'http://example.com/a.png' })
		).rejects.toThrow(/https/);
		// The friend-card avatar is https-only; `/i/` is the favicon's allowance.
		await expect(
			setOption('site.info', { name: 'Site', description: '', avatar: '/i/a.png' })
		).rejects.toThrow(/https/);
		await expect(
			setOption('site.info', { name: 'Site', description: '', avatar: 'javascript:alert(1)' })
		).rejects.toThrow(/https/);
		// URLs are bounded like every other stored string (2048, ASVS-style).
		await expect(
			setOption('site.info', {
				name: 'Site',
				description: '',
				avatar: `https://x/${'a'.repeat(2048)}`
			})
		).rejects.toThrow(/2048/);
		expect(state.insertCalls).toHaveLength(0);

		await setOption('site.info', {
			name: '  Web Lair  ',
			description: ' A short blurb. ',
			avatar: 'https://cdn.example/a.png'
		});
		expect(state.insertCalls[0].values).toEqual({
			name: 'site.info',
			value: {
				name: 'Web Lair',
				description: 'A short blurb.',
				avatar: 'https://cdn.example/a.png'
			}
		});
	});

	it('accepts a 80-char name and a 300-char single-line description (positive bounds)', async () => {
		await setOption('site.info', {
			name: 'n'.repeat(80),
			description: 'd'.repeat(300),
			avatar: ''
		});
		expect(state.insertCalls).toHaveLength(1);
	});

	it('stores site.icon only as https or same-origin /i/ with an integer version', async () => {
		for (const url of [
			'http://example.com/a.ico',
			'javascript:alert(1)',
			'data:image/svg+xml;base64,AAAA'
		]) {
			await expect(setOption('site.icon', { url, version: 1 })).rejects.toThrow(/图标/);
		}
		await expect(setOption('site.icon', { url: '/i/a.ico', version: -1 })).rejects.toThrow();
		await expect(setOption('site.icon', { url: '/i/a.ico', version: 1.5 })).rejects.toThrow();
		await expect(
			setOption('site.icon', { url: `https://x/${'a'.repeat(2048)}`, version: 1 })
		).rejects.toThrow(/2048/);
		expect(state.insertCalls).toHaveLength(0);

		await setOption('site.icon', { url: 'https://cdn.example/favicon.svg', version: 2 });
		expect(state.insertCalls[0].values).toEqual({
			name: 'site.icon',
			value: { url: 'https://cdn.example/favicon.svg', version: 2 }
		});
		await setOption('site.icon', { url: '/i/favicon.ico', version: 3 });
		expect(state.insertCalls[1].values).toEqual({
			name: 'site.icon',
			value: { url: '/i/favicon.ico', version: 3 }
		});
	});

	it('rejects empty or duplicate site.languages and stores the canonical order', async () => {
		await expect(setOption('site.languages', { enabled: [] })).rejects.toThrow(/至少保留一种语言/);
		await expect(setOption('site.languages', { enabled: ['en', 'en'] })).rejects.toThrow(
			/同一语言只能启用一次/
		);
		await expect(setOption('site.languages', { enabled: ['fr'] as never })).rejects.toThrow();
		expect(state.insertCalls).toHaveLength(0);

		// Enabled languages are stored in the catalog order (en, zh-cn, ja)
		// regardless of the checkbox order the browser posts.
		await setOption('site.languages', { enabled: ['ja', 'en'] });
		expect(state.insertCalls[0].values).toEqual({
			name: 'site.languages',
			value: { enabled: ['en', 'ja'] }
		});
	});
});

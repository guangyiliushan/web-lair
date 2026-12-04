import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

/**
 * The timeline page: the stream merges visible posts and notes of the locale
 * (newest first; notes carry their lock marker), `?type=post` / `?type=note`
 * filter it, and unknown params (e.g. `memory`) fall back to the full stream. WHERE
 * clauses are inspected through drizzle's own dialect so the locale filter and the
 * visibility predicates have teeth.
 */
const { dbMock, state } = vi.hoisted(() => ({
	dbMock: {} as Record<string, unknown>,
	state: { selectResults: [] as unknown[][], whereArgs: [] as unknown[] }
}));

vi.mock('$lib/server/db', () => ({ db: dbMock }));
vi.mock('$lib/paraglide/runtime', () => ({
	getLocale: () => 'en',
	locales: ['en', 'zh-cn', 'ja']
}));
vi.mock('$lib/server/config/options-registry', () => ({
	getOption: vi.fn(async () => 'UTC')
}));

import { load } from './+page.server';

function makeChain(result: unknown[]) {
	const self: unknown = new Proxy(
		{},
		{
			get(_target, prop) {
				if (prop === 'then') {
					return (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
				}
				return (...args: unknown[]) => {
					if (prop === 'where') state.whereArgs.push(args[0]);
					return self;
				};
			}
		}
	);
	return self;
}

const dialect = new PgDialect();

function makeEvent(type?: string) {
	return { url: new URL(`http://localhost/en/timeline${type ? `?type=${type}` : ''}`) } as never;
}

describe('timeline page', () => {
	beforeEach(() => {
		state.selectResults = [[]];
		state.whereArgs = [];
		Object.assign(dbMock, {
			select: vi.fn(() => makeChain(state.selectResults.shift() ?? []))
		});
	});

	it('merges visible posts and notes, newest first', async () => {
		state.selectResults = [
			[{ slug: 'p1', title: 'One', publishedAt: new Date(2026, 0, 15, 12) }],
			[
				{
					id: 'n1',
					slug: 'trip',
					title: 'Trip',
					publishedAt: new Date(2026, 1, 1, 12),
					tz: null,
					passwordHash: '$argon2id$stub'
				}
			]
		];

		const data = (await load(makeEvent())) as {
			type: string;
			totalCount: number;
			years: {
				year: number;
				count: number;
				months: { month: number; label: string; items: { slug: string; date: string }[] }[];
			}[];
		};

		expect(data.type).toBe('all');
		expect(data.totalCount).toBe(2);
		expect(data.years).toMatchObject([
			{
				year: 2026,
				count: 2,
				months: [
					{
						month: 2,
						label: 'February',
						items: [
							{
								slug: 'trip',
								date: 'February 1, 2026',
								day: '01',
								dateTime: '2026-02-01'
							}
						]
					},
					{
						month: 1,
						label: 'January',
						items: [
							{
								slug: 'p1',
								date: 'January 15, 2026',
								day: '15',
								dateTime: '2026-01-15'
							}
						]
					}
				]
			}
		]);

		const { sql, params } = dialect.sqlToQuery(state.whereArgs[0] as never);
		expect(sql).toContain('"posts"."lang"');
		expect(sql).toContain('"posts"."status"');
		expect(params).toEqual(expect.arrayContaining(['en', 'published', 'scheduled']));

		const notesSql = dialect.sqlToQuery(state.whereArgs[1] as never).sql;
		expect(notesSql).toContain('"notes"."lang"');
		expect(notesSql).toContain('"notes"."status"');
	});

	it('streams the post stream for ?type=post', async () => {
		state.selectResults = [[{ slug: 'p1', title: 'One', publishedAt: new Date(2026, 0, 15, 12) }]];

		const data = (await load(makeEvent('post'))) as {
			type: string;
			totalCount: number;
			years: {
				year: number;
				count: number;
				months: { items: { kind: string; slug: string }[] }[];
			}[];
		};

		expect(data.type).toBe('post');
		expect(data.totalCount).toBe(1);
		expect(data.years[0].year).toBe(2026);
		expect(data.years[0].count).toBe(1);
		expect(data.years[0].months[0].items.map(({ kind, slug }) => ({ kind, slug }))).toEqual([
			{ kind: 'post', slug: 'p1' }
		]);
		expect(dbMock.select).toHaveBeenCalledTimes(1);
	});

	it('streams notes for ?type=note (lock marker carried)', async () => {
		state.selectResults = [
			[
				{
					id: 'n1',
					slug: 'trip',
					title: 'Trip',
					publishedAt: new Date(2026, 1, 1, 12),
					tz: null,
					passwordHash: '$argon2id$stub'
				}
			]
		];

		const data = (await load(makeEvent('note'))) as {
			type: string;
			totalCount: number;
			years: {
				year: number;
				months: { items: { kind: string; slug: string; locked: boolean }[] }[];
			}[];
		};

		expect(data.type).toBe('note');
		expect(data.totalCount).toBe(1);
		expect(data.years[0].months[0].items[0]).toMatchObject({
			kind: 'note',
			slug: 'trip',
			title: 'Trip',
			date: 'February 1, 2026',
			locked: true
		});
		expect(dbMock.select).toHaveBeenCalledTimes(1);

		const notesSql = dialect.sqlToQuery(state.whereArgs[0] as never).sql;
		expect(notesSql).toContain('"notes"."status"');
	});

	it('treats unknown params (memory etc.) as the full stream', async () => {
		state.selectResults = [[], []];

		const data = (await load(makeEvent('memory'))) as { type: string };

		expect(data.type).toBe('all');
		expect(dbMock.select).toHaveBeenCalledTimes(2);
	});

	it('orders equal timestamps deterministically (notes before posts)', async () => {
		const at = new Date(2026, 0, 15, 12);
		state.selectResults = [
			[{ slug: 'p2', title: 'Post P', publishedAt: at }],
			[{ id: 'n1', slug: 'p1', title: 'Note P', publishedAt: at, tz: null, passwordHash: null }]
		];

		const data = (await load(makeEvent())) as {
			years: { months: { items: { title: string }[] }[] }[];
		};

		// Tie-break chain: time desc, then kind ('note' < 'post'), then slug.
		expect(data.years[0].months[0].items.map((item) => item.title)).toEqual(['Note P', 'Post P']);
	});

	it('groups notes by their display timezone across year boundaries', async () => {
		state.selectResults = [
			[
				{
					id: 'tokyo',
					slug: 'tokyo',
					title: 'Tokyo',
					publishedAt: new Date('2025-12-31T16:30:00Z'),
					tz: 'Asia/Tokyo',
					passwordHash: null
				},
				{
					id: 'los-angeles',
					slug: 'los-angeles',
					title: 'Los Angeles',
					publishedAt: new Date('2025-12-31T16:30:00Z'),
					tz: 'America/Los_Angeles',
					passwordHash: null
				}
			]
		];

		const data = (await load(makeEvent('note'))) as {
			totalCount: number;
			years: {
				year: number;
				months: {
					month: number;
					items: { slug: string; date: string; day: string; dateTime: string }[];
				}[];
			}[];
		};

		expect(data.totalCount).toBe(2);
		expect(data.years).toMatchObject([
			{
				year: 2026,
				months: [
					{
						month: 1,
						items: [
							{
								slug: 'tokyo',
								date: 'January 1, 2026',
								day: '01',
								dateTime: '2026-01-01'
							}
						]
					}
				]
			},
			{
				year: 2025,
				months: [
					{
						month: 12,
						items: [
							{
								slug: 'los-angeles',
								date: 'December 31, 2025',
								day: '31',
								dateTime: '2025-12-31'
							}
						]
					}
				]
			}
		]);
	});
});

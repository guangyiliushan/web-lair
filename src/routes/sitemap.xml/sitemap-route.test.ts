import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

/**
 * `/sitemap.xml`: home + visible posts per language, per-group alternates,
 * `lastmod` only from `updated_at`, stable `(lang, slug)` ordering, locale
 * whitelisting, the body-derived ETag contract and the pages source
 * (per-content-locale locs, same-path alternates). The db module is mocked with a
 * queue of select results.
 */
const { dbMock, state, envState } = vi.hoisted(() => ({
	dbMock: {} as Record<string, unknown>,
	state: {
		selectResults: [] as unknown[][],
		orderArgs: [] as unknown[][],
		whereArgs: [] as unknown[][]
	},
	envState: { env: {} as Record<string, string | undefined> }
}));

vi.mock('$lib/server/db', () => ({ db: dbMock }));
vi.mock('$env/dynamic/private', () => envState);
vi.mock('$lib/server/config/options-registry', async () => {
	const { DEFAULT_SITE_LEGAL } = await import('$lib/utils/site-legal');
	return { getOption: vi.fn(async () => DEFAULT_SITE_LEGAL) };
});
vi.mock('$lib/paraglide/runtime', () => ({
	locales: ['en', 'zh-cn', 'ja'],
	localizeHref: (href: string, options?: { locale?: string }) =>
		`/${options?.locale ?? 'en'}${href}`
}));

import { GET } from './+server';

const dbDialect = new PgDialect();

function makeChain(result: unknown[]) {
	const self: unknown = new Proxy(
		{},
		{
			get(_target, prop) {
				if (prop === 'then') {
					return (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
				}
				return (...args: unknown[]) => {
					if (prop === 'orderBy') state.orderArgs.push(args);
					if (prop === 'where') state.whereArgs.push(args);
					return self;
				};
			}
		}
	);
	return self;
}

function event(headers?: Record<string, string>) {
	return {
		url: new URL('http://localhost/sitemap.xml'),
		request: new Request('http://localhost/sitemap.xml', { headers: headers ?? {} })
	} as never;
}

const groupRows = [
	{
		lang: 'en',
		slug: 'hello',
		updatedAt: new Date('2026-09-30T09:00:00Z'),
		translationGroup: 'g1'
	},
	{
		lang: 'zh-cn',
		slug: 'hello-zh',
		updatedAt: new Date('2026-09-29T09:00:00Z'),
		translationGroup: 'g1'
	},
	{
		lang: 'en',
		slug: 'solo',
		updatedAt: new Date('2026-09-28T09:00:00Z'),
		translationGroup: 'g2'
	}
];

describe('sitemap route', () => {
	beforeEach(() => {
		state.selectResults = [[], [], [], []];
		state.orderArgs = [];
		state.whereArgs = [];
		envState.env.ORIGIN = 'https://example.com';
		Object.assign(dbMock, {
			select: vi.fn(() => makeChain(state.selectResults.shift() ?? []))
		});
	});

	it('lists home + visible posts per language with per-group alternates', async () => {
		state.selectResults = [groupRows];

		const response = await GET(event());
		expect(response.status).toBe(200);
		const body = await response.text();

		expect(body).toContain('<loc>https://example.com/</loc>');
		expect(body).toContain('<loc>https://example.com/en/posts/hello</loc>');
		expect(body).toContain('<loc>https://example.com/zh-cn/posts/hello-zh</loc>');
		// Published alternates include both languages of the group (self too).
		expect(body).toContain('hreflang="en" href="https://example.com/en/posts/hello"');
		expect(body).toContain('hreflang="zh-cn" href="https://example.com/zh-cn/posts/hello-zh"');
		// Thin pages stay out.
		expect(body).not.toContain('/posts/tags/');
		expect(body).not.toContain('/posts/categories/');
		// The legal routes follow the owner's switches; the disabled imprint
		// must not leak into the sitemap.
		expect(body).toContain('<loc>https://example.com/en/terms</loc>');
		expect(body).toContain('<loc>https://example.com/zh-cn/privacy</loc>');
		expect(body).not.toContain('/imprint');

		expect(response.headers.get('content-type')).toContain('application/xml');
		expect(response.headers.get('cache-control')).toBe('public, max-age=300');
		// Newest included updated_at drives Last-Modified.
		expect(response.headers.get('last-modified')).toBe('Wed, 30 Sep 2026 09:00:00 GMT');
		// The strong validator is derived from the exact body bytes.
		const expectedEtag = `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
		expect(response.headers.get('etag')).toBe(expectedEtag);
	});

	it('falls back to the request origin when ORIGIN is unset (pnpm dev)', async () => {
		delete envState.env.ORIGIN;
		state.selectResults = [[]];

		const response = await GET(event());
		const body = await response.text();
		expect(body).toContain('<loc>http://localhost/</loc>');
	});

	it('skips rows outside the configured locales', async () => {
		state.selectResults = [
			[
				...groupRows,
				{
					lang: 'fr',
					slug: 'bonjour',
					updatedAt: new Date('2026-09-27T09:00:00Z'),
					translationGroup: 'g3'
				}
			]
		];

		const response = await GET(event());
		expect(response.status).toBe(200);
		const body = await response.text();
		expect(body).not.toContain('bonjour');
	});

	it('orders rows by (lang, slug) so the body — and ETag — stays byte-stable', async () => {
		state.selectResults = [groupRows];
		await GET(event());

		const orderSql = state.orderArgs[0]
			.map((arg) => dbDialect.sqlToQuery(sql`${arg}`).sql)
			.join(' | ');
		expect(orderSql).toContain('"posts"."lang"');
		expect(orderSql).toContain('"posts"."slug"');
		expect(orderSql.indexOf('"posts"."lang"')).toBeLessThan(orderSql.indexOf('"posts"."slug"'));
	});

	it('serves 304 on matching If-None-Match and 200 otherwise (IMS never 304s)', async () => {
		state.selectResults = [groupRows];
		const first = await GET(event());
		const etag = first.headers.get('etag')!;
		const lastModified = first.headers.get('last-modified')!;

		state.selectResults = [groupRows];
		const fresh = await GET(event({ 'if-none-match': etag }));
		expect(fresh.status).toBe(304);
		expect(fresh.headers.get('etag')).toBe(etag);

		state.selectResults = [groupRows];
		const weak = await GET(event({ 'if-none-match': `W/${etag}` }));
		expect(weak.status).toBe(304);

		// IMS alone never 304s: Last-Modified is informational.
		state.selectResults = [groupRows];
		const imsAlone = await GET(event({ 'if-modified-since': lastModified }));
		expect(imsAlone.status).toBe(200);

		state.selectResults = [groupRows];
		const changed = await GET(event({ 'if-none-match': '"different"' }));
		expect(changed.status).toBe(200);

		// A different payload changes the derived ETag (content-derived, not static).
		state.selectResults = [[]];
		const empty = await GET(event());
		expect(empty.headers.get('etag')).not.toBe(etag);
	});

	it('keeps an empty sitemap well-formed with the home entry only', async () => {
		state.selectResults = [[]];

		const response = await GET(event());
		const body = await response.text();

		expect(body).toContain('<loc>https://example.com/</loc>');
		expect(body).not.toContain('<lastmod>');
		expect(response.headers.get('last-modified')).toBeNull();
	});

	it('lists feedable notes and topic pages with their alternates', async () => {
		const noteEn = {
			lang: 'en',
			slug: 'n-en',
			updatedAt: new Date('2026-09-20T09:00:00Z'),
			translationGroup: 'n1'
		};
		state.selectResults = [groupRows, [noteEn], [{ slug: 'travel' }]];

		const body = await (await GET(event())).text();

		// Notes join with their own paths and per-group alternates (self included).
		expect(body).toContain('<loc>https://example.com/en/notes/n-en</loc>');
		expect(body).toContain('hreflang="en" href="https://example.com/en/notes/n-en"');
		// Topic pages: one <loc> per locale with a same-path alternate set
		// (mirrors SeoHead's entity-page default).
		expect(body).toContain('<loc>https://example.com/en/notes/topics/travel</loc>');
		expect(body).toContain('<loc>https://example.com/ja/notes/topics/travel</loc>');
		expect(body).toContain('hreflang="zh-cn" href="https://example.com/zh-cn/notes/topics/travel"');
		// lastmod comes from real updated_at signals only; topics carry none.
		const topicBlock = body
			.split('<url>')
			.find((block) => block.includes('notes/topics/travel') && block.includes('/en/'));
		expect(topicBlock).toBeTruthy();
		expect(topicBlock).not.toContain('<lastmod>');
		// Notes contribute their updated_at to Last-Modified alongside posts.
		expect(body).toContain('<lastmod>2026-09-20T09:00:00.000Z</lastmod>');
	});

	it('pins the deterministic ordering of all three sources', async () => {
		await GET(event());

		const orderSql = (index: number) =>
			state.orderArgs[index].map((arg) => dbDialect.sqlToQuery(sql`${arg}`).sql).join(' | ');
		expect(orderSql(0)).toContain('"posts"."lang"');
		expect(orderSql(0)).toContain('"posts"."slug"');
		// Notes: same stability requirement as posts.
		expect(orderSql(1)).toContain('"notes"."lang"');
		expect(orderSql(1)).toContain('"notes"."slug"');
		// Topics: slug order (locale loop is fixed code order).
		expect(orderSql(2)).toContain('"topics"."slug"');
	});

	it('skips notes in unknown locales (no loc, no alternate)', async () => {
		state.selectResults = [
			[],
			[
				{
					lang: 'fr',
					slug: 'n-fr',
					updatedAt: new Date('2026-09-20T09:00:00Z'),
					translationGroup: 'nfr'
				}
			],
			[]
		];
		const body = await (await GET(event())).text();
		expect(body).not.toContain('/fr/');
		expect(body).not.toContain('n-fr');
	});

	it('gates the notes source on the feedable predicate (visible AND not gated)', async () => {
		await GET(event());

		// Second select = notes (asserted at the SQL level).
		const whereSql = state.whereArgs[1]
			.map((arg) => dbDialect.sqlToQuery(arg as never).sql)
			.join(' | ');
		expect(whereSql).toContain('"notes"."status" in');
		expect(whereSql).toContain('"notes"."published_at" <=');
		expect(whereSql).toContain('"notes"."password_hash" is null');
	});

	it('lists content-bearing pages with per-locale locs and same-path alternates', async () => {
		state.selectResults = [
			[],
			[],
			[],
			[
				{
					slug: 'about',
					content: { en: 'x', 'zh-cn': 'y' },
					updatedAt: new Date('2026-10-01T09:00:00Z')
				},
				{ slug: 'solo', content: { ja: 'z' }, updatedAt: new Date('2026-10-02T09:00:00Z') }
			]
		];

		const response = await GET(event());
		const body = await response.text();

		// One loc per content locale; missing locales never appear.
		expect(body).toContain('<loc>https://example.com/en/about</loc>');
		expect(body).toContain('<loc>https://example.com/zh-cn/about</loc>');
		expect(body).not.toContain('<loc>https://example.com/ja/about</loc>');
		expect(body).toContain('hreflang="en" href="https://example.com/en/about"');
		expect(body).toContain('hreflang="zh-cn" href="https://example.com/zh-cn/about"');
		expect(body).toContain('<loc>https://example.com/ja/solo</loc>');
		// Alternates carry the CONTENT locales only; the full locale list would add a
		// ja alternate for the en/zh page.
		expect(body).not.toContain('hreflang="ja" href="https://example.com/ja/about"');
		expect(body).toContain('hreflang="ja" href="https://example.com/ja/solo"');

		// Pages contribute their updated_at to Last-Modified (the body lastmod
		// alone would not catch a dropped header contribution).
		expect(body).toContain('<lastmod>2026-10-02T09:00:00.000Z</lastmod>');
		expect(response.headers.get('last-modified')).toBe(
			new Date('2026-10-02T09:00:00Z').toUTCString()
		);
	});

	it('pins the pages source predicate and slug ordering', async () => {
		await GET(event());

		// Third where (posts, notes, pages — topics carries none); fourth
		// orderBy (posts, notes, topics, pages).
		const whereSql = state.whereArgs[2]
			.map((arg) => dbDialect.sqlToQuery(arg as never).sql)
			.join(' | ');
		expect(whereSql).toContain('"pages"."status"');
		expect(whereSql).toContain('"pages"."content" is not null');
		expect(whereSql).toContain('"pages"."external_url" is null');

		const orderSql = state.orderArgs[3]
			.map((arg) => dbDialect.sqlToQuery(sql`${arg}`).sql)
			.join(' | ');
		expect(orderSql).toContain('"pages"."slug"');
	});
});

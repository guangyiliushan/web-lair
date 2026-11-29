import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchUnitResult } from '$lib/server/links/fetch';

/**
 * Wire contract for `GET /api/link-card`.
 *
 * The route must stay a one-line adapter over `handleLinkCardRequest`: these
 * tests pin the four answers (400 missing url / 405 non-GET / 200 metadata /
 * 204 unusable target) and prove no fetch happens for the two rejected
 * shapes. The transport itself is faked here; SSRF, redirects, deadlines and
 * the cache are covered by `src/lib/server/markdown-linkcard.test.ts`.
 */
const state = vi.hoisted(() => ({
	page: null as FetchUnitResult | null,
	store: null as unknown,
	fetchCalls: [] as string[]
}));

vi.mock('$lib/server/cache', () => ({ getCache: () => state.store }));
vi.mock('$lib/server/links/fetch', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/links/fetch')>();
	return {
		...actual,
		fetchUnit: vi.fn(async (url: string) => {
			state.fetchCalls.push(url);
			if (!state.page) throw new Error('no page configured');
			return state.page;
		})
	};
});

import { MemoryCacheStore } from '$lib/server/cache/memory';
import { GET, fallback } from './+server';

const OG_PAGE = `<!doctype html>
<html><head>
	<meta property="og:title" content="Hello &amp; &lt;World&gt;">
	<meta property="og:description" content="  Line
break
text  ">
	<meta property="og:site_name" content="Example &amp; Site">
</head><body>ignored</body></html>`;

function pageResult(overrides: Partial<FetchUnitResult> = {}): FetchUnitResult {
	return {
		finalUrl: 'https://example.com/post/1',
		status: 200,
		contentType: 'text/html; charset=utf-8',
		retryAfter: null,
		body: new TextEncoder().encode(OG_PAGE),
		truncated: false,
		redirects: 0,
		ms: 1,
		...overrides
	};
}

function requestUrl(url?: string): URL {
	const base = 'http://localhost/api/link-card';
	return url === undefined ? new URL(base) : new URL(`${base}?url=${encodeURIComponent(url)}`);
}

beforeEach(() => {
	state.page = null;
	state.store = new MemoryCacheStore();
	state.fetchCalls.length = 0;
});

describe('GET /api/link-card', () => {
	it('answers 400 without a url parameter and never fetches', async () => {
		const response = await GET({ url: requestUrl() } as never);
		expect(response.status).toBe(400);
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(await response.json()).toEqual({ error: 'missing url' });
		expect(state.fetchCalls).toHaveLength(0);
	});

	it('answers 405 for non-GET methods with an Allow header', async () => {
		const response = await fallback({
			request: new Request('http://localhost/api/link-card', { method: 'POST' })
		} as never);
		expect(response.status).toBe(405);
		expect(response.headers.get('allow')).toBe('GET');
		expect(await response.text()).toBe('POST method not allowed');
		expect(state.fetchCalls).toHaveLength(0);
	});

	it('answers 200 JSON with the projected metadata and cache-control', async () => {
		state.page = pageResult();
		const response = await GET({ url: requestUrl('https://example.com/post/1') } as never);
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(response.headers.get('cache-control')).toBe('public, max-age=86400');
		expect(response.headers.get('x-content-type-options')).toBe('nosniff');
		expect(await response.json()).toEqual({
			url: 'https://example.com/post/1',
			title: 'Hello & <World>',
			description: 'Line break text',
			siteName: 'Example & Site'
		});
		// The adapter forwards the query URL unchanged; normalization and the
		// guard stay inside the module under test elsewhere.
		expect(state.fetchCalls).toEqual(['https://example.com/post/1']);
	});

	it('answers 204 when the target yields no usable metadata', async () => {
		state.page = pageResult({ contentType: 'application/pdf' });
		const response = await GET({ url: requestUrl('https://example.com/file.pdf') } as never);
		expect(response.status).toBe(204);
		expect(await response.text()).toBe('');
	});
});

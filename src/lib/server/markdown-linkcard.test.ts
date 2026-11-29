import { describe, expect, it, vi } from 'vitest';
import { MemoryCacheStore } from '$lib/server/cache/memory';
import type { CacheStore } from '$lib/server/cache/store';
import type { FetchUnitDeps } from '$lib/server/links/fetch';
import {
	fetchLinkCardMetadata,
	handleLinkCardRequest,
	normalizeLinkCardUrl,
	projectLinkCardMetadata
} from '$lib/server/markdown-linkcard';

const PUBLIC_ADDRESS: FetchUnitDeps['resolveHost'] = async () => [
	{ address: '93.184.216.34', family: 4 }
];
const PUBLIC = [{ address: '93.184.216.34', family: 4 }];

function deps(fetchImpl: unknown, resolveHost: FetchUnitDeps['resolveHost'] = PUBLIC_ADDRESS) {
	return {
		fetch: fetchImpl as FetchUnitDeps['fetch'],
		resolveHost
	};
}

function htmlResponse(
	html: string,
	init: { status?: number; contentType?: string } = {}
): Response {
	return new Response(html, {
		status: init.status ?? 200,
		headers: { 'content-type': init.contentType ?? 'text/html; charset=utf-8' }
	});
}

const OG_PAGE = `<!doctype html>
<html><head>
	<title>fallback</title>
	<meta property="og:title" content="Hello &amp; &lt;World&gt;">
	<meta property="og:description" content="  Line
break
text  ">
	<meta property="og:site_name" content="Example &amp; Site">
	<meta property="og:image" content="/img/cover.png?x=1&amp;y=2">
</head><body>ignored</body></html>`;

function request(url?: string): URL {
	const base = 'http://localhost/api/link-card';
	return url === undefined ? new URL(base) : new URL(`${base}?url=${encodeURIComponent(url)}`);
}

describe('normalizeLinkCardUrl', () => {
	it('accepts bounded https URLs only', () => {
		expect(normalizeLinkCardUrl('https://example.com/a?b=1#c')?.href).toBe(
			'https://example.com/a?b=1#c'
		);
		expect(normalizeLinkCardUrl('  https://例子.example/路径  ')?.hostname).toBe(
			'xn--fsqu00a.example'
		);
	});

	it('rejects non-https, credentials, empty hosts and overlong hrefs', () => {
		expect(normalizeLinkCardUrl('http://example.com/')).toBeNull();
		expect(normalizeLinkCardUrl('javascript:alert(1)')).toBeNull();
		expect(normalizeLinkCardUrl('data:text/html,hi')).toBeNull();
		expect(normalizeLinkCardUrl('file:///etc/passwd')).toBeNull();
		expect(normalizeLinkCardUrl('https://user:pass@example.com/')).toBeNull();
		expect(normalizeLinkCardUrl('not a url')).toBeNull();
		expect(normalizeLinkCardUrl('')).toBeNull();
		expect(normalizeLinkCardUrl(`https://example.com/${'a'.repeat(2048)}`)).toBeNull();
	});
});

describe('projectLinkCardMetadata', () => {
	it('projects OG fields, decodes entities, resolves images and cleans text', () => {
		const projected = projectLinkCardMetadata(OG_PAGE, 'https://example.com/post/1');
		expect(projected.title).toBe('Hello & <World>');
		expect(projected.description).toBe('Line break text');
		expect(projected.siteName).toBe('Example & Site');
		expect(projected.imageUrl).toBe('https://example.com/img/cover.png?x=1&y=2');
	});

	it('caps title/description/siteName by code point', () => {
		const html = `<meta property="og:title" content="${'标'.repeat(400)}">
			<meta property="og:description" content="${'述'.repeat(1200)}">
			<meta property="og:site_name" content="${'站'.repeat(150)}">`;
		const projected = projectLinkCardMetadata(html, 'https://example.com/');
		expect([...projected.title!]).toHaveLength(300);
		expect([...projected.description!]).toHaveLength(1000);
		expect([...projected.siteName!]).toHaveLength(100);
	});

	it('drops javascript: (and other non-http) images', () => {
		const html = `<meta property="og:image" content="javascript:alert(1)">`;
		expect(projectLinkCardMetadata(html, 'https://example.com/').imageUrl).toBeUndefined();
		const data = `<meta property="og:image" content="data:image/png;base64,AAAA">`;
		expect(projectLinkCardMetadata(data, 'https://example.com/').imageUrl).toBeUndefined();
	});
});

describe('fetchLinkCardMetadata', () => {
	it('rejects private resolver answers before any fetch', async () => {
		const fetchMock = vi.fn();
		const result = await fetchLinkCardMetadata('https://intranet.example/', {
			cache: new MemoryCacheStore(),
			deps: deps(fetchMock, async () => [{ address: '10.1.2.3', family: 4 }])
		});
		expect(result).toEqual({ ok: false, reason: 'blocked' });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('treats an empty/dev-less resolution as blocked', async () => {
		const result = await fetchLinkCardMetadata('https://localhost:5173/', {
			cache: new MemoryCacheStore(),
			deps: deps(vi.fn(), async () => null)
		});
		expect(result).toEqual({ ok: false, reason: 'blocked' });
	});

	it('rejects a redirect that lands on a private host', async () => {
		const calls: string[] = [];
		const fetchMock = vi.fn(async (target: URL) => {
			calls.push(target.href);
			return new Response(null, {
				status: 302,
				headers: { location: 'https://private.example/secret' }
			});
		});
		const result = await fetchLinkCardMetadata('https://public.example/start', {
			cache: new MemoryCacheStore(),
			deps: deps(fetchMock, async (host) => (host === 'public.example' ? PUBLIC : null))
		});
		expect(result).toEqual({ ok: false, reason: 'blocked' });
		expect(calls).toEqual(['https://public.example/start']);
	});

	it('times out even when the transport ignores the abort signal', async () => {
		const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
		const started = Date.now();
		const result = await fetchLinkCardMetadata('https://slow.example/', {
			timeoutMs: 20,
			cache: new MemoryCacheStore(),
			deps: deps(fetchMock)
		});
		expect(result).toEqual({ ok: false, reason: 'timeout' });
		expect(Date.now() - started).toBeLessThan(1000);
	});

	it('maps 404/410 to not-found and non-HTML content to not-html', async () => {
		const cache = new MemoryCacheStore();
		const missing = await fetchLinkCardMetadata('https://example.com/gone', {
			cache,
			deps: deps(async () => new Response('nope', { status: 404 }))
		});
		expect(missing).toEqual({ ok: false, reason: 'not-found' });

		const gone = await fetchLinkCardMetadata('https://example.com/gone-410', {
			cache,
			deps: deps(async () => new Response('nope', { status: 410 }))
		});
		expect(gone).toEqual({ ok: false, reason: 'not-found' });

		const plain = await fetchLinkCardMetadata('https://example.com/file.txt', {
			cache,
			deps: deps(async () => htmlResponse('hello', { contentType: 'text/plain' }))
		});
		expect(plain).toEqual({ ok: false, reason: 'not-html' });
	});

	it('parses OG metadata into the whitelisted result', async () => {
		const result = await fetchLinkCardMetadata('https://example.com/post/1', {
			cache: new MemoryCacheStore(),
			deps: deps(async () => htmlResponse(OG_PAGE))
		});
		expect(result).toEqual({
			ok: true,
			metadata: {
				url: 'https://example.com/post/1',
				title: 'Hello & <World>',
				description: 'Line break text',
				siteName: 'Example & Site',
				imageUrl: 'https://example.com/img/cover.png?x=1&y=2'
			}
		});
	});

	it('falls back to the hostname when the page has no usable title', async () => {
		const result = await fetchLinkCardMetadata('https://example.com/untitled', {
			cache: new MemoryCacheStore(),
			deps: deps(async () => htmlResponse('<html><body>plain</body></html>'))
		});
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.metadata.title).toBe('example.com');
	});

	it('treats a truncated page as too-large only when nothing parsed', async () => {
		const result = await fetchLinkCardMetadata('https://example.com/huge', {
			maxBytes: 16,
			cache: new MemoryCacheStore(),
			deps: deps(async () => htmlResponse('<html><body>' + 'x'.repeat(500) + '</body></html>'))
		});
		expect(result).toEqual({ ok: false, reason: 'too-large' });

		const titled = await fetchLinkCardMetadata('https://example.com/huge-titled', {
			maxBytes: 80,
			cache: new MemoryCacheStore(),
			deps: deps(async () => htmlResponse('<title>Huge page</title><body>' + 'x'.repeat(500)))
		});
		expect(titled.ok).toBe(true);
		if (titled.ok) expect(titled.metadata.title).toBe('Huge page');
	});

	it('caches successful results and re-fetches failures', async () => {
		const cache = new MemoryCacheStore();
		const fetchMock = vi.fn(async () => htmlResponse(OG_PAGE));
		const first = await fetchLinkCardMetadata('https://example.com/cached', {
			cache,
			deps: deps(fetchMock)
		});
		const second = await fetchLinkCardMetadata('https://example.com/cached', {
			cache,
			deps: deps(fetchMock)
		});
		expect(second).toEqual(first);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		let calls = 0;
		const flaky = vi.fn(async () => {
			calls += 1;
			return calls === 1
				? new Response('boom', { status: 500 })
				: htmlResponse('<title>Recovered</title>');
		});
		const failed = await fetchLinkCardMetadata('https://example.com/flaky', {
			cache,
			deps: deps(flaky)
		});
		expect(failed).toEqual({ ok: false, reason: 'network' });
		const recovered = await fetchLinkCardMetadata('https://example.com/flaky', {
			cache,
			deps: deps(flaky)
		});
		expect(recovered.ok).toBe(true);
		expect(flaky).toHaveBeenCalledTimes(2);
	});

	it('fail-opens when the cache store itself is broken', async () => {
		const broken = {
			get: vi.fn(async () => {
				throw new Error('cache down');
			}),
			set: vi.fn(async () => {
				throw new Error('cache down');
			})
		} as unknown as CacheStore;
		const result = await fetchLinkCardMetadata('https://example.com/broken-cache', {
			cache: broken,
			deps: deps(async () => htmlResponse('<title>Still works</title>'))
		});
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.metadata.title).toBe('Still works');
	});
});

describe('handleLinkCardRequest', () => {
	it('answers 400 without a url parameter', async () => {
		const response = await handleLinkCardRequest(request());
		expect(response.status).toBe(400);
	});

	it('answers 204 for invalid or failed targets', async () => {
		const invalid = await handleLinkCardRequest(request('javascript:alert(1)'), {
			cache: new MemoryCacheStore()
		});
		expect(invalid.status).toBe(204);

		const failed = await handleLinkCardRequest(request('https://example.com/x'), {
			cache: new MemoryCacheStore(),
			deps: deps(async () => new Response(null, { status: 503 }))
		});
		expect(failed.status).toBe(204);
	});

	it('answers 200 JSON with cache-control metadata', async () => {
		const response = await handleLinkCardRequest(request('https://example.com/post/1'), {
			cache: new MemoryCacheStore(),
			ttlSeconds: 3600,
			deps: deps(async () => htmlResponse(OG_PAGE))
		});
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
		const body = (await response.json()) as { title: string; url: string };
		expect(body.title).toBe('Hello & <World>');
		expect(body.url).toBe('https://example.com/post/1');
	});
});

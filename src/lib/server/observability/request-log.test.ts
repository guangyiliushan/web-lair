import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { error, redirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import {
	REQUEST_ID_HEADER,
	createRequestLogHandle,
	generateUuidV7,
	isSilentPath,
	formatRequestLog,
	resolveRequestId
} from './request-log';

/**
 * Request correlation spans three places that must agree on one string: the
 * edge's `header_up`/`log_append` pair in `deploy/Caddyfile`, the app's response
 * header, and the app's request line. The first two cannot be executed here
 * (no Caddy in the unit suite), so they are pinned by reading the configuration
 * as text; the app side is exercised against a fabricated event.
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const caddyfile = readFileSync(`${root}deploy/Caddyfile`, 'utf8');

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EDGE_ID = '01926f0c-7a3c-7c1e-9b5a-3f2c4d5e6f70';

interface HarnessEvent {
	request: Request;
	url: URL;
	locals: { requestId?: string };
	route: { id: string | null };
}

function eventFor(
	url: string,
	init: { method?: string; headers?: Record<string, string> } = {}
): HarnessEvent {
	return {
		request: new Request(url, { method: init.method ?? 'GET', headers: init.headers }),
		url: new URL(url),
		locals: {},
		route: { id: null }
	};
}

/** Runs the hook over a fabricated event; `lines` collects the emitted log lines. */
async function request(
	handle: Handle,
	url: string,
	init: {
		method?: string;
		headers?: Record<string, string>;
		status?: number;
		resolve?: (event: HarnessEvent) => Promise<Response>;
	} = {}
): Promise<{ response: Response; event: HarnessEvent }> {
	const event = eventFor(url, init);
	const resolve = async (): Promise<Response> =>
		init.resolve ? init.resolve(event) : new Response('body', { status: init.status ?? 200 });

	const response = await (handle({
		event: event as never,
		resolve: resolve as never
	}) as Promise<Response>);
	return { response, event };
}

function harness(now?: () => number): { handle: Handle; lines: string[] } {
	const lines: string[] = [];
	const handle = createRequestLogHandle({
		log: (line) => lines.push(line),
		...(now ? { now } : {})
	});
	return { handle, lines };
}

function timestampOf(id: string): number {
	return Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);
}

describe('inbound request id acceptance', () => {
	it('adopts the edge id verbatim', () => {
		expect(resolveRequestId(EDGE_ID)).toBe(EDGE_ID);
		// Opaque but safe: dotted/underscored ids from other proxies must survive.
		expect(resolveRequestId('web-1.deploy_42')).toBe('web-1.deploy_42');
		expect(resolveRequestId('A'.repeat(64))).toBe('A'.repeat(64));
	});

	it('regenerates instead of printing anything outside the safe charset', () => {
		// Each of these would either forge a log field (`=`/space), split the line
		// (control characters) or bloat every access-log record (65 chars).
		for (const bad of [
			'',
			' ',
			'has space',
			'id=forged',
			'a/b',
			'a:b',
			'quote"',
			'id\ninjected',
			'id\u0000',
			'x'.repeat(65)
		]) {
			const id = resolveRequestId(bad);
			expect(id, bad).not.toBe(bad);
			expect(id).toMatch(UUID_V7);
		}
	});

	it('generates when the header is absent', () => {
		const id = resolveRequestId(null);
		expect(id).toMatch(UUID_V7);
		expect(id).not.toBe(resolveRequestId(null));
	});
});

describe('generateUuidV7', () => {
	it('encodes the supplied millisecond in the 48-bit prefix', () => {
		const id = generateUuidV7(1_763_000_000_123);
		expect(id).toMatch(UUID_V7);
		expect(timestampOf(id)).toBe(1_763_000_000_123);
	});

	it('sorts by time when ids are compared as strings', () => {
		expect(generateUuidV7(1_000) < generateUuidV7(2_000)).toBe(true);
	});

	it('does not repeat or clamp the clock', () => {
		const ids = [...new Set(Array.from({ length: 200 }, () => generateUuidV7(42)))];
		expect(ids).toHaveLength(200);
		for (const id of ids) expect(timestampOf(id)).toBe(42);
	});
});

describe('silent paths', () => {
	it('covers the probe endpoints and nothing that merely starts with them', () => {
		expect(isSilentPath('/api/health')).toBe(true);
		expect(isSilentPath('/api/health/')).toBe(true);
		expect(isSilentPath('/api/ready')).toBe(true);
		expect(isSilentPath('/api/ready/live')).toBe(true);
		expect(isSilentPath('/api/healthcheck')).toBe(false);
		expect(isSilentPath('/api/readyness')).toBe(false);
		expect(isSilentPath('/')).toBe(false);
	});
});

describe('request line', () => {
	it('keeps the documented field order and rounds the duration', () => {
		expect(
			formatRequestLog({
				id: EDGE_ID,
				method: 'POST',
				pathname: '/admin/posts',
				status: 303,
				durationMs: 12.6
			})
		).toBe(`[req] id=${EDGE_ID} method=POST path=/admin/posts status=303 dur_ms=13`);
	});
});

describe('createRequestLogHandle', () => {
	it('echoes the edge id in the response and in the request line', async () => {
		const ticks = [0, 0];
		let index = 0;
		const { handle, lines } = harness(() => ticks[index++] ?? 0);
		const { response, event } = await request(handle, 'https://lair.test/posts/hello', {
			headers: { [REQUEST_ID_HEADER]: EDGE_ID }
		});

		expect(response.headers.get(REQUEST_ID_HEADER)).toBe(EDGE_ID);
		expect(event.locals.requestId).toBe(EDGE_ID);
		expect(lines).toEqual([`[req] id=${EDGE_ID} method=GET path=/posts/hello status=200 dur_ms=0`]);
	});

	it('mints an id when the caller sent none or sent an unusable one', async () => {
		const { handle, lines } = harness();

		const missing = await request(handle, 'https://lair.test/a');
		const generated = missing.response.headers.get(REQUEST_ID_HEADER);
		expect(generated).toMatch(UUID_V7);
		expect(missing.event.locals.requestId).toBe(generated);

		const forged = await request(handle, 'https://lair.test/b', {
			headers: { [REQUEST_ID_HEADER]: 'id=forged' }
		});
		const replaced = forged.response.headers.get(REQUEST_ID_HEADER);
		expect(replaced).toMatch(UUID_V7);
		expect(replaced).not.toBe('id=forged');
		expect(lines.map((line) => line.split(' ')[1])).toEqual([`id=${generated}`, `id=${replaced}`]);
	});

	it('never logs the query string', async () => {
		const { handle, lines } = harness();
		await request(
			handle,
			'https://lair.test/subscribe/confirm?token=permanent-bearer&email=a@b.test'
		);

		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('path=/subscribe/confirm');
		expect(lines[0]).not.toContain('token');
		expect(lines[0]).not.toContain('permanent-bearer');
		expect(lines[0]).not.toContain('?');
	});

	it('records the real status and the measured duration', async () => {
		const ticks = [100, 112.4];
		let index = 0;
		const { handle, lines } = harness(() => ticks[index++] ?? 0);
		const { response } = await request(handle, 'https://lair.test/missing', { status: 404 });

		expect(response.status).toBe(404);
		expect(lines[0]).toContain('status=404');
		expect(lines[0].endsWith('dur_ms=12')).toBe(true);
	});

	it('skips /api/health and /api/ready entirely', async () => {
		const { handle, lines } = harness();
		for (const pathname of ['/api/health', '/api/ready']) {
			const { response, event } = await request(handle, `https://lair.test${pathname}`, {
				headers: { [REQUEST_ID_HEADER]: EDGE_ID }
			});
			expect(response.headers.get(REQUEST_ID_HEADER), pathname).toBeNull();
			expect(event.locals.requestId, pathname).toBeUndefined();
		}
		expect(lines).toEqual([]);
	});

	it('still stamps the header when the runtime hands back immutable headers', async () => {
		// `fetch` responses carry the immutable header guard, which is the only way
		// to reach the rebuild branch on this runtime.
		const upstream = await fetch('data:text/plain,ok');
		expect(() => upstream.headers.set('probe', '1')).toThrow();

		const { handle } = harness();
		const response = await (handle({
			event: eventFor('https://lair.test/immutable') as never,
			resolve: async () => upstream
		}) as Promise<Response>);

		expect(response.headers.get(REQUEST_ID_HEADER)).toMatch(UUID_V7);
		expect(response.headers.get('content-type')).toBe('text/plain');
	});
});

/**
 * `resolve` rejects for three very different reasons, and this line is what a
 * 5xx alert pages on. A redirect is kit's control flow, not a fault: logging it
 * as 500 made every signed-out `/admin` visit look like a server error while the
 * edge answered 303 (QA finding F-02).
 */
describe('status of a rejected resolve', () => {
	it('records a 303 redirect as 303, not a server error', async () => {
		const { handle, lines } = harness();
		const redirecting = async (): Promise<Response> => {
			redirect(303, '/admin/login');
		};

		await expect(
			request(handle, 'https://lair.test/admin/posts', { resolve: redirecting })
		).rejects.toMatchObject({ status: 303, location: '/admin/login' });
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('status=303');
		expect(lines[0]).toContain('path=/admin/posts');
	});

	it('records a 307 redirect as 307', async () => {
		const { handle, lines } = harness();
		const redirecting = async (): Promise<Response> => {
			redirect(307, '/api/auth/tailscale-sign-in?returnTo=%2Fadmin');
		};

		await expect(
			request(handle, 'https://lair.test/admin', { resolve: redirecting })
		).rejects.toMatchObject({ status: 307 });
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('status=307');
	});

	it('records an http error with the status it carries', async () => {
		const { handle, lines } = harness();
		const refusing = async (): Promise<Response> => {
			error(404, 'Not found');
		};

		await expect(
			request(handle, 'https://lair.test/posts/ghost', { resolve: refusing })
		).rejects.toMatchObject({ status: 404 });
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('status=404');
		expect(lines[0]).toContain('path=/posts/ghost');
	});

	it('records an unknown throw as 500 and rethrows', async () => {
		const { handle, lines } = harness();
		const failing = async (): Promise<Response> => {
			throw new Error('hook exploded');
		};

		await expect(request(handle, 'https://lair.test/boom', { resolve: failing })).rejects.toThrow(
			'hook exploded'
		);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('status=500');
		expect(lines[0]).toContain('path=/boom');
	});
});

describe('Caddyfile alignment', () => {
	const headerUp = caddyfile.match(/^([^\S\n]*)header_up\s+(\S+)\s+(\{http\.request\.uuid\})\s*$/m);
	// Indentation is captured rather than written as a literal tab: `no-control-regex`
	// forbids the escape, and the depth is what says "site level".
	const logAppend = caddyfile.match(
		/^([^\S\n]*)log_append\s+(\S+)\s+(\{http\.request\.uuid\})\s*$/m
	);

	it('forwards the id under the header the app reads and writes back', () => {
		expect(headerUp).not.toBeNull();
		expect(headerUp?.[2].toLowerCase()).toBe(REQUEST_ID_HEADER);
		expect(headerUp?.[1]).toBe('		'); // inside `reverse_proxy { ... }`
	});

	it('logs the same placeholder it forwards', () => {
		expect(logAppend).not.toBeNull();
		expect(logAppend?.[2]).toBe('request_uuid');
		expect(logAppend?.[3]).toBe(headerUp?.[3]);
	});

	it('declares log_append at site level, where Caddy accepts it', () => {
		expect(logAppend?.[1]).toBe('	');

		const start = caddyfile.indexOf('\n	log {');
		const end = caddyfile.indexOf('\n	}', start);
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		// Inside the block Caddy errors with "unrecognized subdirective: log_append".
		expect(caddyfile.slice(start, end)).not.toContain('log_append');
	});

	it('never lets a client choose the id', () => {
		// `?X-Request-Id` means "set only if the client did not", which would make
		// two requests share one correlation id.
		expect(caddyfile).not.toMatch(/header_up\s+\?X-Request-Id/i);
	});

	it('leaves the token-bearing paths skipped from the access log', () => {
		expect(caddyfile).toMatch(/log_skip @quiet/);
		expect(caddyfile).toMatch(/@quiet path [^\n]*\/api\/ready\*/);
		expect(caddyfile).toMatch(/@quiet path [^\n]*\/unsubscribe\*/);
	});
});

describe('hook wiring', () => {
	const hooks = readFileSync(`${root}src/hooks.server.ts`, 'utf8');

	it('mounts the correlation hook first, so short-circuited responses are covered', () => {
		expect(hooks).toContain('createRequestLogHandle');
		expect(hooks).toMatch(/sequence\(\s*handleRequestLog\s*,/);
	});

	it('prints the same id from handleError', () => {
		const errorHook = hooks.slice(hooks.indexOf('export const handleError'));
		expect(errorHook).toContain('event.locals.requestId');
	});
});

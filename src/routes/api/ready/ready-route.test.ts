import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	env: {} as Record<string, string | undefined>,
	execute: vi.fn(async (): Promise<unknown> => [{ ok: 1 }]),
	ping: vi.fn(async (): Promise<void> => {})
}));

vi.mock('$env/dynamic/private', () => ({ env: state.env }));
vi.mock('$lib/server/db', () => ({ db: { execute: state.execute } }));
vi.mock('$lib/server/cache', () => ({ getCache: () => ({ ping: state.ping }) }));

import { resetReadyProbe } from '$lib/server/health/ready';
import {
	READY_RESPONSE_FIELDS,
	READY_STATUS,
	READY_UNAUTHORIZED_BODY
} from '$lib/server/health/ready-contract';
import { GET } from './+server';
import * as routeModule from './+server';

/**
 * Wire-contract tests for `GET /api/ready`.
 *
 * The four states are the whole public surface: 404 (invisible), 401 (bearer
 * required), 200 / 503 (probe verdict). Bodies are checked against the literals
 * below, not against whatever the route happens to return: a rename that only
 * updates the code leaves this file red, which is the point.
 * `READY_RESPONSE_FIELDS` lives in `ready-contract.ts` because SvelteKit forbids
 * non-HTTP exports from `+server.ts`; it is pinned to that same literal here.
 */

/** The 200/503 body, frozen: field names, order-independent, and nothing else. */
const BODY_FIELDS = ['cached', 'checkedAt', 'db', 'status', 'valkey'];
const CHECK_STATES = ['ok', 'fail', 'timeout', 'disabled'];

function event(address: string | null, authorization?: string): never {
	const headers = new Headers();
	if (authorization) headers.set('authorization', authorization);
	return {
		request: new Request('http://localhost/api/ready', { headers }),
		getClientAddress: () => {
			if (address === null) throw new Error('no client address');
			return address;
		}
	} as never;
}

async function body(response: Response): Promise<Record<string, unknown>> {
	return (await response.json()) as Record<string, unknown>;
}

/** Assert the frozen 200/503 schema and return the body for value checks. */
async function readyBody(
	response: Response,
	status: 'ready' | 'not_ready'
): Promise<Record<string, unknown>> {
	expect(response.headers.get('content-type')).toContain('application/json');
	expect(response.headers.get('cache-control')).toBe('no-store');

	const payload = await body(response);
	// Sorted keys, so a dropped or extra field fails here rather than at a
	// consumer that would silently ignore it.
	expect(Object.keys(payload).sort()).toEqual(BODY_FIELDS);
	expect(payload.status).toBe(status);

	expect(typeof payload.checkedAt).toBe('string');
	expect(new Date(payload.checkedAt as string).toISOString()).toBe(payload.checkedAt);
	expect(typeof payload.cached).toBe('boolean');

	for (const check of ['db', 'valkey'] as const) {
		expect(typeof payload[check]).toBe('string');
		expect(CHECK_STATES).toContain(payload[check]);
	}

	return payload;
}

beforeEach(() => {
	for (const key of Object.keys(state.env)) delete state.env[key];
	state.execute.mockReset();
	state.execute.mockResolvedValue([{ ok: 1 }]);
	state.ping.mockReset();
	state.ping.mockResolvedValue(undefined);
	resetReadyProbe();
});

describe('GET /api/ready wire schema', () => {
	it('declares exactly the four states and the frozen body fields', () => {
		expect(READY_STATUS).toEqual({ ready: 200, notReady: 503, unauthorized: 401, hidden: 404 });
		expect([...READY_RESPONSE_FIELDS].sort()).toEqual(BODY_FIELDS);
		expect(READY_UNAUTHORIZED_BODY).toEqual({ status: 'unauthorized' });
	});

	it('exports only the HTTP handler and the allowed route config', () => {
		// SvelteKit rejects every other export at build time ("Invalid export"), so a
		// constant that drifts back into `+server.ts` must fail here first. `prerender`
		// is the one config export this route declares.
		expect(Object.keys(routeModule).sort()).toEqual(['GET', 'prerender']);
	});
});

describe('404: the probe is invisible', () => {
	it('answers a public caller with an empty body when no token is configured', async () => {
		const response = await GET(event('203.0.113.7'));
		expect(response.status).toBe(404);
		expect(await response.text()).toBe('');
		// A JSON error here would advertise that the route exists.
		expect(response.headers.get('content-type')).toBeNull();
		expect(state.execute).not.toHaveBeenCalled();
	});

	it('answers 404 to a caller whose address cannot be resolved', async () => {
		const response = await GET(event(null));
		expect(response.status).toBe(404);
		expect(await response.text()).toBe('');
	});

	it('fails closed in production when no token is configured', async () => {
		state.env.NODE_ENV = 'production';
		const response = await GET(event('127.0.0.1'));
		expect(response.status).toBe(404);
		expect(await response.text()).toBe('');
		expect(state.execute).not.toHaveBeenCalled();
	});
});

describe('401: a configured bearer is mandatory', () => {
	it('answers a public caller missing the bearer', async () => {
		state.env.READY_TOKEN = 'probe-token';
		const response = await GET(event('203.0.113.7'));
		expect(response.status).toBe(401);
		expect(await body(response)).toEqual({ status: 'unauthorized' });
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(state.execute).not.toHaveBeenCalled();
	});

	it('answers a public caller with the wrong bearer', async () => {
		state.env.READY_TOKEN = 'probe-token';
		const response = await GET(event('203.0.113.7', 'Bearer nope'));
		expect(response.status).toBe(401);
		expect(await body(response)).toEqual({ status: 'unauthorized' });
	});

	it('requires the bearer even from a private peer when a token is set', async () => {
		state.env.READY_TOKEN = 'probe-token';
		const response = await GET(event('172.17.0.2'));
		expect(response.status).toBe(401);
		expect(state.execute).not.toHaveBeenCalled();
	});
});

describe('200: every check passed', () => {
	it('serves the frozen body to a valid bearer from a public address', async () => {
		state.env.READY_TOKEN = 'probe-token';
		const response = await GET(event('203.0.113.7', 'Bearer probe-token'));
		expect(response.status).toBe(200);
		const payload = await readyBody(response, 'ready');
		expect(payload).toMatchObject({ db: 'ok', valkey: 'disabled', cached: false });
	});

	it('serves a valid bearer in production (token branch takes precedence)', async () => {
		state.env.READY_TOKEN = 'probe-token';
		state.env.NODE_ENV = 'production';
		const response = await GET(event('203.0.113.7', 'Bearer probe-token'));
		expect(response.status).toBe(200);
		await readyBody(response, 'ready');
	});

	it('lets private and loopback peers through without a token', async () => {
		for (const address of ['127.0.0.1', '::1', '172.17.0.2', '192.168.1.5', 'fd00::7']) {
			resetReadyProbe();
			const response = await GET(event(address));
			expect(response.status).toBe(200);
			await readyBody(response, 'ready');
		}
	});

	it('probes Valkey when VALKEY_URL is configured', async () => {
		state.env.VALKEY_URL = 'redis://127.0.0.1:6379';
		const response = await GET(event('127.0.0.1'));
		expect(response.status).toBe(200);
		await readyBody(response, 'ready');
		expect(state.ping).toHaveBeenCalledTimes(1);
	});
});

describe('503: at least one check did not pass', () => {
	it('reports the per-check detail when the database is down', async () => {
		state.execute.mockRejectedValue(new Error('ECONNREFUSED'));
		const response = await GET(event('127.0.0.1'));
		expect(response.status).toBe(503);
		const payload = await readyBody(response, 'not_ready');
		expect(payload).toMatchObject({ db: 'fail', valkey: 'disabled' });
	});

	it('reports a Valkey failure', async () => {
		state.env.VALKEY_URL = 'redis://127.0.0.1:6379';
		state.ping.mockRejectedValue(new Error('ECONNREFUSED'));
		const response = await GET(event('127.0.0.1'));
		expect(response.status).toBe(503);
		const payload = await readyBody(response, 'not_ready');
		expect(payload).toMatchObject({ valkey: 'fail' });
	});
});

describe('caching keeps the wire schema', () => {
	it('serves the same shape with cached: true inside the 10s window', async () => {
		const first = await GET(event('127.0.0.1'));
		const second = await GET(event('127.0.0.1'));
		expect(first.status).toBe(200);
		expect(second.status).toBe(200);
		await readyBody(first, 'ready');
		const payload = await readyBody(second, 'ready');
		expect(payload.cached).toBe(true);
		expect(state.execute).toHaveBeenCalledTimes(1);
	});

	it('never caches the auth decision away', async () => {
		state.env.READY_TOKEN = 'probe-token';
		expect((await GET(event('203.0.113.7'))).status).toBe(401);
		expect((await GET(event('203.0.113.7', 'Bearer probe-token'))).status).toBe(200);
	});
});

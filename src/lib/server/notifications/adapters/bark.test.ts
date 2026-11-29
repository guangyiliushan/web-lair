import { describe, expect, it, vi } from 'vitest';
import { encryptSecret, secretAad } from '../../secrets/crypto';
import { parseKeyring } from '../../secrets/keyring';
import type { SecretDb } from '../../secrets/resolver';
import {
	BARK_DEFAULT_SERVER,
	BARK_GROUP,
	barkResponseSucceeded,
	barkStatusIsPermanent,
	buildBarkBody,
	readBarkConfig,
	sendBarkNotification
} from './bark';

/**
 * Bark adapter teeth: the key
 * travels in the JSON body (never a URL segment), the SSRF guard runs before
 * the fetch, a body-level `code` decides permanence, and no failure string
 * carries the device key.
 */
const KEY = 'device-key-should-never-leak';

function env(values: Record<string, string | undefined>) {
	return (name: string) => values[name];
}

function jsonResponse(status: number, body: unknown) {
	return {
		status,
		ok: status >= 200 && status < 300,
		json: async () => body
	} as unknown as Response;
}

describe('readBarkConfig', () => {
	it('defaults to the official server and reports the missing key', () => {
		const config = readBarkConfig(env({}));
		expect(config.serverUrl).toBe(BARK_DEFAULT_SERVER);
		expect(config.configured).toBe(false);
		expect(config.reason).toBe('missing-key');
	});

	it('keeps only the origin of a configured server (no path, no key)', () => {
		const config = readBarkConfig(
			env({ BARK_SERVER_URL: 'https://bark.example/key-in-path', BARK_DEVICE_KEY: KEY })
		);
		expect(config.configured).toBe(true);
		expect(config.serverUrl).toBe('https://bark.example');
	});

	it('rejects a non-http server value', () => {
		const config = readBarkConfig(
			env({ BARK_SERVER_URL: 'ftp://bark.example', BARK_DEVICE_KEY: KEY })
		);
		expect(config.configured).toBe(false);
		expect(config.reason).toBe('invalid-server');
	});
});

describe('buildBarkBody', () => {
	it('puts the device key in the body, never in the URL', () => {
		const body = buildBarkBody({
			deviceKey: KEY,
			title: 't',
			body: 'b',
			url: 'https://lair.example/x'
		});
		expect(body).toMatchObject({
			device_key: KEY,
			title: 't',
			body: 'b',
			group: BARK_GROUP,
			level: 'active',
			url: 'https://lair.example/x'
		});
	});
});

describe('response classification', () => {
	it('accepts 2xx with no code or code 200', () => {
		expect(barkResponseSucceeded(200, { code: 200 })).toBe(true);
		expect(barkResponseSucceeded(200, null)).toBe(true);
		expect(barkResponseSucceeded(200, { code: 400 })).toBe(false);
		expect(barkResponseSucceeded(500, { code: 200 })).toBe(false);
	});

	it('treats 4xx (except 429) as permanent and 429/5xx as retryable', () => {
		expect(barkStatusIsPermanent(400)).toBe(true);
		expect(barkStatusIsPermanent(403)).toBe(true);
		expect(barkStatusIsPermanent(429)).toBe(false);
		expect(barkStatusIsPermanent(500)).toBe(false);
	});
});

describe('sendBarkNotification', () => {
	const okEnv = env({ BARK_SERVER_URL: 'https://bark.example', BARK_DEVICE_KEY: KEY });
	// The SSRF pre-flight resolves the host; a unit test must not depend on a
	// real resolver (`bark.example` does not resolve, which fails closed and
	// turned the happy path into a blocked target).
	const okDeps = {
		getEnv: okEnv,
		lookup: async () => ['93.184.216.34']
	};

	it('POSTs /push with the key in the body and no key in the URL', async () => {
		const fetchMock = vi.fn(async () => jsonResponse(200, { code: 200, message: 'success' }));
		const result = await sendBarkNotification(
			{ title: 'Disk high', body: 'disk /data at 91%' },
			{ ...okDeps, fetch: fetchMock as unknown as typeof fetch }
		);
		expect(result).toEqual({ ok: true, responseCode: 200 });
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('https://bark.example/push');
		expect(String(init.body)).toContain(KEY);
		expect(url).not.toContain(KEY);
	});

	it('reports a body-level 400 as a permanent failure', async () => {
		const fetchMock = vi.fn(async () => jsonResponse(200, { code: 400, message: 'bad key' }));
		const result = await sendBarkNotification(
			{ title: 't', body: 'b' },
			{ ...okDeps, fetch: fetchMock as unknown as typeof fetch }
		);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.permanent).toBe(true);
			expect(result.error).toContain('bark code 400');
		}
	});

	it('treats 5xx and transport errors as retryable', async () => {
		const fiveHundred = await sendBarkNotification(
			{ title: 't', body: 'b' },
			{
				...okDeps,
				fetch: (async () => jsonResponse(503, {})) as unknown as typeof fetch
			}
		);
		expect(fiveHundred).toMatchObject({ ok: false, permanent: false, responseCode: 503 });

		const thrown = await sendBarkNotification(
			{ title: 't', body: 'b' },
			{
				...okDeps,
				fetch: (async () => {
					throw new Error(`connect ECONNREFUSED https://bark.example/push?key=${KEY}`);
				}) as unknown as typeof fetch
			}
		);
		expect(thrown).toMatchObject({ ok: false, permanent: false });
		if (!thrown.ok) expect(thrown.error).not.toContain(KEY);
	});

	it('refuses a private/loopback server before any fetch (SSRF)', async () => {
		const fetchMock = vi.fn();
		const result = await sendBarkNotification(
			{ title: 't', body: 'b' },
			{
				getEnv: env({ BARK_SERVER_URL: 'https://127.0.0.1:8443', BARK_DEVICE_KEY: KEY }),
				fetch: fetchMock as unknown as typeof fetch
			}
		);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.permanent).toBe(true);
			expect(result.error).toContain('blocked bark target');
		}
	});

	it('is a permanent failure when unconfigured (no key)', async () => {
		const result = await sendBarkNotification({ title: 't', body: 'b' }, { getEnv: env({}) });
		expect(result).toMatchObject({ ok: false, permanent: true });
		if (!result.ok) expect(result.error).toContain('not configured');
	});

	it('refuses an empty payload', async () => {
		const result = await sendBarkNotification({ title: '', body: '' }, okDeps);
		expect(result).toMatchObject({ ok: false, permanent: true, error: 'payload is empty' });
	});
});

/**
 * Device-key resolution through the `notification_secrets` store: the db row
 * wins over the env, the env is the fallback for a MISSING row only, and a
 * bad envelope is terminal (fail-closed - never quietly send with the env key
 * while the stored key is unreadable). A broken store is retryable
 * (operator-fixable) but still fail-closed: nothing is sent either way, and
 * an unexpected resolver failure is classified, never thrown.
 */
describe('sendBarkNotification device-key resolution', () => {
	const K1 = Buffer.alloc(32, 0x11);
	const K2 = Buffer.alloc(32, 0x22);
	const KEYRING = parseKeyring({ keys: `1:${K1.toString('base64')}`, active: '1' });
	const OTHER_KEYRING = parseKeyring({ keys: `2:${K2.toString('base64')}`, active: '2' });
	const DB_KEY = 'db-device-key-should-never-leak';
	const ENV_KEY = 'env-device-key-should-never-leak';

	function rowWith(ring: typeof KEYRING, value = DB_KEY) {
		const key = ring.resolve(ring.activeVersion)!;
		return {
			ciphertext: encryptSecret(
				value,
				key,
				ring.activeVersion,
				secretAad('notification_secrets', 'bark', 'ciphertext')
			),
			hint: '…leak',
			keyVersion: ring.activeVersion,
			updatedAt: new Date('2026-11-20T10:00:00.000Z')
		};
	}

	function storeDb(rows: unknown[] | (() => never)): SecretDb {
		return {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => {
							if (typeof rows === 'function') rows();
							return rows;
						}
					})
				})
			})
		} as unknown as SecretDb;
	}

	const base = {
		lookup: async () => ['93.184.216.34'],
		keyring: KEYRING
	};

	it('uses the stored row over the environment and re-reads at call time', async () => {
		const fetchMock = vi.fn(async () => jsonResponse(200, { code: 200 }));
		const result = await sendBarkNotification(
			{ title: 't', body: 'b' },
			{
				...base,
				getEnv: env({ BARK_SERVER_URL: 'https://bark.example', BARK_DEVICE_KEY: ENV_KEY }),
				db: storeDb([rowWith(KEYRING)]),
				fetch: fetchMock as unknown as typeof fetch
			}
		);
		expect(result).toEqual({ ok: true, responseCode: 200 });
		const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(String(init.body)).toContain(DB_KEY);
		expect(String(init.body)).not.toContain(ENV_KEY);
	});

	it('falls back to the env key only when the store has no row', async () => {
		const fetchMock = vi.fn(async () => jsonResponse(200, { code: 200 }));
		const result = await sendBarkNotification(
			{ title: 't', body: 'b' },
			{
				...base,
				getEnv: env({ BARK_SERVER_URL: 'https://bark.example', BARK_DEVICE_KEY: ENV_KEY }),
				db: storeDb([]),
				fetch: fetchMock as unknown as typeof fetch
			}
		);
		expect(result).toEqual({ ok: true, responseCode: 200 });
		const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(String(init.body)).toContain(ENV_KEY);
	});

	it('fails closed on an undecryptable row (never the env fallback)', async () => {
		const fetchMock = vi.fn();
		// Row written under key version 2; this keyring only has 1.
		const result = await sendBarkNotification(
			{ title: 't', body: 'b' },
			{
				...base,
				getEnv: env({ BARK_SERVER_URL: 'https://bark.example', BARK_DEVICE_KEY: ENV_KEY }),
				db: storeDb([rowWith(OTHER_KEYRING)]),
				fetch: fetchMock as unknown as typeof fetch
			}
		);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(result).toMatchObject({ ok: false, permanent: true });
		if (!result.ok) {
			expect(result.error).toContain('unknown_key_version');
			expect(result.error).not.toContain(DB_KEY);
			expect(result.error).not.toContain(ENV_KEY);
		}
	});

	it('fails closed and retryable when the secret store is unavailable', async () => {
		const fetchMock = vi.fn();
		const result = await sendBarkNotification(
			{ title: 't', body: 'b' },
			{
				...base,
				getEnv: env({ BARK_SERVER_URL: 'https://bark.example', BARK_DEVICE_KEY: ENV_KEY }),
				db: storeDb(() => {
					throw new Error('relation "notification_secrets" does not exist');
				}),
				fetch: fetchMock as unknown as typeof fetch
			}
		);
		expect(fetchMock).not.toHaveBeenCalled();
		// Retryable: the store is operator-fixable (missing SECRETS_KEYS,
		// table pre-migration, keyring being fixed) - but still fail-closed,
		// so nothing is sent with a stale env key while a row may exist.
		expect(result).toMatchObject({ ok: false, permanent: false });
		if (!result.ok) expect(result.error).toContain('store_unavailable');
	});

	it('classifies an unexpected resolver failure instead of throwing', async () => {
		const fetchMock = vi.fn();
		// A wrong-length key blows up deep inside decrypt as a plain Error
		// (not a SecretError): the adapter must classify it, never throw.
		const brokenKeyring = {
			activeVersion: 1,
			resolve: () => Buffer.alloc(16, 0x33)
		};
		const result = await sendBarkNotification(
			{ title: 't', body: 'b' },
			{
				...base,
				keyring: brokenKeyring as never,
				getEnv: env({ BARK_SERVER_URL: 'https://bark.example', BARK_DEVICE_KEY: ENV_KEY }),
				db: storeDb([rowWith(KEYRING)]),
				fetch: fetchMock as unknown as typeof fetch
			}
		);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(result).toMatchObject({ ok: false, permanent: true });
		if (!result.ok) {
			expect(result.error).toContain('bark key resolution failed');
			expect(result.error).not.toContain(DB_KEY);
			expect(result.error).not.toContain(ENV_KEY);
		}
	});

	it('is a permanent missing-key failure when no source is configured', async () => {
		const fetchMock = vi.fn();
		const result = await sendBarkNotification(
			{ title: 't', body: 'b' },
			{
				...base,
				getEnv: env({ BARK_SERVER_URL: 'https://bark.example' }),
				db: storeDb([]),
				fetch: fetchMock as unknown as typeof fetch
			}
		);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(result).toMatchObject({ ok: false, permanent: true });
		if (!result.ok) expect(result.error).toContain('not configured (missing-key)');
	});
});

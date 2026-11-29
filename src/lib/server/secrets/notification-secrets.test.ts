import { describe, expect, it } from 'vitest';
import { parseKeyring } from './keyring';
import { encryptSecret, secretAad } from './crypto';
import { SecretError } from './errors';
import type { SecretDb } from './resolver';
import {
	BarkDeviceKeyError,
	clearBarkDeviceKey,
	normalizeBarkDeviceKeyInput,
	readBarkDeviceKeyStatus,
	resolveBarkDeviceKey,
	saveBarkDeviceKey,
	type NotificationSecretWriteDb
} from './notification-secrets';

/**
 * Bark device key store: db-first, env fallback only when no row exists,
 * terminal failure on a bad envelope, write-only in practice (the plaintext
 * never round-trips through any read helper the UI uses).
 */
const K1 = Buffer.alloc(32, 0x11);
const K2 = Buffer.alloc(32, 0x22);
const KEYRING = parseKeyring({ keys: `1:${K1.toString('base64')}`, active: '1' });
const OTHER_KEYRING = parseKeyring({ keys: `2:${K2.toString('base64')}`, active: '2' });
const DEVICE_KEY = 'device-key-should-never-leak';

const ENV = { BARK_DEVICE_KEY: DEVICE_KEY };
const deps = (env: Record<string, string | undefined> = {}) => ({
	getEnv: (name: string) => env[name],
	keyring: KEYRING
});

function encryptedRow(ring = KEYRING) {
	const key = ring.resolve(ring.activeVersion)!;
	return {
		ciphertext: encryptSecret(
			DEVICE_KEY,
			key,
			ring.activeVersion,
			secretAad('notification_secrets', 'bark', 'ciphertext')
		),
		hint: '…leak',
		keyVersion: ring.activeVersion,
		updatedAt: new Date('2026-11-20T10:00:00.000Z')
	};
}

function readDb(rows: unknown[] | (() => never)) {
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

describe('bark device key resolver', () => {
	it('falls back to the environment when no row exists', async () => {
		await expect(resolveBarkDeviceKey(readDb([]), deps(ENV))).resolves.toEqual({
			value: DEVICE_KEY,
			source: 'env',
			hint: null,
			keyVersion: null
		});
	});

	it('prefers the stored row over the environment', async () => {
		const result = await resolveBarkDeviceKey(readDb([encryptedRow()]), deps(ENV));
		expect(result).toEqual({
			value: DEVICE_KEY,
			source: 'db',
			hint: '…leak',
			keyVersion: 1
		});
	});

	it('resolves missing when neither source is configured', async () => {
		await expect(resolveBarkDeviceKey(readDb([]), deps({}))).rejects.toMatchObject({
			name: 'SecretError',
			code: 'missing'
		});
	});

	it('never falls back to env when the row cannot be decrypted', async () => {
		// The row was written under key version 2; this keyring only has 1.
		await expect(
			resolveBarkDeviceKey(readDb([encryptedRow(OTHER_KEYRING)]), deps(ENV))
		).rejects.toMatchObject({ name: 'SecretError', code: 'unknown_key_version' });
	});

	it('rejects a tampered ciphertext', async () => {
		const row = encryptedRow();
		row.ciphertext = row.ciphertext.replace(/.$/, (char) => (char === 'A' ? 'B' : 'A'));
		await expect(resolveBarkDeviceKey(readDb([row]), deps(ENV))).rejects.toBeInstanceOf(
			SecretError
		);
	});

	it('reports a broken store as unavailable instead of treating it as missing', async () => {
		const db = readDb(() => {
			throw new Error('relation "notification_secrets" does not exist');
		});
		await expect(readBarkDeviceKeyStatus(db, deps(ENV))).resolves.toMatchObject({
			source: 'unavailable'
		});
		// The runtime path does fail closed - no env fallback on a store error.
		await expect(resolveBarkDeviceKey(db, deps(ENV))).rejects.toMatchObject({
			code: 'store_unavailable'
		});
	});
});

describe('bark device key status', () => {
	it('shows hints only for a db row', async () => {
		await expect(readBarkDeviceKeyStatus(readDb([encryptedRow()]), deps())).resolves.toEqual({
			source: 'db',
			hint: '…leak',
			keyVersion: 1,
			updatedAt: new Date('2026-11-20T10:00:00.000Z')
		});
	});

	it('shows the env source without a hint (resolver.ts convention)', async () => {
		const status = await readBarkDeviceKeyStatus(readDb([]), deps(ENV));
		expect(status.source).toBe('env');
		// The hint is a DB-row display fragment; env sources carry the
		// source badge only, so nothing derived from the value is shown.
		expect(status.hint).toBeNull();
	});

	it('reports missing when nothing is configured', async () => {
		await expect(readBarkDeviceKeyStatus(readDb([]), deps())).resolves.toMatchObject({
			source: 'missing'
		});
	});
});

describe('bark device key writes', () => {
	function writeDb() {
		const captured: {
			values?: Record<string, unknown>;
			upsert?: Record<string, unknown>;
			deleted?: unknown;
		} = {};
		const db = {
			insert: () => ({
				values: (values: Record<string, unknown>) => ({
					onConflictDoUpdate: async (config: { set: Record<string, unknown> }) => {
						captured.values = values;
						captured.upsert = config.set;
					}
				})
			}),
			delete: () => ({
				where: (condition: unknown) => {
					captured.deleted = condition;
					return { returning: async () => [{ id: 'bark' }] };
				}
			})
		};
		return { db: db as unknown as NotificationSecretWriteDb, captured };
	}

	it('stores ciphertext + hint and never the plaintext', async () => {
		const { db, captured } = writeDb();
		const result = await saveBarkDeviceKey(db, ` ${DEVICE_KEY} `, {
			actorId: 'user-1',
			deps: deps()
		});
		expect(result.keyVersion).toBe(1);
		expect(captured.values).toMatchObject({
			id: 'bark',
			hint: 'devi…leak',
			keyVersion: 1,
			updatedBy: 'user-1'
		});
		const serialized = JSON.stringify(captured.values);
		expect(serialized).not.toContain(DEVICE_KEY);
		expect(String(captured.values?.ciphertext)).toMatch(/^v1:1:/);
		// The rotation path is the UPDATE half: it must carry the new envelope,
		// hint and key version, not just touch the row.
		expect(captured.upsert).toMatchObject({
			hint: 'devi…leak',
			keyVersion: 1,
			updatedBy: 'user-1'
		});
		expect(String(captured.upsert?.ciphertext)).toMatch(/^v1:1:/);
		expect(captured.upsert?.updatedAt).toBeInstanceOf(Date);
	});

	it('rejects an empty or whitespace-bearing key before touching the store', async () => {
		const { db, captured } = writeDb();
		await expect(
			saveBarkDeviceKey(db, '   ', { actorId: null, deps: deps() })
		).rejects.toMatchObject({ name: 'BarkDeviceKeyError', reason: 'missing' });
		await expect(
			saveBarkDeviceKey(db, 'key with space', { actorId: null, deps: deps() })
		).rejects.toMatchObject({ reason: 'whitespace' });
		expect(captured.values).toBeUndefined();
	});

	it('fails when the keyring has no active key', async () => {
		const { db } = writeDb();
		const missingKeyRing = { ...KEYRING, activeVersion: 9, resolve: () => null };
		await expect(
			saveBarkDeviceKey(db, DEVICE_KEY, {
				actorId: null,
				deps: { getEnv: () => undefined, keyring: missingKeyRing as never }
			})
		).rejects.toMatchObject({ code: 'store_unavailable' });
	});

	it('clears the singleton row and reports the removed count', async () => {
		const { db, captured } = writeDb();
		await expect(clearBarkDeviceKey(db)).resolves.toBe(1);
		expect(captured.deleted).toBeDefined();
	});

	it('bounds the input shape', () => {
		expect(normalizeBarkDeviceKeyInput('  a  ')).toBe('a');
		expect(() => normalizeBarkDeviceKeyInput('')).toThrow(BarkDeviceKeyError);
		expect(() => normalizeBarkDeviceKeyInput('k'.repeat(600))).toThrow(BarkDeviceKeyError);
	});
});

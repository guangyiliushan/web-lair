import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Route-level tests for the Bark device key actions.
 * saveBarkDeviceKey: guard first, owner-only (`notifications.bark` tier),
 * input contract before any DB write, the value is AES-256-GCM-encrypted
 * before it is stored and NEVER appears in the write payload, the audit
 * payload or the action result; `notify.key_set` when no row existed and
 * `notify.key_rotate` when one did (two-segment names the activities CHECK
 * allows), `deliver: false` so secret metadata never fans out.
 * clearBarkDeviceKey: audits `notify.key_clear` for a real removal only, 404
 * when nothing is stored.
 * The mock records the TARGET TABLE of every write and the WHERE conditions
 * of every select, so a write moved to the wrong table or a lost predicate
 * turns a test red.
 */

const { mocks, state } = vi.hoisted(() => {
	const state = {
		selectQueue: [] as unknown[][],
		selectWheres: [] as unknown[],
		insertValues: [] as unknown[],
		insertTables: [] as unknown[],
		insertError: null as Error | null,
		conflicts: [] as unknown[],
		deleteTables: [] as unknown[],
		deleteRows: [{ id: 'bark' }] as unknown[],
		deleteWheres: [] as unknown[],
		selectCount: 0
	};
	const mocks = {
		requireAdminRole: vi.fn(async () => {}),
		recordActivity: vi.fn(async (...args: unknown[]) => {
			void args;
		})
	};
	return { mocks, state };
});

vi.mock('$lib/server/db', () => {
	const db = {
		select: () => {
			state.selectCount += 1;
			return {
				from: () => ({
					where: (cond: unknown) => {
						state.selectWheres.push(cond);
						const rows = state.selectQueue.shift() ?? [];
						const pending = Promise.resolve(rows);
						return Object.assign(pending, {
							limit: async () => rows,
							orderBy: () => ({ limit: async () => rows })
						});
					}
				})
			};
		},
		insert: (table: unknown) => {
			state.insertTables.push(table);
			return {
				values: (values: unknown) => {
					state.insertValues.push(values);
					const settle = async () => {
						if (state.insertError) throw state.insertError;
					};
					return {
						onConflictDoUpdate: async (config: unknown) => {
							await settle();
							state.conflicts.push(config);
						},
						// The action awaits `insert(...).values(...)` directly (no
						// `.returning()`), so the fake has to be thenable.
						then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
							settle().then(() => resolve(undefined), reject)
					};
				}
			};
		},
		// The save path runs inside one transaction; the fake runs the
		// callback against the same recorder.
		transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(db),
		delete: (table: unknown) => {
			state.deleteTables.push(table);
			return {
				where: (cond: unknown) => {
					state.deleteWheres.push(cond);
					return { returning: async () => state.deleteRows };
				}
			};
		}
	};
	return { db };
});
// The whole barrel passes through: the real tables keep their column names
// for the write-predicate teeth; only the db CLIENT is faked.
vi.mock('$lib/server/db/system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/db/system')>();
	return { ...actual };
});
vi.mock('$lib/server/authz', () => ({ requireAdminRole: mocks.requireAdminRole }));
vi.mock('$lib/server/audit', () => ({ recordActivity: mocks.recordActivity }));
// The key is encrypted before it is stored, so the route needs a usable
// keyring. One fixed 32-byte test key, version 1.
vi.mock('$env/dynamic/private', () => ({
	env: {
		SECRETS_KEYS: `1:${Buffer.alloc(32, 7).toString('base64')}`,
		SECRETS_KEY_ACTIVE: '1'
	}
}));

import { actions } from './+page.server';
import {
	BARK_SECRET_ID,
	notificationSecrets as notificationSecretsMock
} from '$lib/server/db/system';
import { eq } from 'drizzle-orm';
import { decryptSecret, secretAad } from '$lib/server/secrets/crypto';
import { SecretError } from '$lib/server/secrets/errors';
import { parseKeyring } from '$lib/server/secrets/keyring';

const TEST_KEYRING = parseKeyring({
	keys: `1:${Buffer.alloc(32, 7).toString('base64')}`,
	active: '1'
});

const guardMock = vi.mocked(mocks.requireAdminRole);
const DEVICE_KEY = 'device-key-should-never-leak';

function makeFormData(fields: Record<string, string | string[]>) {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) {
		if (Array.isArray(value)) for (const item of value) body.append(key, item);
		else body.set(key, value);
	}
	return body;
}

function makeEvent(
	fields: Record<string, string | string[]>,
	role: 'owner' | 'admin' = 'owner',
	userOverrides: Record<string, unknown> = {}
) {
	return {
		request: new Request('http://x/admin/settings/notifications', {
			method: 'POST',
			body: makeFormData(fields)
		}),
		locals: {
			user: { id: 'admin-1', role, email: 'owner@example.com', ...userOverrides },
			admin: { userId: 'admin-1', role }
		}
	};
}

async function callAction(
	name: string,
	fields: Record<string, string | string[]>,
	role: 'owner' | 'admin' = 'owner',
	userOverrides: Record<string, unknown> = {}
) {
	try {
		const fn = (actions as unknown as Record<string, (event: never) => Promise<unknown>>)[name];
		const result = (await fn(makeEvent(fields, role, userOverrides) as never)) as Record<
			string,
			unknown
		>;
		return { result, thrown: undefined as unknown };
	} catch (thrown) {
		return { result: undefined, thrown };
	}
}

function resetState() {
	state.selectQueue = [];
	state.selectWheres = [];
	state.insertValues = [];
	state.insertTables = [];
	state.insertError = null;
	state.conflicts = [];
	state.deleteTables = [];
	state.deleteRows = [{ id: 'bark' }];
	state.deleteWheres = [];
	state.selectCount = 0;
}

describe('saveBarkDeviceKey action', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetState();
	});

	it('runs requireAdminRole first', async () => {
		guardMock.mockRejectedValueOnce(new Error('redirect: no session'));
		const { thrown } = await callAction('saveBarkDeviceKey', { deviceKey: DEVICE_KEY });
		expect(thrown).toBeInstanceOf(Error);
		expect(state.selectCount).toBe(0);
		expect(state.insertValues).toHaveLength(0);
	});

	it('is owner-only: an admin cannot write the key', async () => {
		const { thrown } = await callAction('saveBarkDeviceKey', { deviceKey: DEVICE_KEY }, 'admin');
		expect(thrown).toMatchObject({ status: 403 });
		expect(state.selectCount).toBe(0);
		expect(state.insertValues).toHaveLength(0);
	});

	it('rejects an empty or whitespace-bearing key before any DB access', async () => {
		const empty = await callAction('saveBarkDeviceKey', { deviceKey: '   ' });
		expect(empty.result).toMatchObject({ status: 400 });
		const spaced = await callAction('saveBarkDeviceKey', { deviceKey: 'key with space' });
		expect(spaced.result).toMatchObject({ status: 400 });
		expect(state.selectCount).toBe(0);
		expect(state.insertValues).toHaveLength(0);
		expect(mocks.recordActivity).not.toHaveBeenCalled();
	});

	it('encrypts the key, audits notify.key_set and never stores or returns the value', async () => {
		state.selectQueue.push([]);
		const { result } = await callAction('saveBarkDeviceKey', { deviceKey: DEVICE_KEY });
		expect(result).toMatchObject({ op: 'saveBarkDeviceKey', barkKeySaved: true });
		// The set/rotate decision reads the singleton row by id - a lost
		// predicate would turn the audit event into a guess (the select-side
		// twin of the deleteWheres teeth below).
		expect(state.selectWheres).toHaveLength(1);
		expect(state.selectWheres[0]).toEqual(eq(notificationSecretsMock.id, BARK_SECRET_ID));
		// The plaintext must not appear anywhere in the result either.
		expect(JSON.stringify(result)).not.toContain(DEVICE_KEY);
		// One write, to the secret table only.
		expect(state.insertTables).toEqual([notificationSecretsMock]);
		const values = state.insertValues[0] as Record<string, unknown>;
		expect(values).toMatchObject({ id: 'bark', keyVersion: 1, updatedBy: 'admin-1' });
		expect(String(values.ciphertext)).toMatch(/^v1:1:/);
		expect(JSON.stringify(values)).not.toContain(DEVICE_KEY);
		// The stored envelope really carries the posted key (row-bound AAD).
		const decrypted = decryptSecret(
			String(values.ciphertext),
			TEST_KEYRING.resolve,
			secretAad('notification_secrets', 'bark', 'ciphertext')
		);
		expect(decrypted.plaintext).toBe(DEVICE_KEY);
		expect(typeof values.hint).toBe('string');
		expect(String(values.hint)).not.toContain(DEVICE_KEY);
		// Audit: hint + source only, never fanned out.
		expect(mocks.recordActivity).toHaveBeenCalledTimes(1);
		const [, auditInput] = mocks.recordActivity.mock.calls[0] as [unknown, Record<string, unknown>];
		expect(auditInput).toMatchObject({
			event: 'notify.key_set',
			actorId: 'admin-1',
			deliver: false
		});
		expect(JSON.stringify(auditInput.payload)).not.toContain(DEVICE_KEY);
		expect(auditInput.payload).toMatchObject({ channel: 'bark', source: 'db' });
	});

	it('audits notify.key_rotate when a row already exists', async () => {
		state.selectQueue.push([{ id: 'bark' }]);
		const { result } = await callAction('saveBarkDeviceKey', { deviceKey: DEVICE_KEY });
		expect(result).toMatchObject({ barkKeySaved: true });
		const [, auditInput] = mocks.recordActivity.mock.calls[0] as [unknown, Record<string, unknown>];
		expect(auditInput).toMatchObject({ event: 'notify.key_rotate', deliver: false });
		expect(JSON.stringify(auditInput.payload)).not.toContain(DEVICE_KEY);
	});

	it('answers 503 when the secret store refuses the write', async () => {
		state.selectQueue.push([]);
		state.insertError = new SecretError('store_unavailable', 'no active key');
		const { result } = await callAction('saveBarkDeviceKey', { deviceKey: DEVICE_KEY });
		expect(result).toMatchObject({ status: 503 });
		expect(mocks.recordActivity).not.toHaveBeenCalled();
	});
});

describe('clearBarkDeviceKey action', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetState();
	});

	it('runs requireAdminRole first and is owner-only', async () => {
		guardMock.mockRejectedValueOnce(new Error('redirect: no session'));
		const guarded = await callAction('clearBarkDeviceKey', {});
		expect(guarded.thrown).toBeInstanceOf(Error);
		expect(state.deleteTables).toHaveLength(0);
		const admin = await callAction('clearBarkDeviceKey', {}, 'admin');
		expect(admin.thrown).toMatchObject({ status: 403 });
		expect(state.deleteTables).toHaveLength(0);
	});

	it('removes the row and audits notify.key_clear', async () => {
		const { result } = await callAction('clearBarkDeviceKey', {});
		expect(result).toMatchObject({ op: 'clearBarkDeviceKey', barkKeyCleared: true });
		expect(state.deleteTables).toEqual([notificationSecretsMock]);
		expect(state.deleteWheres).toHaveLength(1);
		expect(mocks.recordActivity).toHaveBeenCalledTimes(1);
		const [, auditInput] = mocks.recordActivity.mock.calls[0] as [unknown, Record<string, unknown>];
		expect(auditInput).toMatchObject({
			event: 'notify.key_clear',
			actorId: 'admin-1',
			deliver: false
		});
		expect(auditInput.payload).toMatchObject({ channel: 'bark', source: 'db' });
	});

	it('is a 404 with no audit row when nothing is stored', async () => {
		state.deleteRows = [];
		const { result } = await callAction('clearBarkDeviceKey', {});
		expect(result).toMatchObject({ status: 404 });
		expect(mocks.recordActivity).not.toHaveBeenCalled();
	});
});

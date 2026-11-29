import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { ZodError } from 'zod';

/**
 * Route-level tests for the two notification actions that mutate state but had
 * no route coverage (M6-08 / M6-13g): `saveNotificationPreferences` and
 * `resendNotification`.
 *
 * Both are owner-only (`notifications.preferences` / `notifications.deliveries`
 * are `owner` fields while their section is `admin`), so each test walks the
 * owner arm and the non-owner admin arm: the admin arm must throw 403 BEFORE any
 * database work, and the owner arm must write through one transaction that also
 * carries the audit row.
 *
 * The mock records the target table of every write and the `where` of every
 * predicate, so a write moved to the wrong table, a lost terminal-state filter
 * (a manual resend that requeues a live row would double-deliver) or a payload
 * field sneaking into the update set turns a test red.
 */

const { mocks, state } = vi.hoisted(() => {
	const state = {
		selectQueue: [] as unknown[][],
		selectCount: 0,
		updateTables: [] as unknown[],
		updateSets: [] as unknown[],
		updateWheres: [] as unknown[],
		updateRows: [{ id: 'updated-row' }] as unknown[],
		insertTables: [] as unknown[],
		insertValues: [] as unknown[],
		transactions: 0
	};
	const mocks = {
		requireAdminRole: vi.fn(async () => {}),
		recordActivity: vi.fn(async (...args: unknown[]) => {
			void args;
		}),
		setOption: vi.fn(async (...args: unknown[]) => {
			void args;
		}),
		getOption: vi.fn(async () => 'Etc/UTC')
	};
	return { mocks, state };
});

vi.mock('$lib/server/db', () => {
	const db = {
		select: () => {
			state.selectCount += 1;
			return {
				from: () => ({
					orderBy: () => Object.assign([], { limit: async () => [] }),
					where: () => {
						const rows = state.selectQueue.shift() ?? [];
						const pending = Promise.resolve(rows);
						return Object.assign(pending, { limit: async () => rows });
					}
				})
			};
		},
		update: (table: unknown) => {
			state.updateTables.push(table);
			return {
				set: (values: unknown) => {
					state.updateSets.push(values);
					return {
						where: (cond: unknown) => {
							state.updateWheres.push(cond);
							return { returning: async () => state.updateRows };
						}
					};
				}
			};
		},
		insert: (table: unknown) => {
			state.insertTables.push(table);
			return {
				values: async (values: unknown) => {
					state.insertValues.push(values);
				}
			};
		},
		// Both actions write config/history in one transaction; the fake runs the
		// callback against the same recorder so the audit assertions stay real.
		transaction: async (callback: (tx: unknown) => Promise<unknown>) => {
			state.transactions += 1;
			return callback(db);
		}
	};
	return { db };
});
// Keep the real tables: their column names give the rendered SQL teeth.
vi.mock('$lib/server/db/system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/db/system')>();
	return { ...actual };
});
vi.mock('$lib/server/authz', () => ({ requireAdminRole: mocks.requireAdminRole }));
vi.mock('$lib/server/audit', () => ({ recordActivity: mocks.recordActivity }));
vi.mock('$lib/server/config/options-registry', () => ({
	getOption: mocks.getOption,
	setOption: mocks.setOption
}));
vi.mock('$lib/server/mail/transport', () => ({
	isMailConfigured: () => false,
	sendMail: vi.fn()
}));
vi.mock('$env/dynamic/private', () => ({
	env: { SECRETS_KEYS: `1:${Buffer.alloc(32, 7).toString('base64')}`, SECRETS_KEY_ACTIVE: '1' }
}));

import { actions } from './+page.server';
import { notificationDeliveries } from '$lib/server/db/system/notification-delivery.schema';

const guardMock = vi.mocked(mocks.requireAdminRole);
const DELIVERY_ID = '33333333-3333-7333-8333-333333333333';

function makeFormData(fields: Record<string, string | string[]>) {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) {
		if (Array.isArray(value)) for (const item of value) body.append(key, item);
		else body.set(key, value);
	}
	return body;
}

function makeEvent(fields: Record<string, string | string[]>, role: 'owner' | 'admin' = 'owner') {
	return {
		request: new Request('http://x/admin/settings/notifications', {
			method: 'POST',
			body: makeFormData(fields)
		}),
		locals: {
			user: { id: 'admin-1', role, email: 'owner@example.com' },
			admin: { userId: 'admin-1', role }
		}
	};
}

async function callAction(
	name: string,
	fields: Record<string, string | string[]>,
	role: 'owner' | 'admin' = 'owner'
) {
	try {
		const fn = (actions as unknown as Record<string, (event: never) => Promise<unknown>>)[name];
		const result = (await fn(makeEvent(fields, role) as never)) as Record<string, unknown>;
		return { result, thrown: undefined as unknown };
	} catch (thrown) {
		return { result: undefined, thrown };
	}
}

/** Rendered SQL of a recorded where-condition (lowercased for contains). */
function sqlOf(cond: unknown): string {
	return new PgDialect().sqlToQuery(cond as SQL).sql.toLowerCase();
}

/** Bind parameters of a recorded where-condition (inArray values live here). */
function paramsOf(cond: unknown): unknown[] {
	return new PgDialect().sqlToQuery(cond as SQL).params;
}

function resetState() {
	state.selectQueue = [];
	state.selectCount = 0;
	state.updateTables = [];
	state.updateSets = [];
	state.updateWheres = [];
	state.updateRows = [{ id: DELIVERY_ID }];
	state.insertTables = [];
	state.insertValues = [];
	state.transactions = 0;
}

describe('saveNotificationPreferences', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetState();
	});

	it('runs requireAdminRole first', async () => {
		guardMock.mockRejectedValueOnce(new Error('redirect: no session'));
		const { thrown } = await callAction('saveNotificationPreferences', {});
		expect(thrown).toBeInstanceOf(Error);
		expect(state.transactions).toBe(0);
		expect(mocks.setOption).not.toHaveBeenCalled();
	});

	it('refuses a non-owner admin before any write (owner-only field)', async () => {
		const { thrown } = await callAction('saveNotificationPreferences', {}, 'admin');
		// assertSettingWrite throws a SvelteKit HttpError with status 403.
		expect((thrown as { status?: number }).status).toBe(403);
		expect(state.transactions).toBe(0);
		expect(mocks.setOption).not.toHaveBeenCalled();
		expect(mocks.recordActivity).not.toHaveBeenCalled();
	});

	it('derives every group from the checkbox fields (absence means off) and audits the write', async () => {
		const { result } = await callAction('saveNotificationPreferences', {
			comment_email: 'on',
			ops_bark: 'on'
		});
		expect(result).toMatchObject({ op: 'saveNotificationPreferences', saved: true });
		expect(mocks.setOption).toHaveBeenCalledTimes(1);
		expect(mocks.setOption.mock.calls[0]![0]).toBe('notifications.preferences');
		expect(mocks.setOption.mock.calls[0]![1]).toEqual({
			comment: { email: true, bark: false },
			job: { email: false, bark: false },
			ops: { email: false, bark: true }
		});
		// The audit row rides the same transaction as the write.
		expect(state.transactions).toBe(1);
		expect(mocks.recordActivity).toHaveBeenCalledTimes(1);
		expect(mocks.recordActivity.mock.calls[0]![1]).toMatchObject({
			event: 'notification.preferences',
			actorId: 'admin-1',
			deliver: false
		});
		expect((mocks.recordActivity.mock.calls[0]![1] as { payload: unknown }).payload).toEqual({
			comment: { email: true, bark: false },
			job: { email: false, bark: false },
			ops: { email: false, bark: true }
		});
	});

	it('maps an invalid payload to 400 and leaves no audit row', async () => {
		mocks.setOption.mockRejectedValueOnce(
			new ZodError([{ code: 'custom', path: [], message: 'bad' }])
		);
		const { result, thrown } = await callAction('saveNotificationPreferences', {});
		expect(thrown).toBeUndefined();
		expect(result).toMatchObject({ status: 400, data: { op: 'saveNotificationPreferences' } });
		expect(mocks.recordActivity).not.toHaveBeenCalled();
	});

	it('rethrows an infrastructure failure (SvelteKit answers 500, not "bad request")', async () => {
		mocks.setOption.mockRejectedValueOnce(new Error('connection terminated'));
		const { result, thrown } = await callAction('saveNotificationPreferences', {});
		expect(result).toBeUndefined();
		expect((thrown as Error).message).toBe('connection terminated');
		expect(mocks.recordActivity).not.toHaveBeenCalled();
	});
});

describe('resendNotification', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetState();
	});

	it('runs requireAdminRole first', async () => {
		guardMock.mockRejectedValueOnce(new Error('redirect: no session'));
		const { thrown } = await callAction('resendNotification', { id: DELIVERY_ID });
		expect(thrown).toBeInstanceOf(Error);
		expect(state.updateSets).toHaveLength(0);
	});

	it('refuses a non-owner admin before any write (owner-only field)', async () => {
		const { thrown } = await callAction('resendNotification', { id: DELIVERY_ID }, 'admin');
		expect((thrown as { status?: number }).status).toBe(403);
		expect(state.updateSets).toHaveLength(0);
		expect(state.transactions).toBe(0);
	});

	it('rejects a malformed id before touching the db', async () => {
		const { result } = await callAction('resendNotification', { id: 'not-a-uuid' });
		expect(result).toMatchObject({ status: 400, data: { op: 'resendNotification' } });
		expect(state.transactions).toBe(0);
		expect(mocks.recordActivity).not.toHaveBeenCalled();
	});

	it('requeues the SAME row: fresh attempt budget, cleared terminal fields, no payload rewrite', async () => {
		const { result } = await callAction('resendNotification', { id: DELIVERY_ID });
		expect(result).toMatchObject({ op: 'resendNotification', resent: true, id: DELIVERY_ID });
		// Same row, no copy: nothing is inserted.
		expect(state.insertTables).toHaveLength(0);
		expect(state.transactions).toBe(1);
		// The second update in the whole module is this one; the first write is
		// the requeue itself, so assert on it directly.
		expect(state.updateTables.length).toBeGreaterThanOrEqual(1);
		const set = state.updateSets[0] as Record<string, unknown>;
		expect(set.status).toBe('queued');
		expect(set.attempts).toBe(0);
		expect(set.responseCode).toBeNull();
		expect(set.error).toBeNull();
		expect(set.sentAt).toBeNull();
		expect(set.nextAttemptAt).toBeInstanceOf(Date);
		// The payload is the notification body; a resend must not rewrite it.
		expect(set).not.toHaveProperty('payload');
		expect(set).not.toHaveProperty('eventType');
		expect(set).not.toHaveProperty('eventKey');
	});

	it('only requeues a terminal row (queued rows are not double-delivered)', async () => {
		await callAction('resendNotification', { id: DELIVERY_ID });
		const where = sqlOf(state.updateWheres[0]);
		expect(where).toContain('"notification_deliveries"."id"');
		expect(where).toContain('"notification_deliveries"."status"');
		// Both terminal states are accepted; `queued` is excluded. The values are
		// bind parameters (`in ($2, $3)`), so assert on them, not on the SQL text.
		const params = paramsOf(state.updateWheres[0]);
		expect(params).toContain('failed');
		expect(params).toContain('sent');
		expect(params).not.toContain('queued');
	});

	it('writes the delivery row and its audit row in one transaction', async () => {
		await callAction('resendNotification', { id: DELIVERY_ID });
		expect(state.transactions).toBe(1);
		expect(mocks.recordActivity).toHaveBeenCalledTimes(1);
		expect(mocks.recordActivity.mock.calls[0]![1]).toMatchObject({
			event: 'notification.resend',
			actorId: 'admin-1',
			deliver: false,
			payload: { deliveryId: DELIVERY_ID }
		});
	});

	it('answers 400 when the row is no longer requeueable (status changed under the click)', async () => {
		state.updateRows = [];
		const { result } = await callAction('resendNotification', { id: DELIVERY_ID });
		expect(result).toMatchObject({ status: 400, data: { op: 'resendNotification' } });
		expect(mocks.recordActivity).not.toHaveBeenCalled();
	});

	it('keeps the update scoped to notification_deliveries', async () => {
		await callAction('resendNotification', { id: DELIVERY_ID });
		expect(state.updateTables[0]).toBe(notificationDeliveries);
	});
});

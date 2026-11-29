import { describe, expect, it, vi } from 'vitest';
import { deliverNotification } from './delivery';
import type { JobsDb } from '../jobs/types';
import type { AdapterResult } from './adapters/types';
import type { BarkAdapterDeps } from './adapters/bark';
import type { SecretDb } from '../secrets/resolver';

/**
 * Delivery loop teeth: the claim hands back one due row, the
 * outcome mapping is exact (sent / queued+delay / terminal failed), and the
 * retry schedule is the documented 1m/5m/15m.
 */
interface FakeDeliveryRow {
	id: string;
	eventType: string;
	eventKey: string;
	channel: string;
	attempts: number;
	payload: Record<string, unknown> | null;
}

function fakeDeliveryDb(options: {
	claims: Array<FakeDeliveryRow[]>;
	ownerEmail?: string | null;
	ownerLookupError?: boolean;
}) {
	const state = {
		updates: [] as Array<Record<string, unknown>>,
		selects: 0,
		nestedTransactions: 0,
		savepointSelects: 0
	};
	const chain = (result: unknown[]) => {
		const promise = Promise.resolve(result);
		const node: unknown = new Proxy(
			{},
			{
				get(_target, prop) {
					if (prop === 'then') return promise.then.bind(promise);
					return () => node;
				}
			}
		);
		return node;
	};
	const makeTx = (isSavepoint: boolean) => ({
		select: () => {
			state.selects += 1;
			if (isSavepoint) state.savepointSelects += 1;
			// Odd calls are the claim; the email path's owner lookup is even.
			const isClaim = state.selects % 2 === 1 || !options.ownerEmail;
			if (!isClaim && options.ownerLookupError) throw new Error('user table unavailable');
			const rows = isClaim ? (options.claims.shift() ?? []) : [{ email: options.ownerEmail }];
			return chain(rows);
		},
		// Nested transaction = SAVEPOINT; the owner lookup and the Bark key
		// resolution run inside one so a failing read cannot poison the claim
		// transaction. The nested client is DISTINCT so a test can assert a
		// read went through a savepoint (real PG aborts are not reproducible
		// in this harness).
		transaction: async <T>(fn: (client: unknown) => Promise<T>): Promise<T> => {
			state.nestedTransactions += 1;
			return fn(makeTx(true));
		},
		update: () => ({
			set: (values: Record<string, unknown>) => {
				state.updates.push(values);
				return { where: () => Promise.resolve([]) };
			}
		})
	});
	const tx = makeTx(false);
	const db = {
		transaction: async <T>(fn: (client: unknown) => Promise<T>): Promise<T> => fn(tx)
	} as unknown as JobsDb;
	return { db, state };
}

const NOW = new Date('2026-11-16T10:00:00.000Z');
const deps = (now: Date = NOW) => ({ now: () => now, log: vi.fn() });

function barkRow(overrides: Partial<FakeDeliveryRow> = {}): FakeDeliveryRow {
	return {
		id: 'delivery-1',
		eventType: 'comment.pending',
		eventKey: 'comment:1111',
		channel: 'bark',
		attempts: 0,
		payload: { title: 'New comment', body: 'hello' },
		...overrides
	};
}

const ok: AdapterResult = { ok: true, responseCode: 200 };
const retryable: AdapterResult = {
	ok: false,
	permanent: false,
	error: 'HTTP 503',
	responseCode: 503
};
const permanent: AdapterResult = {
	ok: false,
	permanent: true,
	error: 'bark code 400',
	responseCode: 200
};

describe('deliverNotification', () => {
	it('returns null when nothing is due', async () => {
		const { db } = fakeDeliveryDb({ claims: [[]] });
		expect(await deliverNotification(db, deps())).toBeNull();
	});

	it('marks a successful send `sent` with sent_at and attempts+1', async () => {
		const { db, state } = fakeDeliveryDb({ claims: [[barkRow()]] });
		const outcome = await deliverNotification(db, {
			...deps(),
			sendBark: async () => ok
		});
		expect(outcome).toBe('sent');
		expect(state.updates).toHaveLength(1);
		expect(state.updates[0]).toMatchObject({
			status: 'sent',
			attempts: 1,
			responseCode: 200,
			error: null,
			sentAt: NOW
		});
	});

	it('re-queues a retryable failure with the 1m delay', async () => {
		const { db, state } = fakeDeliveryDb({ claims: [[barkRow()]] });
		const outcome = await deliverNotification(db, {
			...deps(),
			sendBark: async () => retryable
		});
		expect(outcome).toBe('retried');
		expect(state.updates[0]).toMatchObject({ status: 'queued', attempts: 1, responseCode: 503 });
		expect(state.updates[0].nextAttemptAt).toEqual(new Date(NOW.getTime() + 60_000));
	});

	it('uses the 5m delay after the second failure', async () => {
		const { db, state } = fakeDeliveryDb({ claims: [[barkRow({ attempts: 1 })]] });
		await deliverNotification(db, { ...deps(), sendBark: async () => retryable });
		expect(state.updates[0].nextAttemptAt).toEqual(new Date(NOW.getTime() + 300_000));
	});

	it('uses the 15m delay after the third failure', async () => {
		const { db, state } = fakeDeliveryDb({ claims: [[barkRow({ attempts: 2 })]] });
		await deliverNotification(db, { ...deps(), sendBark: async () => retryable });
		expect(state.updates[0]).toMatchObject({ status: 'queued', attempts: 3 });
		expect(state.updates[0].nextAttemptAt).toEqual(new Date(NOW.getTime() + 900_000));
	});

	it('turns the fourth retryable failure terminal', async () => {
		const { db, state } = fakeDeliveryDb({ claims: [[barkRow({ attempts: 3 })]] });
		const outcome = await deliverNotification(db, { ...deps(), sendBark: async () => retryable });
		expect(outcome).toBe('failed');
		expect(state.updates[0]).toMatchObject({ status: 'failed', attempts: 4, sentAt: null });
	});

	it('turns a permanent failure terminal on the first attempt', async () => {
		const { db, state } = fakeDeliveryDb({ claims: [[barkRow()]] });
		const outcome = await deliverNotification(db, { ...deps(), sendBark: async () => permanent });
		expect(outcome).toBe('failed');
		expect(state.updates[0]).toMatchObject({ status: 'failed', attempts: 1 });
	});

	it('treats a throwing adapter as retryable instead of wedging the segment', async () => {
		const { db, state } = fakeDeliveryDb({ claims: [[barkRow()]] });
		const outcome = await deliverNotification(db, {
			...deps(),
			sendBark: async () => {
				throw new Error('adapter exploded on https://bark.example/push?key=secret-key');
			}
		});
		expect(outcome).toBe('retried');
		expect(state.updates[0].status).toBe('queued');
		expect(String(state.updates[0].error)).not.toContain('secret-key');
	});

	it('resolves the Bark device key through a nested transaction (savepoint)', async () => {
		const { db, state } = fakeDeliveryDb({ claims: [[barkRow()]] });
		// The real adapter resolves the key through the `db` seam on every
		// send. The read must go through a nested transaction so a store
		// failure (relation missing pre-migration, permission denied) rolls
		// back to its savepoint instead of aborting the claim transaction
		// and wedging finalize's UPDATE. The mock harness cannot reproduce a
		// real PG abort (25P02), so this asserts the savepoint plumbing.
		const sendBark = vi.fn(async (_payload: unknown, barkDeps?: BarkAdapterDeps) => {
			const store = barkDeps?.db as SecretDb;
			await store.select({}).from({}).where({}).limit(1);
			return ok;
		});
		const outcome = await deliverNotification(db, { ...deps(), sendBark });
		expect(outcome).toBe('sent');
		expect(state.nestedTransactions).toBe(1);
		expect(state.savepointSelects).toBe(1);
		expect(state.updates[0]).toMatchObject({ status: 'sent' });
	});

	it('delivers email to the owner address resolved in the same transaction', async () => {
		const row = barkRow({ channel: 'email' });
		const { db } = fakeDeliveryDb({ claims: [[row], []], ownerEmail: 'owner@lair.example' });
		const sendEmail = vi.fn(async () => ok);
		const outcome = await deliverNotification(db, { ...deps(), sendEmail });
		expect(outcome).toBe('sent');
		expect(sendEmail).toHaveBeenCalledWith('owner@lair.example', row.payload, expect.anything());
	});

	it('records a retryable attempt when the owner lookup fails (the claim tx survives)', async () => {
		const row = barkRow({ channel: 'email' });
		const { db, state } = fakeDeliveryDb({
			claims: [[row]],
			ownerEmail: 'owner@lair.example',
			ownerLookupError: true
		});
		const sendEmail = vi.fn(async () => ok);
		const outcome = await deliverNotification(db, { ...deps(), sendEmail });
		expect(outcome).toBe('retried');
		expect(sendEmail).not.toHaveBeenCalled();
		expect(state.updates[0]).toMatchObject({ status: 'queued', attempts: 1 });
		expect(String(state.updates[0].error)).toContain('owner lookup failed');
	});

	it('records a missing owner as a permanent failure (nothing will ever accept it)', async () => {
		const row = barkRow({ channel: 'email' });
		const { db, state } = fakeDeliveryDb({ claims: [[row]], ownerEmail: null });
		const sendEmail = vi.fn(async (owner: string | null) =>
			owner
				? ok
				: ({ ok: false, permanent: true, error: 'no owner', responseCode: null } as AdapterResult)
		);
		const outcome = await deliverNotification(db, { ...deps(), sendEmail });
		expect(outcome).toBe('failed');
		expect(state.updates[0].status).toBe('failed');
	});
});

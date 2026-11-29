import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Pure helpers of the subscription service. The DB state machine is
 * exercised end-to-end by `e2e/subscribe.e2e.ts` against the real schema; here
 * we pin the input contract so a loosened regex cannot slip through.
 */
const { dbStub, envStub, suppressionMocks } = vi.hoisted(() => ({
	dbStub: {
		select: vi.fn(),
		insert: vi.fn(),
		update: vi.fn(),
		delete: vi.fn(),
		transaction: vi.fn()
	},
	envStub: {} as Record<string, string | undefined>,
	suppressionMocks: {
		suppressionReason: vi.fn(),
		suppressionHashes: vi.fn(),
		suppress: vi.fn(),
		liftUnsubscribedSuppression: vi.fn()
	}
}));
vi.mock('$lib/server/db', () => ({ db: dbStub }));
vi.mock('$lib/server/db/system', () => ({
	subscriptions: { tokenHash: 'token_hash', unsubscribeHash: 'unsubscribe_hash' },
	emailSuppressions: {}
}));
vi.mock('$env/dynamic/private', () => ({ env: envStub }));
vi.mock('./suppressions', () => suppressionMocks);
// The service builds predicates only; the chain stubs ignore their arguments.
vi.mock('drizzle-orm', () => ({
	eq: (column: unknown, value: unknown) => ({ op: 'eq', column, value }),
	and: (...parts: unknown[]) => ({ op: 'and', parts }),
	or: (...parts: unknown[]) => ({ op: 'or', parts }),
	ne: (column: unknown, value: unknown) => ({ op: 'ne', column, value }),
	gte: (column: unknown, value: unknown) => ({ op: 'gte', column, value }),
	isNull: (column: unknown) => ({ op: 'isNull', column }),
	sql: Object.assign(
		(strings: TemplateStringsArray, ...values: unknown[]) => ({ op: 'sql', strings, values }),
		{
			join: (parts: unknown[], separator: unknown) => ({ op: 'sql.join', parts, separator })
		}
	)
}));

import {
	confirmSubscription,
	discardPendingToken,
	isSubscriptionLang,
	isSubscriptionToken,
	normalizeEmail,
	requestSubscription,
	restoreSubscription,
	subscribeAddressKey,
	subscriptionByToken,
	subscriptionByUnsubscribeToken,
	subscriptionTokenTtlMs,
	unsubscribe,
	unsubscribeTokenFor
} from './subscriptions';
import {
	deriveSubscriptionToken,
	deriveUnsubscribeToken,
	hashSubscriptionToken,
	newSubscriptionNonce
} from './subscription-token';

/** Derivation secret used by the service under test. */
const TOKEN_SECRET = Buffer.alloc(32, 5).toString('base64');

/** A distinct object so a suppression write outside the transaction fails. */
const txStub = {
	select: dbStub.select,
	insert: dbStub.insert,
	update: dbStub.update,
	delete: dbStub.delete,
	transaction: dbStub.transaction
};

describe('subscription input contract', () => {
	it('normalizes case and surrounding whitespace', () => {
		expect(normalizeEmail('  Reader@Example.COM ')).toBe('reader@example.com');
	});

	it('rejects malformed addresses', () => {
		for (const value of ['', ' ', 'no-at-sign', 'a@b', 'a b@c.d', '@example.com', 'a@.com']) {
			expect(normalizeEmail(value)).toBeNull();
		}
	});

	it('rejects addresses longer than 254 characters', () => {
		const local = 'a'.repeat(250);
		expect(normalizeEmail(`${local}@example.com`)).toBeNull();
	});

	it('derives 43-character tokens from a random nonce', () => {
		const nonce = newSubscriptionNonce();
		const key = Buffer.from(TOKEN_SECRET, 'base64');
		const token = deriveSubscriptionToken(nonce, key);
		expect(nonce).toHaveLength(43);
		expect(token).toHaveLength(43);
		expect(isSubscriptionToken(token)).toBe(true);
		expect(deriveSubscriptionToken(newSubscriptionNonce(), key)).not.toBe(token);
		// Deterministic for a given (nonce, key): that is what lets the service
		// re-derive the mailed link instead of storing it.
		expect(deriveSubscriptionToken(nonce, key)).toBe(token);
		expect(deriveSubscriptionToken(nonce, Buffer.alloc(32, 6))).not.toBe(token);
	});

	it('rejects tokens that are not 43 base64url characters', () => {
		expect(isSubscriptionToken('')).toBe(false);
		expect(isSubscriptionToken('short')).toBe(false);
		expect(isSubscriptionToken('a'.repeat(43))).toBe(true);
		expect(isSubscriptionToken('a'.repeat(42) + '!')).toBe(false);
	});

	it('accepts only the three site languages', () => {
		expect(isSubscriptionLang('en')).toBe(true);
		expect(isSubscriptionLang('zh-cn')).toBe(true);
		expect(isSubscriptionLang('ja')).toBe(true);
		expect(isSubscriptionLang('de')).toBe(false);
	});
});

function updateRows(rows: unknown[]) {
	return { set: () => ({ where: () => ({ returning: async () => rows }) }) };
}
function selectRows(rows: unknown[]) {
	return { from: () => ({ where: () => ({ limit: async () => rows }) }) };
}
function selectCapture(rows: unknown[]) {
	const wheres: unknown[] = [];
	return {
		wheres,
		chain: {
			from: () => ({
				where: (predicate: unknown) => {
					wheres.push(predicate);
					return { limit: async () => rows };
				}
			})
		}
	};
}
function deleteRows(rows: unknown[]) {
	return { where: () => ({ returning: async () => rows }) };
}
function updateWhereCapture() {
	const sets: unknown[] = [];
	const wheres: unknown[] = [];
	return {
		sets,
		wheres,
		chain: {
			set: (values: unknown) => {
				sets.push(values);
				return {
					where: (predicate: unknown) => {
						wheres.push(predicate);
						return { returning: async () => [] };
					}
				};
			}
		}
	};
}

beforeEach(() => {
	for (const fn of Object.values(dbStub)) fn.mockReset();
	dbStub.transaction.mockImplementation(async (fn: (tx: typeof dbStub) => unknown) => fn(txStub));
	suppressionMocks.suppressionReason.mockReset();
	suppressionMocks.suppressionReason.mockResolvedValue(null);
	suppressionMocks.suppressionHashes.mockReset();
	suppressionMocks.suppressionHashes.mockReturnValue([{ version: 1, hash: 'hash-reader' }]);
	suppressionMocks.suppress.mockReset();
	suppressionMocks.suppress.mockResolvedValue(undefined);
	suppressionMocks.liftUnsubscribedSuppression.mockReset();
	suppressionMocks.liftUnsubscribedSuppression.mockResolvedValue(undefined);
	delete envStub.SUBSCRIBE_HMAC_KEY;
	envStub.SUBSCRIBE_TOKEN_SECRET = TOKEN_SECRET;
});

describe('subscription transitions (stubbed db)', () => {
	const TOKEN = 'a'.repeat(43);
	/** A row the pre-read sees as confirmable: pending and inside the TTL. */
	const pendingRow = { email: 'a@b.c', status: 'pending', updatedAt: new Date() };

	it('confirm reports the state a zero-row update actually left behind', async () => {
		// The pre-read sees a pending row, but the guarded write loses to a
		// concurrent unsubscribe: the reported outcome comes from the re-read.
		dbStub.select.mockReturnValueOnce(selectRows([pendingRow]));
		dbStub.update.mockReturnValueOnce(updateRows([]));
		dbStub.select.mockReturnValueOnce(
			selectRows([{ id: 's1', status: 'unsubscribed', email: 'a@b.c' }])
		);
		expect(await confirmSubscription(TOKEN)).toBe('unsubscribed');

		dbStub.select.mockReturnValueOnce(selectRows([]));
		dbStub.select.mockReturnValueOnce(selectRows([]));
		expect(await confirmSubscription(TOKEN)).toBe('invalid');
	});

	it('confirm reports subscribed only when a row was written', async () => {
		dbStub.select.mockReturnValueOnce(selectRows([pendingRow]));
		dbStub.update.mockReturnValueOnce(updateRows([{ id: 1 }]));
		expect(await confirmSubscription(TOKEN)).toBe('subscribed');
	});

	it('confirm lifts a soft suppression when the write returns the address', async () => {
		dbStub.select.mockReturnValueOnce(selectRows([pendingRow]));
		dbStub.update.mockReturnValueOnce(updateRows([{ id: 1, email: 'reader@example.com' }]));
		expect(await confirmSubscription(TOKEN)).toBe('subscribed');
		expect(suppressionMocks.liftUnsubscribedSuppression).toHaveBeenCalledWith(
			'reader@example.com',
			txStub
		);
	});

	it('refuses a pending link whose address hard-bounced after the mail went out (F-07)', async () => {
		dbStub.select.mockReturnValueOnce(selectRows([pendingRow]));
		suppressionMocks.suppressionReason.mockResolvedValueOnce('bounced');

		expect(await confirmSubscription(TOKEN)).toBe('blocked');
		// Blocked means blocked: no write, no suppression lift.
		expect(dbStub.update).not.toHaveBeenCalled();
		expect(suppressionMocks.liftUnsubscribedSuppression).not.toHaveBeenCalled();
		// The check runs on the transaction handle, so the read sees the same
		// snapshot the write would.
		expect(suppressionMocks.suppressionReason).toHaveBeenCalledWith('a@b.c', txStub);
	});

	it('reports blocked when the in-update guard wins over a stale pre-read', async () => {
		dbStub.select.mockReturnValueOnce(selectRows([pendingRow]));
		// The pre-read misses the bounce; the UPDATE's NOT EXISTS guard sees it
		// (zero rows) and the post-read classifies the loss as blocked.
		suppressionMocks.suppressionReason.mockResolvedValueOnce(null).mockResolvedValueOnce('bounced');
		dbStub.update.mockReturnValueOnce(updateRows([]));

		expect(await confirmSubscription(TOKEN)).toBe('blocked');
		expect(suppressionMocks.suppressionReason).toHaveBeenCalledTimes(2);
	});

	it('refuses a pending link after a spam complaint', async () => {
		dbStub.select.mockReturnValueOnce(selectRows([pendingRow]));
		suppressionMocks.suppressionReason.mockResolvedValueOnce('complained');

		expect(await confirmSubscription(TOKEN)).toBe('blocked');
		expect(dbStub.update).not.toHaveBeenCalled();
	});

	it('still confirms over a soft unsubscribe record (the click is the new consent)', async () => {
		dbStub.select.mockReturnValueOnce(selectRows([pendingRow]));
		suppressionMocks.suppressionReason.mockResolvedValueOnce('unsubscribed');
		dbStub.update.mockReturnValueOnce(updateRows([{ id: 1, email: 'a@b.c' }]));

		expect(await confirmSubscription(TOKEN)).toBe('subscribed');
		expect(suppressionMocks.liftUnsubscribedSuppression).toHaveBeenCalledWith('a@b.c', txStub);
	});

	it('unsubscribe deletes a pending row and records the suppression in one transaction', async () => {
		dbStub.delete.mockReturnValueOnce(deleteRows([{ email: 'a@b.c' }]));
		expect(await unsubscribe(TOKEN)).toBe('unsubscribed');
		expect(dbStub.transaction).toHaveBeenCalledTimes(1);
		expect(suppressionMocks.suppress).toHaveBeenCalledWith(
			'a@b.c',
			'unsubscribed',
			'unsubscribe-page',
			txStub
		);
	});

	it('unsubscribe updates a confirmed row and records the suppression', async () => {
		dbStub.delete.mockReturnValueOnce(deleteRows([]));
		dbStub.update.mockReturnValueOnce(updateRows([{ email: 'a@b.c' }]));
		expect(await unsubscribe(TOKEN)).toBe('unsubscribed');
		expect(suppressionMocks.suppress).toHaveBeenCalledWith(
			'a@b.c',
			'unsubscribed',
			'unsubscribe-page',
			txStub
		);
	});

	it('unsubscribe reports already-unsubscribed and repairs the suppression row', async () => {
		dbStub.delete.mockReturnValueOnce(deleteRows([]));
		dbStub.update.mockReturnValueOnce(updateRows([]));
		dbStub.select.mockReturnValueOnce(selectRows([{ status: 'unsubscribed', email: 'a@b.c' }]));
		expect(await unsubscribe(TOKEN)).toBe('already-unsubscribed');
		expect(suppressionMocks.suppress).toHaveBeenCalledWith(
			'a@b.c',
			'unsubscribed',
			'unsubscribe-page',
			txStub
		);
	});

	it('unsubscribe reports invalid when both guarded writes and the read miss', async () => {
		dbStub.delete.mockReturnValueOnce(deleteRows([]));
		dbStub.update.mockReturnValueOnce(updateRows([]));
		dbStub.select.mockReturnValueOnce(selectRows([]));
		expect(await unsubscribe(TOKEN)).toBe('invalid');
		expect(suppressionMocks.suppress).not.toHaveBeenCalled();
	});

	it('a lost resubmit CAS returns the winner token without sending', async () => {
		const stale = new Date(Date.now() - 60 * 60 * 1000);
		const winnerNonce = 'w'.repeat(43);
		dbStub.select
			.mockReturnValueOnce(
				selectRows([
					{
						id: 1,
						status: 'pending',
						tokenNonce: 'o'.repeat(43),
						tokenHash: 'a'.repeat(64),
						updatedAt: stale
					}
				])
			)
			.mockReturnValueOnce(
				selectRows([
					{
						id: 1,
						status: 'pending',
						tokenNonce: winnerNonce,
						tokenHash: 'b'.repeat(64)
					}
				])
			);
		const capture = updateWhereCapture();
		dbStub.update.mockReturnValueOnce(capture.chain);
		await expect(
			requestSubscription({ email: 'a@b.c', lang: 'en', source: 'footer' })
		).resolves.toEqual({
			kind: 'pending',
			token: deriveSubscriptionToken(winnerNonce, Buffer.from(TOKEN_SECRET, 'base64')),
			send: false
		});

		// The CAS compares the token hash — the only credential column left;
		const guard = capture.wheres[0] as { op: string; parts: unknown[] };
		expect(guard.op).toBe('and');
		expect(guard.parts).toEqual(
			expect.arrayContaining([expect.objectContaining({ op: 'eq', value: 'a'.repeat(64) })])
		);
	});

	it('refuses a hard-bounced address without touching the subscription row', async () => {
		suppressionMocks.suppressionReason.mockResolvedValueOnce('bounced');
		await expect(
			requestSubscription({ email: 'a@b.c', lang: 'en', source: 'footer' })
		).resolves.toEqual({ kind: 'suppressed' });
		expect(dbStub.select).not.toHaveBeenCalled();
	});

	it('allows a self-submitted form after a soft unsubscribe (D-1)', async () => {
		suppressionMocks.suppressionReason.mockResolvedValueOnce('unsubscribed');
		dbStub.select.mockReturnValueOnce(selectRows([]));
		dbStub.insert.mockReturnValueOnce({ values: async () => undefined });
		await expect(
			requestSubscription({ email: 'a@b.c', lang: 'en', source: 'footer' })
		).resolves.toMatchObject({ kind: 'pending', send: true });
	});

	it('discard deletes only through a guarded where clause', async () => {
		dbStub.delete.mockReturnValueOnce({ where: vi.fn(async () => undefined) });
		await discardPendingToken(TOKEN);
		expect(dbStub.delete).toHaveBeenCalledTimes(1);
	});
});

describe('token lookups (F-13)', () => {
	const HASH_TOKEN = 'a'.repeat(43);

	it('hashes deterministically to 64 hex characters', async () => {
		const { hashSubscriptionToken } = await import('./subscription-token');
		const one = hashSubscriptionToken(HASH_TOKEN);
		expect(one).toMatch(/^[0-9a-f]{64}$/);
		expect(hashSubscriptionToken(HASH_TOKEN)).toBe(one);
		expect(hashSubscriptionToken('b'.repeat(43))).not.toBe(one);
	});

	it('reads by hash only and never falls back to a plaintext column', async () => {
		const capture = selectCapture([
			{
				id: 's1',
				status: 'pending',
				email: 'a@b.c',
				tokenNonce: 'n'.repeat(43),
				tokenHash: hashSubscriptionToken(HASH_TOKEN),
				updatedAt: new Date()
			}
		]);
		dbStub.select.mockReturnValueOnce(capture.chain);
		expect(await subscriptionByToken(HASH_TOKEN)).toMatchObject({ id: 's1', status: 'pending' });
		expect(dbStub.select).toHaveBeenCalledTimes(1);
		expect(capture.wheres[0]).toMatchObject({
			op: 'eq',
			value: hashSubscriptionToken(HASH_TOKEN)
		});
	});

	it('accepts a stable unsubscribe token across both hash columns', async () => {
		const stable = 'b'.repeat(43);
		const capture = selectCapture([
			{ id: 's1', status: 'subscribed', email: 'a@b.c', updatedAt: new Date() }
		]);
		dbStub.select.mockReturnValueOnce(capture.chain);
		expect(await subscriptionByUnsubscribeToken(stable)).toMatchObject({
			id: 's1',
			status: 'subscribed'
		});
		const predicate = capture.wheres[0] as { op: string; parts: { column: string }[] };
		expect(predicate.op).toBe('or');
		expect(predicate.parts.map((part) => part.column)).toEqual(['token_hash', 'unsubscribe_hash']);
	});

	it('rejects an unknown token with a single failing lookup', async () => {
		dbStub.select.mockReturnValueOnce(selectRows([]));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await subscriptionByToken(HASH_TOKEN)).toBeNull();
		expect(dbStub.select).toHaveBeenCalledTimes(1);
		expect(dbStub.update).not.toHaveBeenCalled();
		warn.mockRestore();
	});
});

describe('confirmation token TTL', () => {
	const TTL_TOKEN = 'a'.repeat(43);

	it('defaults to 24h and ignores nonsense values', () => {
		const oneDay = 24 * 60 * 60 * 1000;
		expect(subscriptionTokenTtlMs(undefined)).toBe(oneDay);
		expect(subscriptionTokenTtlMs('')).toBe(oneDay);
		expect(subscriptionTokenTtlMs('0')).toBe(oneDay);
		expect(subscriptionTokenTtlMs('-1')).toBe(oneDay);
		expect(subscriptionTokenTtlMs('nope')).toBe(oneDay);
		expect(subscriptionTokenTtlMs('0.5')).toBe(oneDay);
		expect(subscriptionTokenTtlMs('1e-3')).toBe(oneDay);
		expect(subscriptionTokenTtlMs('2')).toBe(2 * oneDay);
	});

	it('clamps an over-long env value to 72h and warns once', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(subscriptionTokenTtlMs('7')).toBe(3 * 24 * 60 * 60 * 1000);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('72h'));
		expect(subscriptionTokenTtlMs('7')).toBe(3 * 24 * 60 * 60 * 1000);
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it('marks a stale pending row expired but leaves a fresh one alone', async () => {
		const stale = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
		dbStub.select.mockReturnValueOnce(
			selectRows([
				{ id: 's1', status: 'pending', email: 'a@b.c', token: TTL_TOKEN, updatedAt: stale }
			])
		);
		expect(await subscriptionByToken(TTL_TOKEN)).toEqual({
			id: 's1',
			status: 'pending',
			email: 'a@b.c',
			expired: true
		});

		dbStub.select.mockReturnValueOnce(
			selectRows([
				{
					id: 's1',
					status: 'pending',
					email: 'a@b.c',
					token: TTL_TOKEN,
					updatedAt: new Date(Date.now() - 60_000)
				}
			])
		);
		expect(await subscriptionByToken(TTL_TOKEN)).toEqual({
			id: 's1',
			status: 'pending',
			email: 'a@b.c',
			expired: false
		});
	});

	it('reports expired (not invalid) when the guarded confirm misses on age', async () => {
		const staleRow = {
			status: 'pending',
			email: 'a@b.c',
			token: TTL_TOKEN,
			updatedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
		};
		// The pre-read already refuses a stale row; the re-read names the reason.
		dbStub.select.mockReturnValueOnce(selectRows([staleRow]));
		dbStub.select.mockReturnValueOnce(selectRows([staleRow]));
		expect(await confirmSubscription(TTL_TOKEN)).toBe('expired');
		expect(dbStub.update).not.toHaveBeenCalled();
	});

	it('a resubmit rotates a stale pending row and sends a fresh link', async () => {
		dbStub.select.mockReturnValueOnce(
			selectRows([
				{
					id: 1,
					status: 'pending',
					tokenNonce: 'p'.repeat(43),
					tokenHash: 'c'.repeat(64),
					lang: 'en',
					source: 'footer',
					verifiedAt: null,
					unsubscribedAt: null,
					updatedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
				}
			])
		);
		dbStub.update.mockReturnValueOnce(updateRows([{ id: 1 }]));
		const outcome = await requestSubscription({ email: 'a@b.c', lang: 'en', source: 'footer' });
		expect(outcome.kind).toBe('pending');
		if (outcome.kind === 'pending') expect(outcome.send).toBe(true);
	});
});

describe('cooldown, rollback and discard (F-04)', () => {
	const TOKEN = 'a'.repeat(43);

	it('keeps the mailed link and sends nothing inside the 15-minute cooldown', async () => {
		const nonce = 'p'.repeat(43);
		dbStub.select.mockReturnValueOnce(
			selectRows([
				{
					id: 1,
					status: 'pending',
					tokenNonce: nonce,
					tokenHash: 'c'.repeat(64),
					unsubscribeNonce: 'u'.repeat(43),
					updatedAt: new Date(Date.now() - 5 * 60 * 1000)
				}
			])
		);

		const outcome = await requestSubscription({ email: 'a@b.c', lang: 'en', source: 'footer' });
		if (outcome.kind !== 'pending') throw new Error('expected pending');

		expect(outcome.send).toBe(false);
		// The same link the address already holds, re-derived from the nonce.
		expect(outcome.token).toBe(deriveSubscriptionToken(nonce, Buffer.from(TOKEN_SECRET, 'base64')));
		// No rotation, no second insert.
		expect(dbStub.update).not.toHaveBeenCalled();
		expect(dbStub.insert).not.toHaveBeenCalled();
	});

	it('rotates and mails once the cooldown has elapsed', async () => {
		dbStub.select.mockReturnValueOnce(
			selectRows([
				{
					id: 1,
					status: 'pending',
					tokenNonce: 'p'.repeat(43),
					tokenHash: 'c'.repeat(64),
					lang: 'en',
					source: 'footer',
					verifiedAt: null,
					unsubscribedAt: null,
					updatedAt: new Date(Date.now() - 16 * 60 * 1000)
				}
			])
		);
		dbStub.update.mockReturnValueOnce(updateRows([{ id: 1 }]));

		const outcome = await requestSubscription({ email: 'a@b.c', lang: 'en', source: 'footer' });
		if (outcome.kind !== 'pending') throw new Error('expected pending');
		expect(outcome.send).toBe(true);
		expect(outcome.token).not.toBe(
			deriveSubscriptionToken('p'.repeat(43), Buffer.from(TOKEN_SECRET, 'base64'))
		);
	});

	it('restores the full previous row when a failed send rolls back', async () => {
		const sets: unknown[] = [];
		const wheres: unknown[] = [];
		dbStub.update.mockReturnValueOnce({
			set: (values: unknown) => {
				sets.push(values);
				return {
					where: async (predicate: unknown) => {
						wheres.push(predicate);
					}
				};
			}
		});
		const previous = {
			status: 'subscribed' as const,
			tokenNonce: 'p'.repeat(43),
			tokenHash: 'c'.repeat(64),
			unsubscribeNonce: null,
			unsubscribeHash: null,
			lang: 'en' as const,
			source: 'footer',
			consentVersion: '2026-10-v1',
			verifiedAt: new Date('2026-01-01T00:00:00Z'),
			unsubscribedAt: null,
			updatedAt: new Date('2026-02-01T00:00:00Z')
		};

		await restoreSubscription(TOKEN, previous);

		expect(sets[0]).toMatchObject({
			status: 'subscribed',
			tokenNonce: previous.tokenNonce,
			tokenHash: previous.tokenHash,
			verifiedAt: previous.verifiedAt,
			updatedAt: previous.updatedAt
		});
		// Token-guarded and pending-only: a confirm that landed in between wins.
		const guard = wheres[0] as { op: string; parts: unknown[] };
		expect(guard.op).toBe('and');
		expect(guard.parts).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ op: 'eq', value: hashSubscriptionToken(TOKEN) }),
				expect.objectContaining({ op: 'eq', value: 'pending' })
			])
		);
	});

	it('discards only a pending row through the hashed token', async () => {
		const wheres: unknown[] = [];
		dbStub.delete.mockReturnValueOnce({
			where: async (predicate: unknown) => {
				wheres.push(predicate);
			}
		});

		await discardPendingToken(TOKEN);

		const guard = wheres[0] as { op: string; parts: unknown[] };
		expect(guard.op).toBe('and');
		expect(guard.parts).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ op: 'eq', value: hashSubscriptionToken(TOKEN) }),
				expect.objectContaining({ op: 'eq', value: 'pending' })
			])
		);
	});
});

describe('addressed subscribe cap', () => {
	it('returns null without a key (explicit degradation, no plaintext bucket)', () => {
		delete envStub.SUBSCRIBE_HMAC_KEY;
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(subscribeAddressKey('reader@example.com')).toBeNull();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('SUBSCRIBE_HMAC_KEY'));
		warn.mockRestore();
	});

	it('hashes stably and follows a key rotation', () => {
		envStub.SUBSCRIBE_HMAC_KEY = Buffer.alloc(32, 7).toString('base64');
		const first = subscribeAddressKey('reader@example.com');
		expect(first).toMatch(/^[0-9a-f]{64}$/);
		expect(subscribeAddressKey('reader@example.com')).toBe(first);
		expect(subscribeAddressKey('other@example.com')).not.toBe(first);

		envStub.SUBSCRIBE_HMAC_KEY = Buffer.alloc(32, 9).toString('base64');
		expect(subscribeAddressKey('reader@example.com')).not.toBe(first);
	});
});

describe('stable unsubscribe token (F-05)', () => {
	const KEY = () => Buffer.from(TOKEN_SECRET, 'base64');
	const stale = () => new Date(Date.now() - 60 * 60 * 1000);

	function updateCapture(rows: unknown[]) {
		const sets: unknown[] = [];
		const wheres: unknown[] = [];
		return {
			sets,
			wheres,
			chain: {
				set: (values: unknown) => {
					sets.push(values);
					return {
						where: (predicate: unknown) => {
							wheres.push(predicate);
							return { returning: async () => rows };
						}
					};
				}
			}
		};
	}
	function deleteCapture(rows: unknown[]) {
		const wheres: unknown[] = [];
		return {
			wheres,
			chain: {
				where: (predicate: unknown) => {
					wheres.push(predicate);
					return { returning: async () => rows };
				}
			}
		};
	}

	function existingRow(overrides: Record<string, unknown> = {}) {
		return {
			id: 1,
			status: 'unsubscribed',
			email: 'a@b.c',
			tokenNonce: 'p'.repeat(43),
			tokenHash: 'c'.repeat(64),
			unsubscribeNonce: null,
			unsubscribeHash: null,
			lang: 'en',
			source: 'footer',
			consentVersion: '2026-10-v1',
			verifiedAt: new Date('2026-01-01T00:00:00Z'),
			unsubscribedAt: new Date('2026-02-01T00:00:00Z'),
			updatedAt: stale(),
			...overrides
		};
	}

	it('derives a different token than the confirmation link for the same nonce', () => {
		const nonce = newSubscriptionNonce();
		const confirmToken = deriveSubscriptionToken(nonce, KEY());
		const optOutToken = deriveUnsubscribeToken(nonce, KEY());
		expect(optOutToken).toHaveLength(43);
		expect(optOutToken).not.toBe(confirmToken);
		expect(isSubscriptionToken(optOutToken)).toBe(true);
		// Stable: re-deriving from the stored nonce reproduces the mailed link.
		expect(unsubscribeTokenFor(nonce)).toBe(optOutToken);
	});

	it('issues both credentials on a first subscription', async () => {
		dbStub.select.mockReturnValueOnce(selectRows([]));
		const insertValues = vi.fn(async () => undefined);
		dbStub.insert.mockReturnValueOnce({ values: insertValues });

		const outcome = await requestSubscription({ email: 'a@b.c', lang: 'en', source: 'footer' });
		if (outcome.kind !== 'pending') throw new Error('expected pending');
		expect(outcome.send).toBe(true);
		expect(outcome.unsubscribeToken).toHaveLength(43);
		expect(outcome.unsubscribeToken).not.toBe(outcome.token);

		const row = (insertValues.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
		expect(row.unsubscribeNonce).toHaveLength(43);
		expect(row.unsubscribeHash).toBe(hashSubscriptionToken(outcome.unsubscribeToken!));
	});

	it('keeps the stored credential across a resubscribe instead of rotating it', async () => {
		const nonce = 'u'.repeat(43);
		const stableToken = deriveUnsubscribeToken(nonce, KEY());
		dbStub.select.mockReturnValueOnce(
			selectRows([
				existingRow({
					unsubscribeNonce: nonce,
					unsubscribeHash: hashSubscriptionToken(stableToken)
				})
			])
		);
		const capture = updateCapture([{ id: 1 }]);
		dbStub.update.mockReturnValueOnce(capture.chain);

		const outcome = await requestSubscription({ email: 'a@b.c', lang: 'en', source: 'footer' });
		if (outcome.kind !== 'pending') throw new Error('expected pending');

		// Rotating the confirmation token must not touch the opt-out pair.
		const set = capture.sets[0] as Record<string, unknown>;
		expect(set).not.toHaveProperty('unsubscribeNonce');
		expect(set).not.toHaveProperty('unsubscribeHash');
		expect(outcome.unsubscribeToken).toBe(stableToken);
		// The rollback payload carries the same pair, so a failed send restores it.
		expect(outcome.previous).toMatchObject({ unsubscribeNonce: nonce });
	});

	it('mints a credential for a legacy row that has none, and records null for rollback', async () => {
		dbStub.select.mockReturnValueOnce(selectRows([existingRow()]));
		const capture = updateCapture([{ id: 1 }]);
		dbStub.update.mockReturnValueOnce(capture.chain);

		const outcome = await requestSubscription({ email: 'a@b.c', lang: 'en', source: 'footer' });
		if (outcome.kind !== 'pending') throw new Error('expected pending');

		const set = capture.sets[0] as Record<string, unknown>;
		expect(set.unsubscribeNonce).toHaveLength(43);
		expect(set.unsubscribeHash).toBe(hashSubscriptionToken(outcome.unsubscribeToken!));
		expect(outcome.previous).toMatchObject({ unsubscribeNonce: null, unsubscribeHash: null });
	});

	it('accepts either credential on unsubscribe (confirmation token stays valid)', async () => {
		const capture = deleteCapture([{ email: 'a@b.c' }]);
		dbStub.delete.mockReturnValueOnce(capture.chain);

		expect(await unsubscribe('a'.repeat(43))).toBe('unsubscribed');

		// One predicate, two hash columns: dropping the unsubscribe_hash arm
		// would make the stable link stop working, dropping the token_hash arm
		// would break every link already in a mailbox. The credential sits
		// inside the status guard, so unwrap the `and` first.
		const guard = capture.wheres[0] as { op: string; parts: { op: string; parts: unknown[] }[] };
		expect(guard.op).toBe('and');
		const credential = guard.parts.find((part) => part.op === 'or');
		expect(credential).toBeDefined();
		expect(credential!.parts).toHaveLength(2);
		expect(credential!.parts).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ op: 'eq', value: hashSubscriptionToken('a'.repeat(43)) })
			])
		);
	});

	it('restores the opt-out pair on a rolled-back send', async () => {
		const nonce = 'r'.repeat(43);
		const sets: unknown[] = [];
		dbStub.update.mockReturnValueOnce({
			set: (values: unknown) => {
				sets.push(values);
				return { where: async () => undefined };
			}
		});

		await restoreSubscription('a'.repeat(43), {
			status: 'unsubscribed',
			tokenNonce: 'p'.repeat(43),
			tokenHash: 'c'.repeat(64),
			unsubscribeNonce: nonce,
			unsubscribeHash: hashSubscriptionToken(deriveUnsubscribeToken(nonce, KEY())),
			lang: 'en',
			source: 'footer',
			consentVersion: '2026-10-v1',
			verifiedAt: new Date('2026-01-01T00:00:00Z'),
			unsubscribedAt: new Date('2026-02-01T00:00:00Z'),
			updatedAt: stale()
		});

		expect(sets[0]).toMatchObject({
			unsubscribeNonce: nonce,
			unsubscribeHash: hashSubscriptionToken(deriveUnsubscribeToken(nonce, KEY()))
		});
	});
});

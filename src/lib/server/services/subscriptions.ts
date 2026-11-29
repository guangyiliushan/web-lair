import { and, eq, gte, ne, or, sql, type SQL } from 'drizzle-orm';
import { env } from '$env/dynamic/private';
import { db } from '$lib/server/db';
import { subscriptions } from '$lib/server/db/system';
import { pgErrorCode } from '$lib/server/db/pg-error';
import { decodeHmacKey, keyedHasher } from './email-hash';
import {
	deriveSubscriptionToken,
	deriveUnsubscribeToken,
	hashSubscriptionToken,
	isSubscriptionToken,
	newSubscriptionNonce
} from './subscription-token';
import {
	liftUnsubscribedSuppression,
	suppress,
	suppressionHashes,
	suppressionReason
} from './suppressions';

export { isSubscriptionToken } from './subscription-token';
export { normalizeEmail } from './email-normalize';

/**
 * Double opt-in subscriptions.
 *
 * State machine: pending → subscribed → unsubscribed. Resubmitting the form
 * for an already-subscribed address is a **no-op** — otherwise anyone could
 * knock a confirmed reader back to pending by typing their address. The
 * confirmation token is the credential for confirming and is re-issued on
 * every mail (it is not a single-use nonce); the stable opt-out token is
 * issued once and never rotated, so an unsubscribe link keeps working after
 * a resend or a re-subscription. Both are derived from stored nonces, never
 * stored in plaintext.
 *
 * No IP/UA is stored (schema and privacy line). Pending rows whose link has
 * been dead for 30 days are removed by the `subscriptions.sweep` job.
 */

export type SubscriptionLang = 'en' | 'zh-cn' | 'ja';
export type SubscriptionStatus = 'pending' | 'subscribed' | 'unsubscribed';

/**
 * Version of the consent text shown on the public form. Bump when the
 * wording or the purposes change; rows keep the version they were collected
 * under so an export can answer "which text did this reader agree to".
 */
export const CONSENT_VERSION = '2026-10-v1';

/** A still-pending address is not re-mailed (nor its live link voided) inside this window. */
const RESEND_COOLDOWN_MS = 15 * 60 * 1000;
/**
 * Confirmation-link lifetime (OWASP: single-purpose tokens must expire). The
 * 24h default borrows the NIST SP 800-63B-4 bound for emailed recovery codes
 * (that standard governs account recovery, not list subscriptions).
 * Default 24h; `SUBSCRIBE_TOKEN_TTL_DAYS` may raise it to at most 72h and any
 * larger value is clamped with a warning. `updated_at` is the current token's
 * issue time because every rotation writes the row; a resend therefore starts
 * a fresh window. Unsubscribe links never expire (opt-out must always work).
 */
const DEFAULT_TOKEN_TTL_DAYS = 1;
const MAX_TOKEN_TTL_DAYS = 3;
const warnedTtlClamps = new Set<string>();

export function subscriptionTokenTtlMs(rawDays: string | undefined): number {
	const raw = rawDays?.trim() ?? '';
	const parsed = Number(raw);
	const days = Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_TOKEN_TTL_DAYS;
	if (days > MAX_TOKEN_TTL_DAYS) {
		if (!warnedTtlClamps.has(raw)) {
			warnedTtlClamps.add(raw);
			console.warn(
				`[subscribe] SUBSCRIBE_TOKEN_TTL_DAYS=${raw} exceeds the ${MAX_TOKEN_TTL_DAYS}-day (72h) ceiling; clamped`
			);
		}
		return MAX_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
	}
	return days * 24 * 60 * 60 * 1000;
}

let addressHasher: { raw: string | undefined; hash: ((email: string) => string) | null } | null =
	null;

/**
 * Keyed bucket for the per-address daily cap. Missing/invalid key degrades to
 * IP-only limiting with one loud log (the site must stay usable), never to a
 * shared or plaintext bucket.
 */
export function subscribeAddressKey(email: string): string | null {
	const raw = env.SUBSCRIBE_HMAC_KEY;
	if (!addressHasher || addressHasher.raw !== raw) {
		addressHasher = { raw, hash: keyedHasher('SUBSCRIBE_HMAC_KEY', raw) };
	}
	return addressHasher.hash?.(email) ?? null;
}

/**
 * Token derivation secret. Required in every non-dev boot: without it no
 * confirmation link can be minted, and silently falling back to a random token
 * that the service cannot re-derive would resurrect the plaintext column's job.
 * Mirrors `assertSuppressionKey` (see `hooks.server.ts`).
 */
export class SubscriptionTokenSecretMissingError extends Error {
	constructor() {
		super(
			'SUBSCRIBE_TOKEN_SECRET is missing or not 32 base64-encoded bytes; subscription tokens cannot be derived'
		);
		this.name = 'SubscriptionTokenSecretMissingError';
	}
}

let tokenSecret: { raw: string | undefined; key: Buffer } | null = null;

export function subscriptionTokenSecret(): Buffer {
	const raw = env.SUBSCRIBE_TOKEN_SECRET;
	if (tokenSecret && tokenSecret.raw === raw) return tokenSecret.key;
	const key = decodeHmacKey(raw);
	if (!key) throw new SubscriptionTokenSecretMissingError();
	tokenSecret = { raw, key };
	return key;
}

/** Fail fast on boot (production) instead of on the first subscribe. */
export function assertSubscriptionTokenSecret(): void {
	subscriptionTokenSecret();
}

/** The token currently mailed for `nonce` — re-derived, never stored. */
export function subscriptionTokenFor(nonce: string): string {
	return deriveSubscriptionToken(nonce, subscriptionTokenSecret());
}

/** The current opt-out token for a stored unsubscribe nonce. */
export function unsubscribeTokenFor(nonce: string): string {
	return deriveUnsubscribeToken(nonce, subscriptionTokenSecret());
}

export function isSubscriptionLang(value: string): value is SubscriptionLang {
	return value === 'en' || value === 'zh-cn' || value === 'ja';
}

export interface PreviousSubscription {
	status: SubscriptionStatus;
	tokenNonce: string;
	tokenHash: string;
	unsubscribeNonce: string | null;
	unsubscribeHash: string | null;
	lang: SubscriptionLang;
	source: string | null;
	consentVersion: string | null;
	verifiedAt: Date | null;
	unsubscribedAt: Date | null;
	updatedAt: Date;
}

export type RequestSubscriptionResult =
	| {
			kind: 'pending';
			token: string;
			/**
			 * Stable opt-out token to put in the mail (F-05). Falls back to
			 * nothing when the row predates the column, in which case the
			 * caller keeps using `token` for the opt-out link.
			 */
			unsubscribeToken?: string;
			send: boolean;
			previous?: PreviousSubscription;
	  }
	| { kind: 'already-subscribed' }
	| { kind: 'suppressed' };

/**
 * Pending outcome with the optional credentials folded in as absent keys:
 * the result shape stays exactly what callers already destructure, and a
 * legacy row cannot smuggle `unsubscribeToken: undefined` into an equality
 * assertion.
 */
function pendingOutcome(
	token: string,
	send: boolean,
	unsubscribeToken: string | null,
	previous?: PreviousSubscription
): RequestSubscriptionResult {
	return {
		kind: 'pending',
		token,
		send,
		...(unsubscribeToken ? { unsubscribeToken } : {}),
		...(previous ? { previous } : {})
	};
}

export async function requestSubscription(input: {
	email: string;
	lang: SubscriptionLang;
	source: string;
}): Promise<RequestSubscriptionResult> {
	// Hard bounces and complaints block every send, including a fresh form
	// submission: the address is not deliverable or the recipient reported it.
	// A soft `unsubscribed` record does NOT block a self-submitted form;
	// the confirmation step is the new consent, and a successful confirm lifts
	// the soft suppression (bulk senders must still filter the table).
	const suppression = await suppressionReason(input.email);
	if (suppression === 'bounced' || suppression === 'complained') return { kind: 'suppressed' };

	const [existing] = await db
		.select()
		.from(subscriptions)
		.where(eq(subscriptions.email, input.email))
		.limit(1);

	if (existing?.status === 'subscribed') return { kind: 'already-subscribed' };

	// Cooldown: a pending address keeps the token already mailed to it and gets
	// no second message — a form spammer cannot flood an inbox or void the link
	// the recipient already holds.
	const updatedAt = existing?.updatedAt instanceof Date ? existing.updatedAt.getTime() : 0;
	if (existing?.status === 'pending' && Date.now() - updatedAt < RESEND_COOLDOWN_MS) {
		return pendingOutcome(
			subscriptionTokenFor(existing.tokenNonce),
			false,
			existing.unsubscribeNonce ? unsubscribeTokenFor(existing.unsubscribeNonce) : null
		);
	}

	const nonce = newSubscriptionNonce();
	const token = deriveSubscriptionToken(nonce, subscriptionTokenSecret());
	// Fresh stable opt-out credential; used only when the row has none yet.
	const freshUnsubscribeNonce = newSubscriptionNonce();
	const freshUnsubscribeToken = unsubscribeTokenFor(freshUnsubscribeNonce);
	if (existing) {
		// A resubscribe keeps the existing opt-out credential: rotating it would
		// void a link already sitting in the reader's mailbox (the whole point
		// of F-05). Only a legacy row gets one now, on its next mail — which is
		// exactly the branch where the update below writes the fresh pair.
		const unsubscribeToken = existing.unsubscribeNonce
			? unsubscribeTokenFor(existing.unsubscribeNonce)
			: freshUnsubscribeToken;
		// Keep enough state to undo a resubscribe whose mail never left: deleting
		// a row that used to be `unsubscribed` would erase the opt-out record.
		// The previous link is re-derivable from `tokenNonce`, so the rollback
		// restores it without a plaintext credential.
		const previous: PreviousSubscription = {
			status: existing.status as SubscriptionStatus,
			tokenNonce: existing.tokenNonce,
			tokenHash: existing.tokenHash,
			unsubscribeNonce: existing.unsubscribeNonce ?? null,
			unsubscribeHash: existing.unsubscribeHash ?? null,
			lang: existing.lang as SubscriptionLang,
			source: existing.source,
			consentVersion: existing.consentVersion,
			verifiedAt: existing.verifiedAt,
			unsubscribedAt: existing.unsubscribedAt,
			updatedAt: existing.updatedAt
		};
		// Compare-and-swap on the token hash we read: a concurrent confirm wins,
		// and a parallel resubmit loses instead of voiding the link it mailed.
		const updated = await db
			.update(subscriptions)
			.set({
				status: 'pending',
				tokenNonce: nonce,
				tokenHash: hashSubscriptionToken(token),
				...(existing.unsubscribeNonce
					? {}
					: {
							unsubscribeNonce: freshUnsubscribeNonce,
							unsubscribeHash: hashSubscriptionToken(freshUnsubscribeToken)
						}),
				lang: input.lang,
				source: input.source,
				consentVersion: CONSENT_VERSION,
				verifiedAt: null
			})
			.where(
				and(
					eq(subscriptions.id, existing.id),
					ne(subscriptions.status, 'subscribed'),
					eq(subscriptions.tokenHash, existing.tokenHash)
				)
			)
			.returning({ id: subscriptions.id });
		if (updated.length === 0) {
			const [again] = await db
				.select()
				.from(subscriptions)
				.where(eq(subscriptions.id, existing.id))
				.limit(1);
			if (again?.status === 'subscribed') return { kind: 'already-subscribed' };
			// Someone else is holding (and mailed) the current token.
			if (again)
				return pendingOutcome(
					subscriptionTokenFor(again.tokenNonce),
					false,
					again.unsubscribeNonce ? unsubscribeTokenFor(again.unsubscribeNonce) : null
				);
			// The row vanished (pending unsubscribe): fall through and insert.
		}
		if (updated.length > 0) return pendingOutcome(token, true, unsubscribeToken, previous);
	}

	try {
		await db.insert(subscriptions).values({
			email: input.email,
			lang: input.lang,
			source: input.source,
			consentVersion: CONSENT_VERSION,
			tokenNonce: nonce,
			tokenHash: hashSubscriptionToken(token),
			unsubscribeNonce: freshUnsubscribeNonce,
			unsubscribeHash: hashSubscriptionToken(freshUnsubscribeToken)
		});
	} catch (error) {
		// Concurrent first submission: the unique index wins, re-read and treat
		// it as a pending row (the stored token is the one already mailed out).
		if (pgErrorCode(error) === '23505') {
			const [again] = await db
				.select()
				.from(subscriptions)
				.where(eq(subscriptions.email, input.email))
				.limit(1);
			if (!again) throw error;
			if (again.status === 'subscribed') return { kind: 'already-subscribed' };
			// The concurrent winner owns the mail for this address.
			return pendingOutcome(
				subscriptionTokenFor(again.tokenNonce),
				false,
				again.unsubscribeNonce ? unsubscribeTokenFor(again.unsubscribeNonce) : null
			);
		}
		throw error;
	}

	return pendingOutcome(token, true, freshUnsubscribeToken);
}

export interface SubscriptionLookup {
	id: string;
	status: SubscriptionStatus;
	email: string;
	/** Pending row whose confirmation window has passed. Unsubscribe ignores it. */
	expired: boolean;
}

export async function subscriptionByToken(token: string): Promise<SubscriptionLookup | null> {
	return lookupSubscription(token, (tokenHash) => eq(subscriptions.tokenHash, tokenHash));
}

/**
 * The unsubscribe landing page accepts both credentials: the stable opt-out
 * token (stored in `unsubscribe_hash`) and the legacy confirmation token
 * (`token_hash`) that older mails already contain. Confirmation itself stays
 * strict (`subscriptionByToken`), so a stable token can never confirm a row.
 */
export async function subscriptionByUnsubscribeToken(
	token: string
): Promise<SubscriptionLookup | null> {
	return lookupSubscription(token, (tokenHash) =>
		or(eq(subscriptions.tokenHash, tokenHash), eq(subscriptions.unsubscribeHash, tokenHash))
	);
}

async function lookupSubscription(
	token: string,
	predicate: (tokenHash: string) => SQL | undefined
): Promise<SubscriptionLookup | null> {
	if (!isSubscriptionToken(token)) {
		// A bare page hit (no token) is crawler traffic, not an incident.
		if (token !== '') console.warn('[subscribe] token rejected: malformed');
		return null;
	}
	const tokenHash = hashSubscriptionToken(token);
	// Hash-only lookup: the plaintext column is gone, and the derived
	// token means every live link has a hash row. No legacy fallback remains.
	const [row] = await db.select().from(subscriptions).where(predicate(tokenHash)).limit(1);
	if (!row) {
		console.warn('[subscribe] token rejected: unknown');
		return null;
	}
	const cutoff = new Date(Date.now() - subscriptionTokenTtlMs(env.SUBSCRIBE_TOKEN_TTL_DAYS));
	const expired = row.status === 'pending' && row.updatedAt < cutoff;
	return { id: row.id, status: row.status as SubscriptionStatus, email: row.email, expired };
}

export type ConfirmResult =
	| 'subscribed'
	| 'already-subscribed'
	| 'unsubscribed'
	| 'expired'
	| 'invalid'
	/** A hard bounce or complaint landed before the link was used. */
	| 'blocked';

async function statusOfToken(token: string): Promise<ConfirmResult> {
	const again = await subscriptionByToken(token);
	if (!again) return 'invalid';
	if (again.status === 'subscribed') return 'already-subscribed';
	if (again.status === 'unsubscribed') return 'unsubscribed';
	if (again.status === 'pending' && again.expired) return 'expired';
	return 'invalid';
}

/**
 * The pre-read is advisory; the UPDATE itself must not commit a confirm for an
 * address that is already hard-suppressed. READ COMMITTED gives each statement
 * a fresh snapshot, so evaluating this predicate inside the UPDATE closes the
 * read-then-write gap a concurrent bounce/complaint webhook could otherwise
 * slip through.
 */
function hardSuppressionGuard(email: string): SQL {
	const hashes = suppressionHashes(email).map((entry) => sql`${entry.hash}`);
	return sql`not exists (
		select 1 from "email_suppressions"
		where "email_hash" in (${sql.join(hashes, sql`, `)})
			and "reason" in ('bounced', 'complained')
	)`;
}

export async function confirmSubscription(token: string): Promise<ConfirmResult> {
	// Conditional write: a concurrent unsubscribe (delete or status change) must
	// win over this confirm instead of being overwritten by a blind UPDATE. The
	// timestamp predicate implements the TTL atomically (no read-then-write gap).
	// The lift runs in the same transaction: an unsubscribe that commits after
	// this block re-adds the suppression, and one that committed first makes the
	// status predicate miss (so we never delete a fresh opt-out).
	//
	// Re-check the suppression list before confirming (F-07): the form already
	// blocks hard bounces/complaints, but a link mailed before the bounce is
	// still in the inbox. Confirming it would put the address back on the list
	// for a domain that just told us it does not exist. The read shares the
	// transaction so a bounce written by the mail-event webhook is visible to
	// this write in the ordinary case.
	const cutoff = new Date(Date.now() - subscriptionTokenTtlMs(env.SUBSCRIBE_TOKEN_TTL_DAYS));
	const tokenHash = hashSubscriptionToken(token);
	const confirmed = await db.transaction(async (tx) => {
		const [row] = await tx
			.select({
				email: subscriptions.email,
				status: subscriptions.status,
				updatedAt: subscriptions.updatedAt
			})
			.from(subscriptions)
			.where(eq(subscriptions.tokenHash, tokenHash))
			.limit(1);
		// Unknown, already-decided or stale rows are left to statusOfToken, which
		// reports the same outcome the caller would have seen without this read.
		if (!row || row.status !== 'pending' || row.updatedAt < cutoff) return null;
		const blocked = await suppressionReason(row.email, tx);
		// A soft `unsubscribed` record does not block the confirm: this click is
		// the new consent, and the lift below clears that record.
		if (blocked === 'bounced' || blocked === 'complained') return 'blocked' as const;

		const updated = await tx
			.update(subscriptions)
			.set({ status: 'subscribed', verifiedAt: new Date() })
			.where(
				and(
					eq(subscriptions.tokenHash, tokenHash),
					eq(subscriptions.status, 'pending'),
					gte(subscriptions.updatedAt, cutoff),
					hardSuppressionGuard(row.email)
				)
			)
			.returning({ id: subscriptions.id, email: subscriptions.email });
		const email = updated[0]?.email;
		if (updated.length === 0) {
			// The guard above can be the reason the write lost. Report the
			// harder outcome rather than the generic invalid/pending state.
			const blocked = await suppressionReason(row.email, tx);
			if (blocked === 'bounced' || blocked === 'complained') return 'blocked' as const;
			return null;
		}
		// A re-subscribed reader is no longer suppressing bulk mail. Only the soft
		// record is lifted; a hard bounce/complaint must survive.
		if (email) await liftUnsubscribedSuppression(email, tx);
		return 'subscribed' as const;
	});
	if (confirmed) return confirmed;
	return statusOfToken(token);
}

export type UnsubscribeResult = 'unsubscribed' | 'already-unsubscribed' | 'invalid';

export type UnsubscribeSource = 'unsubscribe-page' | 'one-click';

export async function unsubscribe(
	token: string,
	source: UnsubscribeSource = 'unsubscribe-page'
): Promise<UnsubscribeResult> {
	// Pending rows cannot be marked unsubscribed (the CHECK requires
	// verified_at on non-pending rows), so an opt-out from a never-confirmed
	// address deletes the row. The delete/update and the suppression write are
	// one transaction: an opt-out that is not remembered is a compliance bug.
	// Two credentials are accepted: the current confirmation token (so every
	// link already mailed keeps working) and the stable opt-out token (which
	// survives resends and re-subscriptions). The predicate is status-guarded
	// so a concurrent confirm wins.
	const tokenHash = hashSubscriptionToken(token);
	const credential = or(
		eq(subscriptions.tokenHash, tokenHash),
		eq(subscriptions.unsubscribeHash, tokenHash)
	);

	const outcome = await db.transaction(async (tx) => {
		const deleted = await tx
			.delete(subscriptions)
			.where(and(credential, eq(subscriptions.status, 'pending')))
			.returning({ email: subscriptions.email });
		if (deleted.length > 0) {
			await suppress(deleted[0].email, 'unsubscribed', source, tx);
			return 'unsubscribed' as const;
		}

		const updated = await tx
			.update(subscriptions)
			.set({ status: 'unsubscribed', unsubscribedAt: new Date() })
			.where(and(credential, eq(subscriptions.status, 'subscribed')))
			.returning({ email: subscriptions.email });
		if (updated.length > 0) {
			await suppress(updated[0].email, 'unsubscribed', source, tx);
			return 'unsubscribed' as const;
		}

		const [again] = await tx
			.select({ status: subscriptions.status, email: subscriptions.email })
			.from(subscriptions)
			.where(credential)
			.limit(1);
		if (again?.status === 'unsubscribed') {
			// Repair legacy rows: the terminal state exists but the suppression
			// record may predate this batch (idempotent insert).
			await suppress(again.email, 'unsubscribed', source, tx);
			return 'already-unsubscribed' as const;
		}
		return null;
	});

	return outcome ?? 'invalid';
}

/** Drops a pending row whose confirmation mail could not be delivered. */
export async function discardPendingToken(token: string): Promise<void> {
	await db
		.delete(subscriptions)
		.where(
			and(
				eq(subscriptions.tokenHash, hashSubscriptionToken(token)),
				eq(subscriptions.status, 'pending')
			)
		);
}

/** Restores the row a failed send had rotated to pending (token-guarded). */
export async function restoreSubscription(
	token: string,
	previous: PreviousSubscription
): Promise<void> {
	await db
		.update(subscriptions)
		.set({
			status: previous.status,
			tokenNonce: previous.tokenNonce,
			tokenHash: previous.tokenHash,
			// A rollback that dropped the opt-out credential would void a link
			// that was already mailed for an older row, so the pair is restored
			// together with the token.
			unsubscribeNonce: previous.unsubscribeNonce,
			unsubscribeHash: previous.unsubscribeHash,
			lang: previous.lang,
			source: previous.source,
			consentVersion: previous.consentVersion,
			verifiedAt: previous.verifiedAt,
			unsubscribedAt: previous.unsubscribedAt,
			updatedAt: previous.updatedAt
		})
		.where(
			and(
				eq(subscriptions.tokenHash, hashSubscriptionToken(token)),
				eq(subscriptions.status, 'pending')
			)
		);
}

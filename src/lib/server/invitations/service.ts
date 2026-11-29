import { APIError } from 'better-auth/api';
import { and, desc, eq } from 'drizzle-orm';
import { auth } from '$lib/server/auth';
import { getSiteOrganizationId } from '$lib/server/auth/site-organization';
import { recordActivity } from '$lib/server/audit';
import { db } from '$lib/server/db';
import { invitation, member, organization, user } from '$lib/server/db/auth.schema';
import { isMailDeliveryAvailable } from '$lib/server/mail/transport';
import { INVITATION_TTL_SECONDS, isInvitableOrgRole, type InvitableOrgRole } from './constants';
import { sendInvitationMail } from './mail';
import { classifyInvitation } from './state';

/**
 * Invitation lifecycle. The table and the accept/cancel endpoints belong to
 * better-auth's organization plugin; this module owns creation, resend, the
 * audit trail, and the readable outcome vocabulary the UI maps to messages.
 *
 * Why creation is local: the plugin's `createInvitation` cannot run with teams
 * disabled (see `inviteReader`), and a local insert lets create + mail share one
 * fate — a transport failure rolls the row back instead of leaving a pending
 * invitation nobody received. Resend renews the SAME row: the plugin's
 * `resend: true` path only sees unexpired rows (`findPendingInvitation` filters
 * expiry), so resending an expired invitation there would mint a second row
 * and leave the first link dead.
 *
 * Audit rows carry the invitation id in the payload — `activities.ref_id` is a
 * uuid column and invitation ids are text.
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function errorCode(error: unknown): string | null {
	if (!(error instanceof APIError)) return null;
	const code = (error as { body?: { code?: unknown } }).body?.code;
	return typeof code === 'string' ? code : null;
}

type AuditEvent =
	'invitation.create' | 'invitation.revoke' | 'invitation.resend' | 'invitation.accept';

/**
 * Audit writes are best-effort here and only here: the invitation row and the
 * mail are committed outside any transaction that also carries the audit row
 * (the plugin owns accept/cancel, and the transport is not transactional), so a
 * throw would report failure for an action that already happened. The id is
 * logged so a missing row stays traceable.
 */
async function audit(event: AuditEvent, actorId: string, payload: Record<string, unknown>) {
	try {
		await recordActivity(db, { event, actorId, payload });
	} catch (error) {
		console.error('[invitation] audit write failed', {
			event,
			invitationId: payload.invitation_id,
			error: error instanceof Error ? error.message : String(error)
		});
	}
}

export interface InvitationRow {
	id: string;
	email: string;
	role: string | null;
	status: string;
	organizationId: string;
	inviterId: string;
	expiresAt: Date;
	createdAt: Date;
}

async function findInvitation(invitationId: string): Promise<InvitationRow | null> {
	const [row] = await db
		.select({
			id: invitation.id,
			email: invitation.email,
			role: invitation.role,
			status: invitation.status,
			organizationId: invitation.organizationId,
			inviterId: invitation.inviterId,
			expiresAt: invitation.expiresAt,
			createdAt: invitation.createdAt
		})
		.from(invitation)
		.where(eq(invitation.id, invitationId));
	return row ?? null;
}

export interface InvitationView extends InvitationRow {
	organizationName: string;
	inviterName: string;
}

/** Row plus display names for the mail and the accept page. */
export async function describeInvitation(invitationId: string): Promise<InvitationView | null> {
	const row = await findInvitation(invitationId);
	if (!row) return null;
	const [[org], [inviter]] = await Promise.all([
		db
			.select({ name: organization.name })
			.from(organization)
			.where(eq(organization.id, row.organizationId)),
		db.select({ name: user.name }).from(user).where(eq(user.id, row.inviterId))
	]);
	return {
		...row,
		organizationName: org?.name ?? 'Web Lair',
		inviterName: inviter?.name?.trim() || 'Web Lair'
	};
}

export type InviteOutcome =
	| { kind: 'invited'; invitationId: string; expiresAt: Date }
	| { kind: 'already_invited' }
	| { kind: 'already_member' }
	| { kind: 'invalid_email' }
	/** Mail is not configured (and dev-log is off): refuse before creating a row nobody can receive. */
	| { kind: 'mail_unavailable' }
	/** The row was rolled back because the transport refused the message. */
	| { kind: 'mail_failed'; message: string }
	| { kind: 'no_organization' }
	| { kind: 'failed'; message: string };

/**
 * Create + mail, rolled back together.
 *
 * This does NOT call better-auth's `createInvitation` endpoint: in 1.7.5 that
 * endpoint always writes a `teamId` field (`plugins/organization/adapter.mjs`,
 * `createInvitation`), while the plugin only declares `invitation.teamId` in its
 * schema when `teams.enabled` — and the drizzle adapter throws on any insert key
 * missing from the table (`checkMissingFields`). With teams disabled and no
 * schema change allowed, the endpoint cannot succeed. The row written here uses
 * the plugin's own columns/status values, so its `acceptInvitation` and
 * `cancelInvitation` endpoints (both pure updates) keep working on it.
 *
 * Creation order: validate → duplicate checks → insert → mail. A failed send
 * deletes the row again, so the admin never sees a pending invitation nobody
 * received; the alternative (mail first) would mint a clickable dead link.
 */
export async function inviteReader(input: {
	email: string;
	role: InvitableOrgRole;
	actorId: string;
	origin?: string;
}): Promise<InviteOutcome> {
	const email = input.email.trim().toLowerCase();
	if (!EMAIL_PATTERN.test(email)) return { kind: 'invalid_email' };
	if (!isInvitableOrgRole(input.role)) return { kind: 'failed', message: 'invalid role' };

	const organizationId = await getSiteOrganizationId();
	if (!organizationId) return { kind: 'no_organization' };
	// A created-but-unmailable invitation is a dead end the admin cannot see;
	// the register page takes the same gate (isMailDeliveryAvailable).
	if (!isMailDeliveryAvailable()) return { kind: 'mail_unavailable' };

	// Duplicate guards the plugin would have enforced: an existing member, and a
	// pending invitation that has not expired yet (an expired one is renewed via
	// "resend", not duplicated).
	const [existingUser] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
	if (existingUser) {
		const [existingMember] = await db
			.select({ id: member.id })
			.from(member)
			.where(and(eq(member.organizationId, organizationId), eq(member.userId, existingUser.id)));
		if (existingMember) return { kind: 'already_member' };
	}
	const [pending] = await db
		.select({ id: invitation.id, expiresAt: invitation.expiresAt })
		.from(invitation)
		.where(
			and(
				eq(invitation.organizationId, organizationId),
				eq(invitation.email, email),
				eq(invitation.status, 'pending')
			)
		)
		.orderBy(desc(invitation.expiresAt))
		.limit(1);
	if (pending && pending.expiresAt.getTime() > Date.now()) return { kind: 'already_invited' };

	const id = crypto.randomUUID();
	const expiresAt = new Date(Date.now() + INVITATION_TTL_SECONDS * 1000);
	await db.insert(invitation).values({
		id,
		organizationId,
		email,
		role: input.role,
		status: 'pending',
		expiresAt,
		createdAt: new Date(),
		inviterId: input.actorId
	});

	const [[org], [inviter]] = await Promise.all([
		db
			.select({ name: organization.name })
			.from(organization)
			.where(eq(organization.id, organizationId)),
		db.select({ name: user.name }).from(user).where(eq(user.id, input.actorId))
	]);

	try {
		await sendInvitationMail({
			id,
			email,
			role: input.role,
			organizationName: org?.name ?? 'Web Lair',
			inviterName: inviter?.name?.trim() || 'Web Lair',
			origin: input.origin
		});
	} catch (error) {
		// Roll the row back: an invitation nobody received must not look pending.
		try {
			await db.delete(invitation).where(eq(invitation.id, id));
		} catch (cleanupError) {
			console.error('[invitation] rollback after failed mail failed', {
				invitationId: id,
				error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
			});
		}
		return {
			kind: 'mail_failed',
			message: error instanceof Error ? error.message : 'mail failed'
		};
	}

	await audit('invitation.create', input.actorId, {
		invitation_id: id,
		email,
		role: input.role,
		organization_id: organizationId,
		expires_at: expiresAt.toISOString()
	});
	return { kind: 'invited', invitationId: id, expiresAt };
}

export type RevokeOutcome =
	| { kind: 'revoked' }
	| { kind: 'not_found' }
	/** Already canceled/accepted, or expired: nothing to revoke. */
	| { kind: 'not_pending' }
	| { kind: 'failed'; message: string };

export async function revokeInvitation(input: {
	invitationId: string;
	actorId: string;
	headers: Headers;
}): Promise<RevokeOutcome> {
	const row = await findInvitation(input.invitationId);
	if (!row) return { kind: 'not_found' };
	if (row.status !== 'pending') return { kind: 'not_pending' };
	try {
		await auth.api.cancelInvitation({
			body: { invitationId: row.id },
			headers: input.headers
		});
	} catch (error) {
		return {
			kind: 'failed',
			message: error instanceof Error ? error.message : 'cancel failed'
		};
	}
	await audit('invitation.revoke', input.actorId, {
		invitation_id: row.id,
		email: row.email,
		role: row.role ?? 'member',
		organization_id: row.organizationId
	});
	return { kind: 'revoked' };
}

export type ResendOutcome =
	| { kind: 'resent'; expiresAt: Date }
	| { kind: 'not_found' }
	| { kind: 'not_pending' }
	| { kind: 'failed'; message: string };

export async function resendInvitation(input: {
	invitationId: string;
	actorId: string;
	origin?: string;
}): Promise<ResendOutcome> {
	const view = await describeInvitation(input.invitationId);
	if (!view) return { kind: 'not_found' };
	if (view.status !== 'pending') return { kind: 'not_pending' };

	// Renew the SAME row (see module note): status is re-asserted in the WHERE
	// so a concurrent accept/cancel cannot be overwritten back to live.
	const expiresAt = new Date(Date.now() + INVITATION_TTL_SECONDS * 1000);
	const updated = await db
		.update(invitation)
		.set({ expiresAt })
		.where(and(eq(invitation.id, view.id), eq(invitation.status, 'pending')))
		.returning({ id: invitation.id });
	if (updated.length === 0) return { kind: 'not_pending' };

	try {
		await sendInvitationMail({
			id: view.id,
			email: view.email,
			role: (view.role ?? 'member').split(',')[0]?.trim() || 'member',
			organizationName: view.organizationName,
			inviterName: view.inviterName,
			origin: input.origin
		});
	} catch (error) {
		return {
			kind: 'failed',
			message: error instanceof Error ? error.message : 'mail failed'
		};
	}
	await audit('invitation.resend', input.actorId, {
		invitation_id: view.id,
		email: view.email,
		expires_at: expiresAt.toISOString()
	});
	return { kind: 'resent', expiresAt };
}

export type AcceptOutcome =
	| { kind: 'accepted'; role: string }
	| { kind: 'not_found' }
	| { kind: 'expired' }
	| { kind: 'revoked' }
	| { kind: 'accepted_already' }
	| { kind: 'wrong_email' }
	| { kind: 'email_unverified' }
	| { kind: 'failed'; message: string };

/**
 * Accept for the signed-in user. The row is classified before the plugin call
 * so the page can say "expired" / "revoked" / "accepted" instead of the
 * plugin's one-size `INVITATION_NOT_FOUND`; the plugin still re-checks
 * everything (it is the authority for the membership write).
 */
export async function acceptInvitationForUser(input: {
	invitationId: string;
	user: { id: string; email: string; emailVerified?: boolean };
	headers: Headers;
}): Promise<AcceptOutcome> {
	const row = await findInvitation(input.invitationId);
	const state = classifyInvitation(row, input.user.email);
	if (state === 'not_found') return { kind: 'not_found' };
	if (state === 'expired') return { kind: 'expired' };
	if (state === 'revoked') return { kind: 'revoked' };
	if (state === 'accepted') return { kind: 'accepted_already' };
	if (state === 'wrong_email') return { kind: 'wrong_email' };
	if (!input.user.emailVerified) return { kind: 'email_unverified' };

	try {
		const result = await auth.api.acceptInvitation({
			body: { invitationId: input.invitationId },
			headers: input.headers
		});
		const member = (result as { member?: { id?: string; role?: string } }).member;
		const role = member?.role ?? row?.role ?? 'member';
		await audit('invitation.accept', input.user.id, {
			invitation_id: input.invitationId,
			email: row?.email ?? input.user.email,
			role,
			member_id: member?.id ?? null,
			organization_id: row?.organizationId ?? null
		});
		return { kind: 'accepted', role };
	} catch (error) {
		switch (errorCode(error)) {
			case 'INVITATION_NOT_FOUND':
				return { kind: 'not_found' };
			case 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION':
				return { kind: 'wrong_email' };
			case 'EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION':
				return { kind: 'email_unverified' };
			default:
				return {
					kind: 'failed',
					message: error instanceof Error ? error.message : 'accept failed'
				};
		}
	}
}

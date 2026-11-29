import { db } from '$lib/server/db';
import { getUserRole, requireAdminRole } from '$lib/server/authz';
import { getSiteOrganizationId } from '$lib/server/auth/site-organization';
import { invitation, user, session } from '$lib/server/db/auth.schema';
import { isMailDeliveryAvailable } from '$lib/server/mail/transport';
import { and, desc, eq, max } from 'drizzle-orm';
import type { LayoutServerLoad } from './$types';
import { m } from '$lib/paraglide/messages';

/**
 * The list is layout-level: both `/readers` and `/readers/[id]` render the list
 * pane, so they share one load. It reads no `url`/`params`, so selecting a row
 * does not refetch the list.
 *
 * `last_login` is the newest session the account has opened — there is no
 * dedicated column, and a session is the only durable trace of a sign-in.
 *
 * Pending invitations ride the same load: they are not users yet, so they
 * cannot be list rows; the "pending" filter renders them from here. Inviting
 * is owner-only (see the actions in `./+page.server.ts`), so the button and
 * the per-row resend/revoke controls only render for the owner — the server
 * guard is the authority, this flag is only about not showing dead buttons.
 */
export const load: LayoutServerLoad = async ({ locals }) => {
	await requireAdminRole();

	const organizationId = await getSiteOrganizationId();
	const [rows, logins, pending] = await Promise.all([
		db
			.select({
				id: user.id,
				name: user.name,
				email: user.email,
				image: user.image,
				role: user.role,
				banned: user.banned,
				emailVerified: user.emailVerified,
				createdAt: user.createdAt
			})
			.from(user)
			.orderBy(desc(user.createdAt)),
		db
			.select({ userId: session.userId, lastLogin: max(session.updatedAt) })
			.from(session)
			.groupBy(session.userId),
		organizationId
			? db
					.select({
						id: invitation.id,
						email: invitation.email,
						role: invitation.role,
						status: invitation.status,
						expiresAt: invitation.expiresAt,
						createdAt: invitation.createdAt
					})
					.from(invitation)
					.where(
						and(eq(invitation.organizationId, organizationId), eq(invitation.status, 'pending'))
					)
					.orderBy(desc(invitation.createdAt))
			: Promise.resolve([])
	]);

	const lastLogin: Record<string, Date> = {};
	for (const row of logins) if (row.userId && row.lastLogin) lastLogin[row.userId] = row.lastLogin;

	const counts = { all: rows.length, owner: 0, reader: 0, banned: 0 };
	for (const row of rows) {
		if (row.banned) counts.banned += 1;
		else if (row.role === 'owner') counts.owner += 1;
		else counts.reader += 1;
	}

	// Public `id` is a text key here (better-auth), so it is passed through
	// untouched — unlike the uuid taxonomy routes, no `isUuid` guard applies.
	const mapped = rows.map((row) => ({
		id: row.id,
		name: row.name,
		email: row.email,
		avatar: row.image ?? '',
		role: (row.role === 'owner' ? 'owner' : 'reader') as 'owner' | 'reader',
		verified: row.emailVerified,
		banned: row.banned,
		joinedAt: row.createdAt,
		lastLogin: lastLogin[row.id] ?? null
	}));

	const now = Date.now();

	return {
		headerTitle: m.admin_readers(),
		readers: mapped,
		counts,
		invitations: pending.map((row) => ({
			id: row.id,
			email: row.email,
			role: row.role ?? 'member',
			expiresAt: row.expiresAt,
			createdAt: row.createdAt,
			expired: row.expiresAt.getTime() <= now
		})),
		// Owner-only actions; the role check is repeated inside every action.
		canInvite: getUserRole(locals.user) === 'owner',
		mailReady: isMailDeliveryAvailable()
	};
};

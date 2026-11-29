import { fail } from '@sveltejs/kit';
import { requireOwnerRole } from '$lib/server/authz';
import { isInvitableOrgRole } from '$lib/server/invitations/constants';
import { inviteReader, resendInvitation, revokeInvitation } from '$lib/server/invitations/service';
import { m } from '$lib/paraglide/messages';
import type { Actions } from './$types';

/**
 * Invitation actions for /admin/readers. Owner-only: an org admin can pass
 * better-auth's own `invitation:create` permission, but handing out site
 * memberships is a governance action, so the site-role gate (not the org
 * permission) decides here. Every action re-checks — a layout-level button
 * guard is not a server guard.
 *
 * The forms render in the readers layout (list pane), so they post to this
 * route explicitly (`/admin/readers?/invite`).
 */

function actorId(locals: App.Locals): string {
	// requireOwnerRole() redirects/403s without a session; this only satisfies
	// the type and would be a bug if reached.
	const id = locals.user?.id;
	if (!id) throw new Error('requireOwnerRole admitted a session-less request');
	return id;
}

export const actions: Actions = {
	invite: async ({ request, locals, url }) => {
		await requireOwnerRole();
		const form = await request.formData();
		const email = String(form.get('email') ?? '').trim();
		const role = String(form.get('role') ?? 'member');
		if (!email) return fail(400, { error: m.admin_readers_invite_err_email() });
		if (!isInvitableOrgRole(role)) return fail(400, { error: m.admin_readers_invite_err_role() });

		const outcome = await inviteReader({
			email,
			role,
			actorId: actorId(locals),
			origin: url.origin
		});
		switch (outcome.kind) {
			case 'invited':
				return { invited: true, email };
			case 'already_invited':
				return fail(409, { error: m.admin_readers_invite_err_exists() });
			case 'already_member':
				return fail(409, { error: m.admin_readers_invite_err_member() });
			case 'invalid_email':
				return fail(400, { error: m.admin_readers_invite_err_email() });
			case 'mail_unavailable':
				return fail(503, { error: m.admin_readers_invite_err_mail() });
			case 'mail_failed':
				return fail(502, { error: m.admin_readers_invite_err_create_send() });
			default:
				return fail(500, { error: m.admin_readers_invite_err_generic() });
		}
	},

	revoke: async ({ request, locals }) => {
		await requireOwnerRole();
		const form = await request.formData();
		const invitationId = String(form.get('invitationId') ?? '').trim();
		if (!invitationId) return fail(400, { error: m.admin_readers_invite_err_generic() });

		const outcome = await revokeInvitation({
			invitationId,
			actorId: actorId(locals),
			headers: request.headers
		});
		switch (outcome.kind) {
			case 'revoked':
				return { revoked: true };
			case 'not_found':
			case 'not_pending':
				return fail(409, { error: m.admin_readers_invite_err_gone() });
			default:
				return fail(502, { error: m.admin_readers_invite_err_generic() });
		}
	},

	resend: async ({ request, locals, url }) => {
		await requireOwnerRole();
		const form = await request.formData();
		const invitationId = String(form.get('invitationId') ?? '').trim();
		if (!invitationId) return fail(400, { error: m.admin_readers_invite_err_generic() });

		const outcome = await resendInvitation({
			invitationId,
			actorId: actorId(locals),
			origin: url.origin
		});
		switch (outcome.kind) {
			case 'resent':
				return { resent: true };
			case 'not_found':
			case 'not_pending':
				return fail(409, { error: m.admin_readers_invite_err_gone() });
			default:
				return fail(502, { error: m.admin_readers_invite_err_send() });
		}
	}
};

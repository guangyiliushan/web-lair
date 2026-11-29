import { fail, redirect } from '@sveltejs/kit';
import { acceptInvitationForUser, describeInvitation } from '$lib/server/invitations/service';
import { classifyInvitation } from '$lib/server/invitations/state';
import { m } from '$lib/paraglide/messages';
import type { Actions, PageServerLoad } from './$types';

/**
 * Public accept link (`/invitation/<id>`). The id travels in the mailed URL and
 * acts as the bearer token, but it is never enough on its own: the page asks
 * for a session and the classifier refuses when the signed-in email differs
 * from the invitation's. better-auth re-checks both on the actual accept.
 *
 * The load only reads; the accept button posts to `?/accept`. Terminal states
 * (expired / revoked / already accepted) are decided here so the page can say
 * which one it is — the plugin answers all three with INVITATION_NOT_FOUND.
 */
export const load: PageServerLoad = async ({ params, locals, url }) => {
	if (!locals.user) {
		redirect(303, `/login?redirectTo=${encodeURIComponent(url.pathname)}`);
	}

	const view = await describeInvitation(params.id);
	const state = classifyInvitation(view, locals.user.email ?? '');

	return {
		state,
		emailVerified: Boolean(locals.user.emailVerified),
		invitation: view
			? {
					email: view.email,
					role: view.role ?? 'member',
					expiresAt: view.expiresAt,
					organizationName: view.organizationName,
					inviterName: view.inviterName
				}
			: null
	};
};

export const actions: Actions = {
	accept: async ({ params, locals, request, url }) => {
		if (!locals.user) {
			redirect(303, `/login?redirectTo=${encodeURIComponent(url.pathname)}`);
		}

		const outcome = await acceptInvitationForUser({
			invitationId: params.id,
			user: {
				id: locals.user.id,
				email: locals.user.email ?? '',
				emailVerified: Boolean(locals.user.emailVerified)
			},
			headers: request.headers
		});

		switch (outcome.kind) {
			case 'accepted':
				// Reviewers/moderators land on the queue they can now use; a plain
				// member has no admin surface to open, so the site home is honest.
				// `redirect` throws (typed `never`), so returning it also satisfies
				// no-fallthrough without a dead `break`.
				return redirect(
					303,
					outcome.role === 'reviewer' || outcome.role === 'moderator' ? '/admin/comments' : '/'
				);
			case 'expired':
				return fail(400, { error: m.auth_invitation_err_expired() });
			case 'revoked':
				return fail(400, { error: m.auth_invitation_err_revoked() });
			case 'accepted_already':
				return fail(400, { error: m.auth_invitation_err_accepted() });
			case 'wrong_email':
				return fail(403, { error: m.auth_invitation_err_wrong_email() });
			case 'email_unverified':
				return fail(403, { error: m.auth_invitation_err_verify() });
			case 'not_found':
				return fail(404, { error: m.auth_invitation_err_not_found() });
			default:
				return fail(500, { error: m.auth_invitation_err_generic() });
		}
	}
};

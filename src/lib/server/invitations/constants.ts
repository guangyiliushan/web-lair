/**
 * Invitation lifetime, in one place: better-auth's `invitationExpiresIn`
 * (seconds), the mailed sentence ("expires in N hours") and the admin UI copy
 * must all read the same number. A literal in three files is how a 48-hour
 * promise turns into a 24-hour link.
 */
export const INVITATION_TTL_HOURS = 48;
export const INVITATION_TTL_SECONDS = INVITATION_TTL_HOURS * 60 * 60;

/** Organization roles a site owner may hand out from /admin/readers. */
export const INVITABLE_ORG_ROLES = ['member', 'reviewer', 'moderator'] as const;
export type InvitableOrgRole = (typeof INVITABLE_ORG_ROLES)[number];

export function isInvitableOrgRole(value: unknown): value is InvitableOrgRole {
	return typeof value === 'string' && (INVITABLE_ORG_ROLES as readonly string[]).includes(value);
}

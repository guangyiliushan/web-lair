/**
 * Invitation state, decided from the row alone.
 *
 * better-auth collapses "expired", "canceled" and "already accepted" into one
 * `INVITATION_NOT_FOUND` error, so the accept page cannot tell a user *why* the
 * link no longer works by relying on the endpoint alone. This classifier runs
 * before any plugin call (page load AND form action) and is the single source
 * of the three readable terminal states.
 */
export type InvitationState =
	'ready' | 'expired' | 'revoked' | 'accepted' | 'not_found' | 'wrong_email';

export interface InvitationRowLike {
	status: string;
	expiresAt: Date;
	email: string;
}

/**
 * Statuses are better-auth's own: `pending`, `accepted`, `canceled`,
 * `rejected`. `rejected` is not produced by this app (there is no reject
 * button), but a row in that state is just as dead as a canceled one, so it
 * shares the copy instead of getting a fourth terminal screen.
 */
const TERMINAL_STATUS_COPY: Record<string, InvitationState> = {
	canceled: 'revoked',
	rejected: 'revoked',
	accepted: 'accepted'
};

export function classifyInvitation(
	row: InvitationRowLike | null | undefined,
	userEmail: string,
	now: Date = new Date()
): InvitationState {
	if (!row) return 'not_found';
	const terminal = TERMINAL_STATUS_COPY[row.status];
	if (terminal) return terminal;
	// Fail closed on an unknown status: the only state that may render an
	// "accept" button is a row better-auth itself will accept.
	if (row.status !== 'pending') return 'revoked';
	if (row.expiresAt.getTime() <= now.getTime()) return 'expired';
	if (row.email.trim().toLowerCase() !== userEmail.trim().toLowerCase()) return 'wrong_email';
	return 'ready';
}

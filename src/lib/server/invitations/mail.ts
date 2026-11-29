import { env } from '$env/dynamic/private';
import { siteMailLang } from '$lib/server/mail/language';
import { invitationMail } from '$lib/server/mail/templates';
import { sendMailOrDevLog } from '$lib/server/mail/transport';
import { INVITATION_TTL_HOURS } from './constants';

/**
 * Absolute accept link. The invitation id IS the token: the page only shows
 * anything to a signed-in user whose verified email matches the row, so a
 * leaked link alone cannot join anyone to the organization.
 *
 * Configured ORIGIN wins (behind a proxy the request URL can carry the internal
 * host); callers that have the request origin pass it, the rest fall back to
 * the dev port.
 */
export function invitationUrl(id: string, origin?: string): string {
	return new URL(
		`/invitation/${encodeURIComponent(id)}`,
		origin || 'http://localhost:5173'
	).toString();
}

export interface InvitationMailRequest {
	id: string;
	email: string;
	role: string;
	organizationName: string;
	inviterName: string;
	/** Request origin (`env.ORIGIN` already resolved by the caller when set). */
	origin?: string;
}

/**
 * One home for invitation mail: better-auth's `sendInvitationEmail` hook and
 * the admin "resend" action must send byte-identical messages, or a resend
 * quietly becomes a different email.
 */
export async function sendInvitationMail(mail: InvitationMailRequest): Promise<void> {
	const origin = env.ORIGIN || mail.origin;
	await sendMailOrDevLog({
		to: mail.email,
		...invitationMail(await siteMailLang(), {
			url: invitationUrl(mail.id, origin),
			organizationName: mail.organizationName,
			inviterName: mail.inviterName,
			role: mail.role,
			expiresHours: INVITATION_TTL_HOURS
		})
	});
}

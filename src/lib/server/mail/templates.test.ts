import { describe, expect, it } from 'vitest';
import { invitationMail } from './templates';

/**
 * Invitation mail contract: the link (and therefore the invitation id) is in
 * the body, the expiry sentence carries the caller's number, and the role is
 * humanised per language. A mail template silently losing the URL would make
 * every invite dead on arrival.
 */
const URL = 'http://localhost:4173/invitation/abc123';

function mail(lang: 'en' | 'zh-cn' | 'ja', role = 'member') {
	return invitationMail(lang, {
		url: URL,
		organizationName: 'Web Lair',
		inviterName: 'Owner',
		role,
		expiresHours: 48
	});
}

describe('invitationMail', () => {
	it('embeds the accept URL in every language', () => {
		for (const lang of ['en', 'zh-cn', 'ja'] as const) {
			expect(mail(lang).text).toContain(URL);
		}
	});

	it('states the lifetime from the caller, not a hard-coded copy', () => {
		const rendered = mail('en');
		expect(rendered.text).toContain('48 hours');
		expect(
			invitationMail('en', {
				url: URL,
				organizationName: 'Web Lair',
				inviterName: 'Owner',
				role: 'member',
				expiresHours: 6
			}).text
		).toContain('6 hours');
	});

	it('names the organization in the subject', () => {
		expect(mail('en').subject).toBe("You're invited to Web Lair");
		expect(mail('zh-cn').subject).toContain('Web Lair');
		expect(mail('ja').subject).toContain('Web Lair');
	});

	it('humanises known roles and falls back to the raw role name', () => {
		expect(mail('en', 'reviewer').text).toContain('a reviewer');
		expect(mail('zh-cn', 'moderator').text).toContain('版主');
		expect(mail('ja', 'member').text).toContain('メンバー');
		expect(mail('en', 'member,reviewer').text).toContain('member,reviewer');
	});
});

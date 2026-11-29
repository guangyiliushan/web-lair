/**
 * Plain-text mail templates (no HTML template engine).
 * Three site languages; unknown languages fall back to English.
 */

export type MailLang = 'en' | 'zh-cn' | 'ja';

export interface RenderedMail {
	subject: string;
	text: string;
}

export function isMailLang(value: string): value is MailLang {
	return value === 'en' || value === 'zh-cn' || value === 'ja';
}

export function verifyEmailMail(lang: MailLang, url: string): RenderedMail {
	switch (lang) {
		case 'zh-cn':
			return {
				subject: '验证你的邮箱地址',
				text: `请打开下面的链接验证你的邮箱地址：\n\n${url}\n\n链接 1 小时内有效。如果这不是你本人的操作，忽略本邮件即可。\n`
			};
		case 'ja':
			return {
				subject: 'メールアドレスの確認',
				text: `以下のリンクを開いてメールアドレスを確認してください。\n\n${url}\n\nリンクの有効期限は 1 時間です。心当たりがない場合はこのメールを破棄してください。\n`
			};
		default:
			return {
				subject: 'Confirm your email address',
				text: `Open the link below to confirm your email address:\n\n${url}\n\nThe link expires in 1 hour. If you did not request this, ignore this email.\n`
			};
	}
}

export function resetPasswordMail(lang: MailLang, url: string): RenderedMail {
	switch (lang) {
		case 'zh-cn':
			return {
				subject: '重置密码',
				text: `请打开下面的链接重置密码：\n\n${url}\n\n如果这不是你本人的操作，忽略本邮件即可。\n`
			};
		case 'ja':
			return {
				subject: 'パスワードのリセット',
				text: `以下のリンクを開いてパスワードを再設定してください。\n\n${url}\n\n心当たりがない場合はこのメールを破棄してください。\n`
			};
		default:
			return {
				subject: 'Reset your password',
				text: `Open the link below to reset your password:\n\n${url}\n\nIf you did not request this, ignore this email.\n`
			};
	}
}

/**
 * Organization-role labels. The mail is plain text in the site language, so the
 * label is resolved here rather than through paraglide (the recipient is not
 * the requester; the request locale is not theirs).
 */
const INVITATION_ROLE_LABELS: Record<MailLang, Record<string, string>> = {
	en: { member: 'a member', reviewer: 'a reviewer', moderator: 'a moderator' },
	'zh-cn': { member: '成员', reviewer: '审阅者', moderator: '版主' },
	ja: { member: 'メンバー', reviewer: 'レビュアー', moderator: 'モデレーター' }
};

export interface InvitationMailInput {
	/** Absolute accept URL; carries the invitation id. */
	url: string;
	organizationName: string;
	inviterName: string;
	/** Organization role name (`member` / `reviewer` / `moderator`). */
	role: string;
	/** Lifetime in hours; the text and better-auth's `invitationExpiresIn` must agree. */
	expiresHours: number;
}

/**
 * Invitation mail. The expiry sentence is data, not copy, so the template can
 * never drift from `invitationExpiresIn` in auth.ts — the caller passes the
 * same number it configured.
 */
export function invitationMail(lang: MailLang, input: InvitationMailInput): RenderedMail {
	const role =
		INVITATION_ROLE_LABELS[lang][input.role] ?? INVITATION_ROLE_LABELS.en[input.role] ?? input.role;
	switch (lang) {
		case 'zh-cn':
			return {
				subject: `邀请你加入「${input.organizationName}」`,
				text: `你好：\n\n${input.inviterName} 邀请你以${role}身份加入「${input.organizationName}」。\n\n请打开下面的链接接受邀请：\n\n${input.url}\n\n链接 ${input.expiresHours} 小时内有效。如果这不是给你的邀请，忽略本邮件即可。\n`
			};
		case 'ja':
			return {
				subject: `「${input.organizationName}」への招待`,
				text: `こんにちは。\n\n${input.inviterName} さんから「${input.organizationName}」への招待が届いています（役割：${role}）。\n\n以下のリンクを開いて招待を承諾してください：\n\n${input.url}\n\nリンクの有効期限は ${input.expiresHours} 時間です。心当たりがない場合はこのメールを破棄してください。\n`
			};
		default:
			return {
				subject: `You're invited to ${input.organizationName}`,
				text: `Hello,\n\n${input.inviterName} invited you to join ${input.organizationName} as ${role}.\n\nOpen the link below to accept the invitation:\n\n${input.url}\n\nThe link expires in ${input.expiresHours} hours. If you were not expecting this invitation, ignore this email.\n`
			};
	}
}

export function subscriptionConfirmMail(
	lang: MailLang,
	url: string,
	unsubscribeUrl: string,
	consentVersion: string
): RenderedMail {
	switch (lang) {
		case 'zh-cn':
			return {
				subject: '确认订阅',
				text: `请打开下面的链接确认订阅：\n\n${url}\n\n如果这不是你本人的操作，忽略本邮件即可，地址不会被加入名单。\n如要彻底阻止该地址接收邮件：\n${unsubscribeUrl}\n同意版本：${consentVersion}\n`
			};
		case 'ja':
			return {
				subject: '購読の確認',
				text: `以下のリンクを開いて購読を確定してください。\n\n${url}\n\n心当たりがない場合はこのメールを破棄してください。アドレスは登録されません。\n今後このアドレスへの配信を完全に止める場合：\n${unsubscribeUrl}\n同意バージョン：${consentVersion}\n`
			};
		default:
			return {
				subject: 'Confirm your subscription',
				text: `Open the link below to confirm your subscription:\n\n${url}\n\nIf you did not request this, ignore this email — the address stays off the list.\nTo block this address permanently:\n${unsubscribeUrl}\nConsent version: ${consentVersion}\n`
			};
	}
}

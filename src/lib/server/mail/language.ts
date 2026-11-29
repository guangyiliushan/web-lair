import { isMailLang, type MailLang } from './templates';

/**
 * Auth-mail language: the site default (option `site.default_lang`), read
 * lazily so a missing options table cannot break sign-in. Falls back to English.
 *
 * Lives apart from `auth.ts` so the invitation resend path (a form action) and
 * better-auth's own hooks resolve the language through the same code.
 */
export async function siteMailLang(): Promise<MailLang> {
	try {
		const { getOption } = await import('$lib/server/config/options-registry');
		const lang = await getOption('site.default_lang');
		return typeof lang === 'string' && isMailLang(lang) ? lang : 'en';
	} catch {
		return 'en';
	}
}

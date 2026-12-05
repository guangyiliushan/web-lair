import { error } from '@sveltejs/kit';
import type { AdminRole } from '$lib/server/auth/owner';

/**
 * Settings permission matrix, two levels: the section tier is what the page
 * itself is for (profile/storage are owner control planes; integrations is a
 * read-only capability map) and the field tier is the narrower owner-only
 * fields inside an admin section (languages, privacy, webhook secrets,
 * storage credentials/purge). Loads use `settingAccess` to decide whether to
 * render an edit affordance; every action MUST re-check with
 * `assertSettingWrite` (the layout guard does not run before a form action),
 * and `read` never permits a write.
 * The eight settings sections are shared with the layout via
 * `$lib/settings/sections.ts` (a browser-safe module); this file only owns
 * the server-side tier map, which is keyed by the same union so a new
 * section cannot miss its tier.
 */
export { SETTINGS_SECTIONS, type SettingSection } from '$lib/settings/sections';
import type { SettingSection } from '$lib/settings/sections';

export type SettingTier = 'owner' | 'admin' | 'read';

export const SETTING_TIERS: Record<SettingSection, SettingTier> = {
	profile: 'owner',
	site: 'admin',
	content: 'admin',
	notifications: 'admin',
	integrations: 'read',
	storage: 'owner',
	ai: 'admin',
	account: 'admin'
};

/**
 * Owner-only fields inside an otherwise admin section. Keys are stable
 * `section.field` identifiers, not option names, so moving a page does not
 * silently widen a credential boundary.
 */
export const SETTING_FIELD_TIERS: Record<string, SettingTier> = {
	'profile.public_identity': 'owner',
	'profile.header_label': 'owner',
	'profile.home_hero': 'owner',
	'profile.content_language': 'owner',
	'site.info': 'admin',
	'site.icon': 'admin',
	'site.timezone': 'admin',
	'site.languages': 'owner',
	'site.default_lang': 'owner',
	'site.legal': 'owner',
	'comments.enabled': 'admin',
	'comments.privacy': 'owner',
	'content.license': 'owner',
	'friends.apply': 'admin',
	'friends.checks': 'admin',
	'friends.policy': 'admin',
	'presence.enabled': 'admin',
	'presence.readerView': 'admin',
	'presence.readerDots': 'admin',
	'notes.gate': 'admin',
	'notifications.mail': 'admin',
	'notifications.webhooks': 'owner',
	// Delivery preferences and the alert log are owner-only: the log names
	// comment/job ids, and a resend spends the owner's mail/Bark budget.
	// Bark device key: owner-only write path (set/rotate/clear) for the
	// encrypted DB key, with the env fallback only while no row is stored.
	'notifications.preferences': 'owner',
	'notifications.deliveries': 'owner',
	'notifications.bark': 'owner',
	'storage.provider': 'owner',
	'storage.credentials': 'owner',
	'storage.purge': 'owner',
	'storage.migration': 'owner',
	'ai.providers': 'admin',
	'ai.budget': 'admin',
	'ai.secrets': 'owner',
	'account.self': 'admin'
};

export interface SettingAccess {
	tier: SettingTier;
	editable: boolean;
}

export function settingTier(section: SettingSection, field?: string): SettingTier {
	if (field) return SETTING_FIELD_TIERS[field] ?? SETTING_TIERS[section];
	return SETTING_TIERS[section];
}

export function settingAccess(
	role: AdminRole | null | undefined,
	section: SettingSection,
	field?: string
): SettingAccess {
	const tier = settingTier(section, field);
	const editable =
		tier === 'read'
			? false
			: tier === 'owner'
				? role === 'owner'
				: role === 'owner' || role === 'admin';
	return { tier, editable };
}

/**
 * Action-side re-check. Call it after `requireAdminRole()`; it throws 403 when
 * the current role cannot write the section/field. The role is passed in (not
 * read from a request-global) so the guard is deterministic in route tests.
 */
export function assertSettingWrite(
	role: AdminRole | null | undefined,
	section: SettingSection,
	field?: string
): void {
	const { tier, editable } = settingAccess(role, section, field);
	if (editable) return;
	error(403, {
		message:
			tier === 'read'
				? 'This settings section is read-only.'
				: 'Only the site owner can change this setting.'
	});
}

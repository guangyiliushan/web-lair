import { eq, sql } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { notes, posts } from '$lib/server/db/content';
import { getOption } from '$lib/server/config/options-registry';
import {
	contentLicenseOverrideSchema,
	DEFAULT_SITE_LICENSE,
	normalizeSiteLicenseSettings,
	resolveContentLicense,
	type ContentLicense,
	type ContentLicenseOverride,
	type SiteLicenseSettings
} from '$lib/utils/content-license';

/**
 * Licensing reads/writes shared by the public detail pages and the two
 * editors.
 *
 * The site default lives in the options KV (`content.license`); per-content
 * overrides live in the row's `meta.license` JSON. Writes merge that single
 * key with `jsonb_set` so a concurrent `meta.emotions` writer cannot be
 * dropped by a read-modify-write, and a cleared override removes the key
 * with `#-` instead of leaving a JSON null behind.
 */

/** Fail-closed read: a broken option reads as "no site license". */
export async function loadSiteLicenseSettings(): Promise<SiteLicenseSettings> {
	try {
		return normalizeSiteLicenseSettings(await getOption('content.license'));
	} catch (error) {
		console.warn('[content-license] failed to load site settings; defaulting to off', error);
		return DEFAULT_SITE_LICENSE;
	}
}

/** Stored override -> effective license for one article. Malformed overrides
 * fail closed: a legal claim must never silently fall back to the site default. */
export function effectiveLicense(
	site: SiteLicenseSettings,
	override: unknown
): ContentLicense | null {
	if (override == null) return site.license;
	const parsed = contentLicenseOverrideSchema.safeParse(override);
	if (!parsed.success) {
		console.warn('[content-license] suppressing malformed stored override', override);
		return null;
	}
	return resolveContentLicense(site, parsed.data);
}

function licenseJson(override: ContentLicenseOverride): ReturnType<typeof sql.raw> {
	const text = JSON.stringify(override).replaceAll("'", "''");
	return sql.raw(`'${text}'::jsonb`);
}

/** `null` clears the override (back to inherit); `{kind:'none'}` suppresses. */
export async function setPostLicense(
	postId: string,
	override: ContentLicenseOverride | null
): Promise<boolean> {
	const meta =
		override === null
			? sql`coalesce(${posts.meta}, '{}'::jsonb) #- '{license}'`
			: sql`jsonb_set(coalesce(${posts.meta}, '{}'::jsonb), '{license}', ${licenseJson(override)})`;
	const rows = await db
		.update(posts)
		// Pin the timestamp: `$onUpdate` would otherwise mark a published post
		// as edited for a metadata-only license change.
		.set({ meta, updatedAt: sql`${posts.updatedAt}` })
		.where(eq(posts.id, postId))
		.returning({ id: posts.id });
	return rows.length > 0;
}

export async function setNoteLicense(
	noteId: string,
	override: ContentLicenseOverride | null
): Promise<boolean> {
	const meta =
		override === null
			? sql`coalesce(${notes.meta}, '{}'::jsonb) #- '{license}'`
			: sql`jsonb_set(coalesce(${notes.meta}, '{}'::jsonb), '{license}', ${licenseJson(override)})`;
	const rows = await db
		.update(notes)
		.set({ meta, updatedAt: sql`${notes.updatedAt}` })
		.where(eq(notes.id, noteId))
		.returning({ id: notes.id });
	return rows.length > 0;
}

import { z } from 'zod';

/**
 * Content licensing for posts and notes.
 *
 * Two layers: one site-wide default (`content.license` in the options KV) and
 * an optional per-content override in `posts.meta.license` /
 * `notes.meta.license`. A missing override inherits the site default; an
 * explicit `{ kind: 'none' }` suppresses it for that article only.
 *
 * The selectable set is a fixed preset list (CC combos, CC0, a few OSI
 * licenses, and "All Rights Reserved"), so the marker always has a canonical
 * name, URL and icon set.
 */

export const CC_VERSION = '4.0';

export const CC_LICENSE_IDS = ['by', 'by-sa', 'by-nc', 'by-nc-sa', 'by-nc-nd'] as const;
export type CcLicenseId = (typeof CC_LICENSE_IDS)[number];

export const SPDX_PRESET_IDS = [
	'MIT',
	'BSD-2-Clause',
	'BSD-3-Clause',
	'Apache-2.0',
	'GPL-3.0-only',
	'GPL-3.0-or-later',
	'AGPL-3.0-only',
	'AGPL-3.0-or-later'
] as const;
export type SpdxPresetId = (typeof SPDX_PRESET_IDS)[number];

export type LicenseIconId = 'cc' | 'by' | 'nc' | 'nd' | 'sa' | 'zero';

export interface CcLicense {
	kind: 'cc';
	id: CcLicenseId;
}

export interface Cc0License {
	kind: 'cc0';
}

export interface SpdxLicenseValue {
	kind: 'spdx';
	id: SpdxPresetId;
}

/** "All Rights Reserved": a visible marker without a public license URL. */
export interface ReservedLicense {
	kind: 'reserved';
}

export type ContentLicense = CcLicense | Cc0License | SpdxLicenseValue | ReservedLicense;

/** Stored override: a license, explicit suppression, or inherit (absent). */
export type ContentLicenseOverride = ContentLicense | { kind: 'none' };

export type LicensePlacement = 'footer' | 'meta';

export interface SiteLicenseSettings {
	license: ContentLicense | null;
	placement: LicensePlacement;
}

/** Off by default: an existing site gains no license block until it opts in. */
export const DEFAULT_SITE_LICENSE: SiteLicenseSettings = {
	license: null,
	placement: 'footer'
};

export const contentLicenseSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('cc'), id: z.enum(CC_LICENSE_IDS) }),
	z.object({ kind: z.literal('cc0') }),
	z.object({ kind: z.literal('spdx'), id: z.enum(SPDX_PRESET_IDS) }),
	z.object({ kind: z.literal('reserved') })
]);

export const contentLicenseOverrideSchema = z.union([
	contentLicenseSchema,
	z.object({ kind: z.literal('none') })
]);

export const siteLicenseSettingsSchema = z.object({
	license: contentLicenseSchema.nullable(),
	placement: z.enum(['footer', 'meta'])
});

/** Parse an untrusted stored value (meta JSON, options row) fail-closed. */
export function normalizeContentLicense(value: unknown): ContentLicense | null {
	const parsed = contentLicenseSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

/** Parse a stored override; unknown values return null. Public readers fail closed on that. */
export function normalizeContentLicenseOverride(value: unknown): ContentLicenseOverride | null {
	const parsed = contentLicenseOverrideSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

export function normalizeSiteLicenseSettings(value: unknown): SiteLicenseSettings {
	const parsed = siteLicenseSettingsSchema.safeParse(value);
	return parsed.success ? parsed.data : DEFAULT_SITE_LICENSE;
}

const SPDX_DISPLAY_NAMES: Record<SpdxPresetId, string> = {
	MIT: 'MIT',
	'BSD-2-Clause': 'BSD-2-Clause',
	'BSD-3-Clause': 'BSD-3-Clause',
	'Apache-2.0': 'Apache-2.0',
	'GPL-3.0-only': 'GPL-3.0-only',
	'GPL-3.0-or-later': 'GPL-3.0-or-later',
	'AGPL-3.0-only': 'AGPL-3.0-only',
	'AGPL-3.0-or-later': 'AGPL-3.0-or-later'
};

export function licenseName(license: ContentLicense): string {
	switch (license.kind) {
		case 'cc':
			return `CC ${license.id.toUpperCase()} ${CC_VERSION}`;
		case 'cc0':
			return 'CC0 1.0';
		case 'spdx':
			return SPDX_DISPLAY_NAMES[license.id];
		case 'reserved':
			return 'All Rights Reserved';
	}
}

export function licenseUrl(license: ContentLicense): string | null {
	switch (license.kind) {
		case 'cc':
			return `https://creativecommons.org/licenses/${license.id}/${CC_VERSION}/`;
		case 'cc0':
			return 'https://creativecommons.org/publicdomain/zero/1.0/';
		case 'spdx':
			return `https://spdx.org/licenses/${license.id}.html`;
		case 'reserved':
			return null;
	}
}

export function licenseIcons(license: ContentLicense): LicenseIconId[] {
	switch (license.kind) {
		case 'cc': {
			const icons: LicenseIconId[] = ['cc', 'by'];
			if (license.id.includes('nc')) icons.push('nc');
			if (license.id.includes('sa')) icons.push('sa');
			if (license.id.includes('nd')) icons.push('nd');
			return icons;
		}
		case 'cc0':
			return ['cc', 'zero'];
		default:
			return [];
	}
}

/** Site default + per-content override -> what a page should render. */
export function resolveContentLicense(
	site: SiteLicenseSettings,
	override: ContentLicenseOverride | null | undefined
): ContentLicense | null {
	if (override == null) return site.license;
	if (override.kind === 'none') return null;
	return override;
}

/* ── Form encoding ─────────────────────────────────────────────────────
 * One `<select>` value encodes the whole choice, so the picker stays a
 * single control: `cc:<id>`, `cc0`, `spdx:<id>`, `reserved`, plus the
 * `inherit` / `off` entries that mean "no concrete license".
 */
export const LICENSE_FORM_MODES = [
	'inherit',
	'off',
	'cc:by',
	'cc:by-sa',
	'cc:by-nc',
	'cc:by-nc-sa',
	'cc:by-nc-nd',
	'cc0',
	'spdx:MIT',
	'spdx:BSD-2-Clause',
	'spdx:BSD-3-Clause',
	'spdx:Apache-2.0',
	'spdx:GPL-3.0-only',
	'spdx:GPL-3.0-or-later',
	'spdx:AGPL-3.0-only',
	'spdx:AGPL-3.0-or-later',
	'reserved'
] as const;
export type LicenseFormMode = (typeof LICENSE_FORM_MODES)[number];

/** Stored license -> the picker's select value. */
export function licenseFormMode(license: ContentLicense | null): LicenseFormMode {
	if (!license) return 'off';
	switch (license.kind) {
		case 'cc':
			return `cc:${license.id}`;
		case 'cc0':
			return 'cc0';
		case 'spdx':
			return `spdx:${license.id}`;
		case 'reserved':
			return 'reserved';
	}
}

/** Stored override -> the editor picker's select value. */
export function licenseOverrideFormMode(override: ContentLicenseOverride | null): LicenseFormMode {
	if (override == null) return 'inherit';
	if (override.kind === 'none') return 'off';
	return licenseFormMode(override);
}

type FormReader = (name: string) => string | null;

export type SiteLicenseFormResult = { ok: true; license: ContentLicense | null } | { ok: false };

export type LicenseOverrideFormResult =
	{ ok: true; override: ContentLicenseOverride | null } | { ok: false };

function readMode(get: FormReader): LicenseFormMode | null {
	const raw = (get('licenseMode') ?? '').trim();
	return (LICENSE_FORM_MODES as readonly string[]).includes(raw) ? (raw as LicenseFormMode) : null;
}

function modeToLicense(mode: LicenseFormMode): ContentLicense | null {
	const value = mode.startsWith('cc:')
		? { kind: 'cc', id: mode.slice(3) }
		: mode.startsWith('spdx:')
			? { kind: 'spdx', id: mode.slice(5) }
			: mode === 'cc0'
				? { kind: 'cc0' }
				: mode === 'reserved'
					? { kind: 'reserved' }
					: null;
	if (value === null) return null;
	const parsed = contentLicenseSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

/** Picker labels resolve through the same canonical names the page renders. */
export function licenseForMode(mode: LicenseFormMode): ContentLicense | null {
	return modeToLicense(mode);
}

/** Site settings form: `off` clears the default license. */
export function readSiteLicenseForm(get: FormReader): SiteLicenseFormResult {
	const mode = readMode(get);
	if (!mode || mode === 'inherit') return { ok: false };
	if (mode === 'off') return { ok: true, license: null };
	const license = modeToLicense(mode);
	return license ? { ok: true, license } : { ok: false };
}

/** Editor form: `inherit` drops the override back to the site default. */
export function readLicenseOverrideForm(get: FormReader): LicenseOverrideFormResult {
	const mode = readMode(get);
	if (!mode) return { ok: false };
	if (mode === 'inherit') return { ok: true, override: null };
	if (mode === 'off') return { ok: true, override: { kind: 'none' } };
	const license = modeToLicense(mode);
	return license ? { ok: true, override: license } : { ok: false };
}

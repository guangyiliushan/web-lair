import { describe, expect, it } from 'vitest';
import {
	DEFAULT_SITE_LICENSE,
	LICENSE_FORM_MODES,
	licenseFormMode,
	licenseIcons,
	licenseName,
	licenseOverrideFormMode,
	licenseUrl,
	normalizeContentLicense,
	normalizeSiteLicenseSettings,
	readLicenseOverrideForm,
	readSiteLicenseForm,
	resolveContentLicense,
	type ContentLicense
} from './content-license';

const BY_NC_SA: ContentLicense = { kind: 'cc', id: 'by-nc-sa' };

function form(entries: Record<string, string>) {
	return (name: string) => entries[name] ?? null;
}

describe('licenseName / licenseUrl', () => {
	it('renders the canonical name and deed URL for every CC preset', () => {
		expect(licenseName(BY_NC_SA)).toBe('CC BY-NC-SA 4.0');
		expect(licenseUrl(BY_NC_SA)).toBe('https://creativecommons.org/licenses/by-nc-sa/4.0/');
		expect(licenseName({ kind: 'cc', id: 'by' })).toBe('CC BY 4.0');
		expect(licenseName({ kind: 'cc', id: 'by-nc-nd' })).toBe('CC BY-NC-ND 4.0');
		expect(licenseName({ kind: 'cc0' })).toBe('CC0 1.0');
		expect(licenseUrl({ kind: 'cc0' })).toBe('https://creativecommons.org/publicdomain/zero/1.0/');
	});

	it('uses the short SPDX display names and the SPDX license pages', () => {
		expect(licenseName({ kind: 'spdx', id: 'MIT' })).toBe('MIT');
		expect(licenseName({ kind: 'spdx', id: 'GPL-3.0-only' })).toBe('GPL-3.0-only');
		expect(licenseName({ kind: 'spdx', id: 'GPL-3.0-or-later' })).toBe('GPL-3.0-or-later');
		expect(licenseName({ kind: 'spdx', id: 'AGPL-3.0-only' })).toBe('AGPL-3.0-only');
		expect(licenseName({ kind: 'spdx', id: 'AGPL-3.0-or-later' })).toBe('AGPL-3.0-or-later');
		expect(licenseUrl({ kind: 'spdx', id: 'MIT' })).toBe('https://spdx.org/licenses/MIT.html');
	});

	it('renders All Rights Reserved without a link', () => {
		expect(licenseName({ kind: 'reserved' })).toBe('All Rights Reserved');
		expect(licenseUrl({ kind: 'reserved' })).toBeNull();
	});
});

describe('licenseIcons', () => {
	it('lists CC icons in condition order', () => {
		expect(licenseIcons(BY_NC_SA)).toEqual(['cc', 'by', 'nc', 'sa']);
		expect(licenseIcons({ kind: 'cc', id: 'by-nc-nd' })).toEqual(['cc', 'by', 'nc', 'nd']);
		expect(licenseIcons({ kind: 'cc0' })).toEqual(['cc', 'zero']);
		expect(licenseIcons({ kind: 'spdx', id: 'MIT' })).toEqual([]);
		expect(licenseIcons({ kind: 'reserved' })).toEqual([]);
	});
});

describe('normalizeContentLicense', () => {
	it('accepts the presets and rejects anything outside the list', () => {
		expect(normalizeContentLicense({ kind: 'cc', id: 'by-nc-nd' })).toEqual({
			kind: 'cc',
			id: 'by-nc-nd'
		});
		expect(normalizeContentLicense({ kind: 'cc', id: 'by-nd' })).toBeNull();
		expect(normalizeContentLicense({ kind: 'spdx', id: 'MPL-2.0' })).toBeNull();
		expect(normalizeContentLicense({ kind: 'spdx', id: 'MIT' })).toEqual({
			kind: 'spdx',
			id: 'MIT'
		});
		expect(normalizeContentLicense({ kind: 'nope' })).toBeNull();
	});
});

describe('resolveContentLicense', () => {
	const site = { license: BY_NC_SA, placement: 'footer' as const };

	it('inherits the site default when no override is stored', () => {
		expect(resolveContentLicense(site, null)).toEqual(BY_NC_SA);
		expect(resolveContentLicense(site, undefined)).toEqual(BY_NC_SA);
	});

	it('lets an article suppress the site default', () => {
		expect(resolveContentLicense(site, { kind: 'none' })).toBeNull();
	});

	it('prefers the article license over the site default', () => {
		const mit: ContentLicense = { kind: 'spdx', id: 'MIT' };
		expect(resolveContentLicense(site, mit)).toEqual(mit);
	});
});

describe('site settings normalization', () => {
	it('falls back to off on malformed stored values', () => {
		expect(
			normalizeSiteLicenseSettings({ license: { kind: 'nope' }, placement: 'footer' })
		).toEqual(DEFAULT_SITE_LICENSE);
	});

	it('keeps a valid placement and license', () => {
		expect(normalizeSiteLicenseSettings({ license: BY_NC_SA, placement: 'meta' })).toEqual({
			license: BY_NC_SA,
			placement: 'meta'
		});
	});
});

describe('form modes', () => {
	it('maps stored values back to select values', () => {
		expect(licenseFormMode(null)).toBe('off');
		expect(licenseFormMode(BY_NC_SA)).toBe('cc:by-nc-sa');
		expect(licenseFormMode({ kind: 'spdx', id: 'MIT' })).toBe('spdx:MIT');
		expect(licenseFormMode({ kind: 'spdx', id: 'GPL-3.0-or-later' })).toBe('spdx:GPL-3.0-or-later');
		expect(licenseOverrideFormMode(null)).toBe('inherit');
		expect(licenseOverrideFormMode({ kind: 'none' })).toBe('off');
		expect(licenseOverrideFormMode({ kind: 'reserved' })).toBe('reserved');
	});

	it('keeps inherit and off as the only non-license modes', () => {
		for (const mode of LICENSE_FORM_MODES) {
			if (mode === 'inherit' || mode === 'off') continue;
			expect(readLicenseOverrideForm(form({ licenseMode: mode }))).toMatchObject({ ok: true });
		}
	});
});

describe('form readers', () => {
	it('reads a CC preset from the site form', () => {
		expect(readSiteLicenseForm(form({ licenseMode: 'cc:by-nc-sa' }))).toEqual({
			ok: true,
			license: BY_NC_SA
		});
	});

	it('treats off as no site license and inherit as an editor-only mode', () => {
		expect(readSiteLicenseForm(form({ licenseMode: 'off' }))).toEqual({ ok: true, license: null });
		expect(readSiteLicenseForm(form({ licenseMode: 'inherit' }))).toEqual({ ok: false });
		expect(readSiteLicenseForm(form({}))).toEqual({ ok: false });
	});

	it('maps inherit to a null override and off to explicit suppression', () => {
		expect(readLicenseOverrideForm(form({ licenseMode: 'inherit' }))).toEqual({
			ok: true,
			override: null
		});
		expect(readLicenseOverrideForm(form({ licenseMode: 'off' }))).toEqual({
			ok: true,
			override: { kind: 'none' }
		});
	});

	it('reads SPDX and All Rights Reserved values', () => {
		expect(readLicenseOverrideForm(form({ licenseMode: 'spdx:Apache-2.0' }))).toEqual({
			ok: true,
			override: { kind: 'spdx', id: 'Apache-2.0' }
		});
		expect(readLicenseOverrideForm(form({ licenseMode: 'reserved' }))).toEqual({
			ok: true,
			override: { kind: 'reserved' }
		});
	});
});

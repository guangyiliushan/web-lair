import { describe, expect, it } from 'vitest';
import {
	DEFAULT_SITE_LEGAL,
	isExternalHref,
	resolveLegalFooter,
	siteLegalSchema,
	toLegalFooterSettings,
	type LegalNotice,
	type SiteLegalSettings
} from './site-legal.ts';

function profile(mutate: (value: SiteLegalSettings) => void = () => {}): SiteLegalSettings {
	const value = structuredClone(DEFAULT_SITE_LEGAL);
	mutate(value);
	return value;
}

function notice(overrides: Partial<LegalNotice> = {}): LegalNotice {
	return {
		id: 'icp-main',
		kind: 'icp',
		label: '',
		value: '京ICP备12345678号-1',
		href: 'https://beian.miit.gov.cn/',
		external: true,
		enabled: true,
		order: 0,
		showLabel: true,
		...overrides
	};
}

const baseInput = {
	year: 2026,
	siteName: 'Web Lair',
	siteLicense: null
};

describe('siteLegalSchema', () => {
	it('accepts the product default', () => {
		expect(siteLegalSchema.safeParse(DEFAULT_SITE_LEGAL).success).toBe(true);
	});

	it('requires a value only for an enabled notice', () => {
		const disabled = profile((value) => {
			value.notices = [notice({ enabled: false, value: '' })];
		});
		expect(siteLegalSchema.safeParse(disabled).success).toBe(true);

		const enabled = profile((value) => {
			value.notices = [notice({ value: '' })];
		});
		expect(siteLegalSchema.safeParse(enabled).success).toBe(false);
	});

	it('requires label and target for an enabled custom link', () => {
		const missing = profile((value) => {
			value.customLinks = [
				{ id: 'security', label: '', href: '', external: false, enabled: true, order: 0 }
			];
		});
		expect(siteLegalSchema.safeParse(missing).success).toBe(false);

		const valid = profile((value) => {
			value.customLinks = [
				{
					id: 'security',
					label: 'Security',
					href: '/security',
					external: false,
					enabled: true,
					order: 0
				}
			];
		});
		expect(siteLegalSchema.safeParse(valid).success).toBe(true);
	});

	it('rejects script URLs', () => {
		const value = profile((update) => {
			update.links.terms.href = 'javascript:alert(1)';
		});
		expect(siteLegalSchema.safeParse(value).success).toBe(false);
	});

	it('rejects duplicate ids across custom links and notices', () => {
		const value = profile((update) => {
			update.customLinks = [
				{
					id: 'shared',
					label: 'Security',
					href: '/security',
					external: false,
					enabled: true,
					order: 0
				}
			];
			update.notices = [notice({ id: 'shared' })];
		});
		expect(siteLegalSchema.safeParse(value).success).toBe(false);
	});
});

describe('resolveLegalFooter', () => {
	it('projects only the operator fields the footer renders', () => {
		const full = profile((value) => {
			value.operator.legalName = 'Example GmbH';
			value.operator.addressLines = ['Private Street 1'];
			value.operator.email = 'legal@example.com';
			value.operator.phone = '+49 30 1234';
			value.operator.vatId = 'DE123456789';
			value.operator.lang = 'de-DE';
		});
		const projected = toLegalFooterSettings(full);
		expect(projected.operator).toEqual({
			legalName: 'Example GmbH',
			email: 'legal@example.com',
			lang: 'de-DE'
		});
		expect(projected.operator).not.toHaveProperty('addressLines');
		expect(projected.operator).not.toHaveProperty('phone');
		expect(projected.operator).not.toHaveProperty('vatId');
	});

	it('uses the site name and reserved fallback when no operator/license is configured', () => {
		const resolved = resolveLegalFooter(profile(), baseInput);
		expect(resolved.copyright).toMatchObject({
			enabled: true,
			year: '2026',
			yearDateTime: '2026',
			holder: 'Web Lair',
			license: { kind: 'reserved' },
			showPoweredBy: true
		});
		expect(resolved.links.map((link) => link.key)).toEqual(['terms', 'privacy', 'cookies']);
		expect(resolved.notices).toEqual([]);
	});

	it('uses the owner display name before the site brand when the legal name is blank', () => {
		const resolved = resolveLegalFooter(profile(), {
			...baseInput,
			ownerName: 'Guangyi'
		});
		expect(resolved.copyright.holder).toBe('Guangyi');
	});

	it('prefers the configured operator legal name over the owner display name', () => {
		const resolved = resolveLegalFooter(
			profile((value) => {
				value.operator.legalName = 'Example GmbH';
			}),
			{ ...baseInput, ownerName: 'Guangyi' }
		);
		expect(resolved.copyright.holder).toBe('Example GmbH');
	});

	it('keeps the site brand when the holder is explicitly set to site', () => {
		const resolved = resolveLegalFooter(
			profile((value) => {
				value.copyright.holder = 'site';
			}),
			{ ...baseInput, ownerName: 'Guangyi' }
		);
		expect(resolved.copyright.holder).toBe('Web Lair');
	});

	it('uses the site content license when licenseMode is site', () => {
		const resolved = resolveLegalFooter(profile(), {
			...baseInput,
			siteLicense: { kind: 'cc', id: 'by-sa' }
		});
		expect(resolved.copyright.license).toEqual({ kind: 'cc', id: 'by-sa' });
		expect(resolved.copyright.customLicense).toBeNull();
	});

	it('supports a custom holder, year range and custom license', () => {
		const resolved = resolveLegalFooter(
			profile((value) => {
				value.operator.legalName = 'Example GmbH';
				value.copyright.holder = 'custom';
				value.copyright.customHolder = 'Example Legal';
				value.copyright.yearMode = 'range';
				value.copyright.startYear = 2020;
				value.copyright.licenseMode = 'custom';
				value.copyright.customLicenseName = 'Internal License';
				value.copyright.customLicenseUrl = 'https://example.com/license';
			}),
			baseInput
		);
		expect(resolved.copyright).toMatchObject({
			year: '2020–2026',
			yearDateTime: null,
			holder: 'Example Legal',
			license: null,
			customLicense: { name: 'Internal License', url: 'https://example.com/license' }
		});
	});

	it('sorts and filters custom links and notices', () => {
		const resolved = resolveLegalFooter(
			profile((value) => {
				value.customLinks = [
					{
						id: 'second',
						label: 'Second',
						href: 'https://example.com/second',
						external: true,
						enabled: true,
						order: 2
					},
					{
						id: 'first',
						label: 'First',
						href: '/first',
						external: false,
						enabled: true,
						order: 1
					},
					{
						id: 'off',
						label: 'Off',
						href: '/off',
						external: false,
						enabled: false,
						order: 0
					}
				];
				value.notices = [
					notice({ id: 'second', value: 'second', order: 2 }),
					notice({ id: 'first', value: 'first', order: 1 }),
					notice({ id: 'off', value: '', enabled: false, order: 0 })
				];
			}),
			baseInput
		);
		expect(resolved.links.map((link) => link.label)).toEqual([
			undefined,
			undefined,
			undefined,
			'First',
			'Second'
		]);
		expect(resolved.links.at(-2)?.external).toBe(false);
		expect(resolved.links.at(-1)?.external).toBe(true);
		expect(resolved.notices.map((item) => item.value)).toEqual(['first', 'second']);
	});

	it('keeps the copyright line when the legal block is disabled', () => {
		const resolved = resolveLegalFooter(
			profile((value) => {
				value.enabled = false;
			}),
			baseInput
		);
		expect(resolved.links).toEqual([]);
		expect(resolved.notices).toEqual([]);
		expect(resolved.copyright.enabled).toBe(true);
	});

	it('passes the configured framework credit through', () => {
		const resolved = resolveLegalFooter(
			profile((value) => {
				value.copyright.poweredByName = 'my-lair';
				value.copyright.poweredByUrl = 'https://example.com/my-lair';
			}),
			baseInput
		);
		expect(resolved.copyright).toMatchObject({
			showPoweredBy: true,
			poweredByName: 'my-lair',
			poweredByUrl: 'https://example.com/my-lair'
		});
	});

	it('can suppress the license marker and the copyright line independently', () => {
		const resolved = resolveLegalFooter(
			profile((value) => {
				value.copyright.enabled = false;
				value.copyright.licenseMode = 'none';
			}),
			baseInput
		);
		expect(resolved.copyright.enabled).toBe(false);
		expect(resolved.copyright.license).toBeNull();
	});
});

describe('isExternalHref', () => {
	it('classifies absolute, protocol-relative and mail links as external', () => {
		expect(isExternalHref('https://example.com')).toBe(true);
		expect(isExternalHref('//example.com')).toBe(true);
		expect(isExternalHref('mailto:legal@example.com')).toBe(true);
		expect(isExternalHref('/terms')).toBe(false);
	});
});

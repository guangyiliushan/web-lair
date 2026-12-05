import { z } from 'zod';
import type { ContentLicense } from './content-license.ts';

/**
 * Site-wide legal footer profile.
 *
 * One profile per deployment: the operator's identity, the copyright line,
 * the built-in legal route links, arbitrary custom links and the regional
 * compliance notices (ICP, public-security filing, VAT ID, register number,
 * consumer-dispute statement, custom). The owner decides every part; the
 * defaults only keep the footer useful before the first edit.
 *
 * The profile never decides anything from the visitor's location. A regional
 * notice is shown because the owner turned it on for this deployment, not
 * because a request carried a country header.
 */

export const LEGAL_PRESETS = ['global', 'cn', 'de', 'jp', 'custom'] as const;
export type LegalPreset = (typeof LEGAL_PRESETS)[number];

export const LEGAL_LINK_KEYS = ['terms', 'privacy', 'cookies', 'imprint'] as const;
export type LegalLinkKey = (typeof LEGAL_LINK_KEYS)[number];

export const LEGAL_NOTICE_KINDS = [
	'icp',
	'publicSecurity',
	'vat',
	'register',
	'responsible',
	'consumerDispute',
	'custom'
] as const;
export type LegalNoticeKind = (typeof LEGAL_NOTICE_KINDS)[number];

export const LEGAL_PLACEMENTS = ['column', 'bottom'] as const;
export type LegalPlacement = (typeof LEGAL_PLACEMENTS)[number];

export const COPYRIGHT_HOLDERS = ['operator', 'site', 'custom'] as const;
export type CopyrightHolder = (typeof COPYRIGHT_HOLDERS)[number];

export const COPYRIGHT_YEAR_MODES = ['current', 'range', 'custom'] as const;
export type CopyrightYearMode = (typeof COPYRIGHT_YEAR_MODES)[number];

export const COPYRIGHT_LICENSE_MODES = ['site', 'reserved', 'none', 'custom'] as const;
export type CopyrightLicenseMode = (typeof COPYRIGHT_LICENSE_MODES)[number];

export interface LegalLink {
	enabled: boolean;
	href: string;
}

export interface LegalCustomLink {
	id: string;
	label: string;
	href: string;
	external: boolean;
	enabled: boolean;
	order: number;
}

export interface LegalNotice {
	id: string;
	kind: LegalNoticeKind;
	label: string;
	value: string;
	href: string;
	external: boolean;
	enabled: boolean;
	order: number;
	showLabel: boolean;
}

export interface LegalOperator {
	legalName: string;
	displayName: string;
	addressLines: string[];
	country: string;
	email: string;
	phone: string;
	website: string;
	lang: string;
	registerCourt: string;
	registerNumber: string;
	vatId: string;
	supervisoryAuthority: string;
	responsiblePerson: string;
}

export interface LegalCopyright {
	enabled: boolean;
	holder: CopyrightHolder;
	customHolder: string;
	yearMode: CopyrightYearMode;
	startYear: number | null;
	customYear: string;
	licenseMode: CopyrightLicenseMode;
	customLicenseName: string;
	customLicenseUrl: string;
	showPoweredBy: boolean;
	poweredByName: string;
	poweredByUrl: string;
	notice: string;
}

export interface SiteLegalSettings {
	enabled: boolean;
	preset: LegalPreset;
	operator: LegalOperator;
	copyright: LegalCopyright;
	links: Record<LegalLinkKey, LegalLink>;
	customLinks: LegalCustomLink[];
	notices: LegalNotice[];
	placements: { links: LegalPlacement; notices: LegalPlacement };
	updatedAt: string;
}

/**
 * The footer only needs the operator fields it actually renders. Keeping the
 * address, phone, register number and VAT out of this projection means they
 * are not serialised into every public page's `data` payload; the imprint and
 * privacy routes load the full profile on their own pages instead.
 */
export type LegalFooterOperator = Pick<LegalOperator, 'legalName' | 'email' | 'lang'>;

export interface LegalFooterSettings {
	enabled: boolean;
	operator: LegalFooterOperator;
	copyright: LegalCopyright;
	links: Record<LegalLinkKey, LegalLink>;
	customLinks: LegalCustomLink[];
	notices: LegalNotice[];
	placements: { links: LegalPlacement; notices: LegalPlacement };
	updatedAt: string;
}

export function toLegalFooterSettings(settings: SiteLegalSettings): LegalFooterSettings {
	return {
		enabled: settings.enabled,
		operator: {
			legalName: settings.operator.legalName,
			email: settings.operator.email,
			lang: settings.operator.lang
		},
		copyright: settings.copyright,
		links: settings.links,
		customLinks: settings.customLinks,
		notices: settings.notices,
		placements: settings.placements,
		updatedAt: settings.updatedAt
	};
}

const MAX_TEXT = 300;
const MAX_LABEL = 120;
const MAX_URL = 2048;

const hrefSchema = z
	.string()
	.trim()
	.max(MAX_URL)
	.refine(
		(value) =>
			value === '' ||
			/^\/(?!\/)/.test(value) ||
			/^https?:\/\//i.test(value) ||
			/^mailto:/i.test(value),
		{ message: 'Use a site-relative path, an http(s) URL or a mailto: link.' }
	);

const idSchema = z
	.string()
	.trim()
	.min(1)
	.max(64)
	.regex(/^[a-z0-9][a-z0-9-]*$/, {
		message: 'Use lowercase letters, digits and hyphens only.'
	});

const legalLinkSchema = z
	.object({ enabled: z.boolean(), href: hrefSchema })
	.superRefine((value, ctx) => {
		if (value.enabled && value.href === '') {
			ctx.addIssue({ code: 'custom', path: ['href'], message: 'A link target is required.' });
		}
	});

const customLinkSchema = z
	.object({
		id: idSchema,
		label: z.string().trim().max(MAX_LABEL),
		href: hrefSchema,
		external: z.boolean(),
		enabled: z.boolean(),
		order: z.number().int().min(0).max(999)
	})
	.superRefine((value, ctx) => {
		if (!value.enabled) return;
		if (value.label === '') {
			ctx.addIssue({ code: 'custom', path: ['label'], message: 'A label is required.' });
		}
		if (value.href === '') {
			ctx.addIssue({ code: 'custom', path: ['href'], message: 'A link target is required.' });
		}
	});

const noticeSchema = z
	.object({
		id: idSchema,
		kind: z.enum(LEGAL_NOTICE_KINDS),
		label: z.string().trim().max(MAX_LABEL),
		value: z.string().trim().max(MAX_TEXT),
		href: hrefSchema,
		external: z.boolean(),
		enabled: z.boolean(),
		order: z.number().int().min(0).max(999),
		showLabel: z.boolean()
	})
	.superRefine((value, ctx) => {
		if (!value.enabled) return;
		if (value.value === '') {
			ctx.addIssue({ code: 'custom', path: ['value'], message: 'A value is required.' });
		}
		if (value.kind === 'custom' && value.showLabel && value.label === '') {
			ctx.addIssue({ code: 'custom', path: ['label'], message: 'A label is required.' });
		}
	});

const operatorSchema = z.object({
	legalName: z.string().trim().max(200),
	displayName: z.string().trim().max(120),
	addressLines: z.array(z.string().trim().max(200)).max(5),
	country: z
		.string()
		.trim()
		.max(2)
		.refine((value) => value === '' || /^[A-Z]{2}$/.test(value), {
			message: 'Use a two-letter ISO 3166-1 alpha-2 country code.'
		}),
	email: z.union([z.literal(''), z.string().trim().email().max(200)]),
	phone: z.string().trim().max(60),
	website: z
		.string()
		.trim()
		.max(MAX_URL)
		.refine((value) => value === '' || /^https:\/\//i.test(value), {
			message: 'Use an https:// URL.'
		}),
	lang: z
		.string()
		.trim()
		.max(35)
		.refine((value) => value === '' || /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(value), {
			message: 'Use a BCP-47 language tag such as zh-CN or de-DE.'
		}),
	registerCourt: z.string().trim().max(120),
	registerNumber: z.string().trim().max(80),
	vatId: z.string().trim().max(40),
	supervisoryAuthority: z.string().trim().max(200),
	responsiblePerson: z.string().trim().max(200)
});

const copyrightSchema = z
	.object({
		enabled: z.boolean(),
		holder: z.enum(COPYRIGHT_HOLDERS),
		customHolder: z.string().trim().max(200),
		yearMode: z.enum(COPYRIGHT_YEAR_MODES),
		startYear: z.number().int().min(1900).max(2200).nullable(),
		customYear: z.string().trim().max(40),
		licenseMode: z.enum(COPYRIGHT_LICENSE_MODES),
		customLicenseName: z.string().trim().max(MAX_LABEL),
		customLicenseUrl: z
			.string()
			.trim()
			.max(MAX_URL)
			.refine((value) => value === '' || /^https:\/\//i.test(value), {
				message: 'Use an https:// URL.'
			}),
		showPoweredBy: z.boolean(),
		poweredByName: z.string().trim().max(MAX_LABEL).default('web-lair'),
		poweredByUrl: z
			.string()
			.trim()
			.max(MAX_URL)
			.refine((value) => value === '' || /^https:\/\//i.test(value), {
				message: 'Use an https:// URL.'
			})
			.default('https://github.com/guangyiliushan/web-lair'),
		notice: z.string().trim().max(MAX_TEXT)
	})
	.superRefine((value, ctx) => {
		if (value.yearMode === 'range' && value.startYear === null) {
			ctx.addIssue({ code: 'custom', path: ['startYear'], message: 'A start year is required.' });
		}
		if (value.licenseMode === 'custom' && value.customLicenseName === '') {
			ctx.addIssue({
				code: 'custom',
				path: ['customLicenseName'],
				message: 'A license name is required.'
			});
		}
		if (value.showPoweredBy && value.poweredByName === '') {
			ctx.addIssue({
				code: 'custom',
				path: ['poweredByName'],
				message: 'A framework name is required when the credit is enabled.'
			});
		}
	});

export const siteLegalSchema = z
	.object({
		enabled: z.boolean(),
		preset: z.enum(LEGAL_PRESETS),
		operator: operatorSchema,
		copyright: copyrightSchema,
		links: z.object({
			terms: legalLinkSchema,
			privacy: legalLinkSchema,
			cookies: legalLinkSchema,
			imprint: legalLinkSchema
		}),
		customLinks: z.array(customLinkSchema).max(20),
		notices: z.array(noticeSchema).max(30),
		placements: z.object({
			links: z.enum(LEGAL_PLACEMENTS),
			notices: z.enum(LEGAL_PLACEMENTS)
		}),
		updatedAt: z.string().trim().max(40)
	})
	.superRefine((value, ctx) => {
		// Keyed each blocks use these ids; a duplicate would throw at render
		// time, so reject it at the settings boundary instead.
		const ids = [...value.customLinks, ...value.notices].map((row) => row.id);
		if (new Set(ids).size !== ids.length) {
			ctx.addIssue({
				code: 'custom',
				path: ['customLinks'],
				message: 'Custom link and notice ids must be unique.'
			});
		}
	});

export const DEFAULT_SITE_LEGAL: SiteLegalSettings = {
	enabled: true,
	preset: 'global',
	operator: {
		legalName: '',
		displayName: '',
		addressLines: [],
		country: '',
		email: '',
		phone: '',
		website: '',
		lang: '',
		registerCourt: '',
		registerNumber: '',
		vatId: '',
		supervisoryAuthority: '',
		responsiblePerson: ''
	},
	copyright: {
		enabled: true,
		holder: 'operator',
		customHolder: '',
		yearMode: 'current',
		startYear: null,
		customYear: '',
		licenseMode: 'site',
		customLicenseName: '',
		customLicenseUrl: '',
		showPoweredBy: true,
		poweredByName: 'web-lair',
		poweredByUrl: 'https://github.com/guangyiliushan/web-lair',
		notice: ''
	},
	links: {
		terms: { enabled: true, href: '/terms' },
		privacy: { enabled: true, href: '/privacy' },
		cookies: { enabled: true, href: '/cookies' },
		imprint: { enabled: false, href: '/imprint' }
	},
	customLinks: [],
	notices: [],
	placements: { links: 'column', notices: 'bottom' },
	updatedAt: ''
};

/** Accept an untrusted stored value and fall back to the product default. */
export function normalizeSiteLegalSettings(value: unknown): SiteLegalSettings {
	const parsed = siteLegalSchema.safeParse(value);
	return parsed.success ? parsed.data : structuredClone(DEFAULT_SITE_LEGAL);
}

export function isExternalHref(href: string): boolean {
	return /^(https?:)?\/\//i.test(href) || /^mailto:/i.test(href);
}

export interface ResolvedLegalLink {
	key: string;
	labelKey?: LegalLinkKey;
	label?: string;
	href: string;
	external: boolean;
}

export interface ResolvedLegalNotice {
	key: string;
	kind: LegalNoticeKind;
	label?: string;
	value: string;
	href: string;
	external: boolean;
	showLabel: boolean;
}

export interface ResolvedCopyright {
	enabled: boolean;
	year: string;
	yearDateTime: string | null;
	holder: string;
	holderLang?: string;
	license: ContentLicense | null;
	customLicense: { name: string; url: string } | null;
	notice: string;
	showPoweredBy: boolean;
	poweredByName: string;
	poweredByUrl: string;
}

export interface ResolvedLegalFooter {
	links: ResolvedLegalLink[];
	notices: ResolvedLegalNotice[];
	copyright: ResolvedCopyright;
}

export interface ResolveLegalFooterInput {
	/** Current year in the site's timezone; supplied by the server load. */
	year: number;
	siteName: string;
	/** Owner profile display name, used before the site brand in the copyright fallback. */
	ownerName?: string;
	/** `content.license` default; null means no site declaration. */
	siteLicense: ContentLicense | null;
}

/** Chrome payload passed from the layout to the footer. */
export interface LegalFooterData extends ResolveLegalFooterInput {
	settings: LegalFooterSettings;
}

function copyrightYear(copyright: LegalCopyright, current: number): string {
	if (copyright.yearMode === 'range' && copyright.startYear !== null) {
		const start = Math.min(copyright.startYear, current);
		return start === current ? String(current) : `${start}–${current}`;
	}
	if (copyright.yearMode === 'custom' && copyright.customYear !== '') {
		return copyright.customYear;
	}
	return String(current);
}

function copyrightHolder(
	copyright: LegalCopyright,
	settings: LegalFooterSettings,
	siteName: string,
	ownerName?: string
) {
	if (copyright.holder === 'custom' && copyright.customHolder !== '') return copyright.customHolder;
	if (copyright.holder === 'operator' && settings.operator.legalName !== '') {
		return settings.operator.legalName;
	}
	if (copyright.holder === 'site') return siteName;
	// A personal blog usually wants the owner's name, not the site brand, when
	// the legal name is still blank. The admin hint documents this fallback.
	if (ownerName?.trim()) return ownerName.trim();
	return siteName;
}

function copyrightLicense(
	copyright: LegalCopyright,
	siteLicense: ContentLicense | null
): { license: ContentLicense | null; customLicense: { name: string; url: string } | null } {
	switch (copyright.licenseMode) {
		case 'site':
			// A site without an explicit declaration keeps the default legal
			// position visible instead of implying a missing license.
			return { license: siteLicense ?? { kind: 'reserved' }, customLicense: null };
		case 'reserved':
			return { license: { kind: 'reserved' }, customLicense: null };
		case 'custom':
			return {
				license: null,
				customLicense: copyright.customLicenseName
					? { name: copyright.customLicenseName, url: copyright.customLicenseUrl }
					: null
			};
		case 'none':
			return { license: null, customLicense: null };
	}
}

/** Build everything the footer needs; pure so every branch is unit-testable. */
export function resolveLegalFooter(
	settings: LegalFooterSettings,
	input: ResolveLegalFooterInput
): ResolvedLegalFooter {
	const copyright = settings.copyright;
	const year = copyrightYear(copyright, input.year);
	const yearDateTime = /^\d{4}$/.test(year) ? year : null;
	const resolvedLicense = copyrightLicense(copyright, input.siteLicense);

	const links: ResolvedLegalLink[] = [];
	if (settings.enabled) {
		for (const key of LEGAL_LINK_KEYS) {
			const link = settings.links[key];
			if (!link.enabled || link.href === '') continue;
			links.push({ key, labelKey: key, href: link.href, external: isExternalHref(link.href) });
		}
		for (const link of [...settings.customLinks].sort((a, b) => a.order - b.order)) {
			if (!link.enabled || link.label === '' || link.href === '') continue;
			links.push({
				key: `custom-${link.id}`,
				label: link.label,
				href: link.href,
				external: link.external || isExternalHref(link.href)
			});
		}
	}

	const notices: ResolvedLegalNotice[] = [];
	if (settings.enabled) {
		for (const notice of [...settings.notices].sort((a, b) => a.order - b.order)) {
			if (!notice.enabled || notice.value === '') continue;
			notices.push({
				key: `notice-${notice.id}`,
				kind: notice.kind,
				label: notice.label || undefined,
				value: notice.value,
				href: notice.href,
				external: notice.external || isExternalHref(notice.href),
				showLabel: notice.showLabel
			});
		}
	}

	return {
		links,
		notices,
		copyright: {
			enabled: copyright.enabled,
			year,
			yearDateTime,
			holder: copyrightHolder(copyright, settings, input.siteName, input.ownerName),
			holderLang: settings.operator.lang || undefined,
			license: resolvedLicense.license,
			customLicense: resolvedLicense.customLicense,
			notice: copyright.notice,
			showPoweredBy: copyright.showPoweredBy,
			poweredByName: copyright.poweredByName,
			poweredByUrl: copyright.poweredByUrl
		}
	};
}

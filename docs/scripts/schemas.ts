import { z } from 'astro/zod';

export const LOCALES = ['zh-CN', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

/** Locale codes are BCP 47 (`zh-CN`); Starlight serves them from lowercase directories. */
export const LOCALE_DIRECTORIES: Record<Locale, string> = { 'zh-CN': 'zh-cn', en: 'en' };

export function localeFromDirectory(directory: string): Locale | undefined {
  return LOCALES.find((locale) => LOCALE_DIRECTORIES[locale] === directory);
}

export const LocaleSchema = z.enum(LOCALES);
export const PageTypeSchema = z.enum([
  'tutorial',
  'how-to',
  'concept',
  'reference',
  'troubleshooting',
]);
export const AudienceSchema = z.enum(['owner', 'operator', 'developer', 'contributor']);
export const PageStatusSchema = z.enum([
  'draft',
  'review',
  'published',
  'needs-review',
  'deprecated',
  'archived',
]);
export const PrioritySchema = z.enum(['P0', 'P1', 'P2']);
export const TranslationStatusSchema = z.enum([
  'source',
  'translated',
  'reviewing',
  'approved',
  'outdated',
]);

export const VerificationSchema = z.object({
  tests: z.array(z.string()).default([]),
  contracts: z.array(z.string()).default([]),
  reviewedBy: z.string().optional(),
});

/** YAML parses unquoted dates into `Date` objects, so normalize both forms to `YYYY-MM-DD`. */
const ReviewedAtSchema = z
  .union([z.iso.date(), z.date()])
  .transform((value) => (typeof value === 'string' ? value : value.toISOString().slice(0, 10)));

/** Fields shared by every page, excluding the title/description Starlight already owns. */
export const PageMetadataSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  type: PageTypeSchema,
  audience: z.array(AudienceSchema).min(1),
  status: PageStatusSchema,
  priority: PrioritySchema,
  owner: z.string().min(1),
  productVersions: z.array(z.string()).min(1),
  reviewedAt: ReviewedAtSchema,
  reviewTriggers: z.array(z.string()).default([]),
  translation: z.record(LocaleSchema, TranslationStatusSchema),
  related: z.array(z.string()).default([]),
  verification: VerificationSchema.optional(),
});

export const PageFrontmatterSchema = PageMetadataSchema.extend({
  title: z.string().min(1),
  description: z.string().min(1).max(180),
});

export type PageMetadata = z.infer<typeof PageMetadataSchema>;
export type PageFrontmatter = z.infer<typeof PageFrontmatterSchema>;
export type Verification = z.infer<typeof VerificationSchema>;

export const ContractSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  productVersion: z.string().min(1),
  sourceRevision: z.string().min(1),
  generatedAt: z.string().min(1),
  contracts: z.record(z.string(), z.record(z.string(), z.unknown())),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
});

export type ContractSnapshot = z.infer<typeof ContractSnapshotSchema>;

export type ParsedPage = {
  pageId: string;
  locale: Locale;
  /** Path of the page relative to the locale directory, for example `index.md`. */
  file: string;
  path: string;
  frontmatter: PageFrontmatter;
  body: string;
  raw: string;
};

export type IssueSeverity = 'blocker' | 'warning';
export type Issue = {
  severity: IssueSeverity;
  rule: string;
  message: string;
  page?: string;
  locale?: Locale;
};

export type DocsReport = {
  generatedAt: string;
  status: 'pass' | 'fail';
  gates: {
    expectedCoverage: boolean;
    publishedPages: boolean;
    p0Verification: boolean;
    noSourceLinks: boolean;
    noBrokenLinks: boolean;
    noSecrets: boolean;
    markedExamplesValid: boolean;
  };
  metrics: {
    pages: number;
    locales: number;
    p0Pages: number;
    markedExamples: number;
    sourceLinks: number;
    brokenLinks: number;
    blockers: number;
    warnings: number;
  };
  issues: Issue[];
};

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { LOCALES, type ContractSnapshot, type Issue, type ParsedPage } from './schemas.ts';

export const EXPECTED_PAGE_IDS = [
  'docs-home',
  'local-quickstart',
  'first-post',
  'markdown-cookbook',
  'production-deployment',
  'environment-and-secrets',
  'backup-restore',
  'upgrade',
  'content-model',
  'configuration-reference',
  'troubleshooting',
  'ai-readability',
] as const;

const ALLOWED_TEST_IDS = new Set(['runtime-versions']);
const HIGH_RISK_PAGE_IDS = new Set(['production-deployment', 'environment-and-secrets', 'backup-restore', 'upgrade']);
const SOURCE_LINK_PATTERNS: readonly RegExp[] = [
  /\bsrc\//i,
  /\.github\b/i,
  /github\.com/i,
  /source\s+code/i,
  /参见\s*代码/i,
  /仓库\s*文件/i,
];
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]+PRIVATE KEY-----/,
  /(?:password|token|secret|api[_-]?key)\s*[:=]\s*["'][^"']{8,}/i,
];

function normalizeParagraphs(body: string): readonly string[] {
  return body
    .replace(/```[\s\S]*?```/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length >= 80 && !line.startsWith('#') && !line.startsWith('|'));
}

export function collectTestIds(pages: readonly ParsedPage[]): Map<string, readonly string[]> {
  const result = new Map<string, readonly string[]>();
  for (const page of pages) {
    const matches = [...page.raw.matchAll(/<!--\s*docs:test=([a-z0-9-]+)\s*-->/g)].map((match) => match[1]!);
    result.set(`${page.locale}:${page.pageId}`, matches);
  }
  return result;
}

function checkLinks(page: ParsedPage, issues: Issue[]): void {
  const matches = [...page.body.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)];
  for (const match of matches) {
    const href = match[1] ?? '';
    if (href.startsWith('http') || href.startsWith('#') || href.startsWith('/')) continue;
    if (!href.endsWith('.md')) continue;
    const target = resolve(dirname(page.path), href);
    if (!existsSync(target)) {
      issues.push({
        severity: 'blocker',
        rule: 'broken-link',
        message: `Broken internal link: ${href}`,
        page: page.pageId,
        locale: page.locale,
      });
    }
  }
}

function checkSourceLinks(page: ParsedPage, issues: Issue[]): void {
  const haystack = `${page.frontmatter.description}\n${page.body}`;
  for (const pattern of SOURCE_LINK_PATTERNS) {
    if (pattern.test(haystack)) {
      issues.push({
        severity: 'blocker',
        rule: 'source-link',
        message: `Public documentation must not reference implementation paths or source code: ${pattern.source}`,
        page: page.pageId,
        locale: page.locale,
      });
    }
  }
}

function checkSecrets(page: ParsedPage, issues: Issue[]): void {
  const haystack = `${page.frontmatter.description}\n${page.body}`;
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(haystack)) {
      issues.push({
        severity: 'blocker',
        rule: 'secret',
        message: `Potential credential-shaped value found: ${pattern.source}`,
        page: page.pageId,
        locale: page.locale,
      });
    }
  }
}

function checkRequiredSections(page: ParsedPage, issues: Issue[]): void {
  if (!HIGH_RISK_PAGE_IDS.has(page.pageId)) return;
  const required = page.locale === 'zh-CN' ? ['## 验证结果', '## 回滚或恢复'] : ['## Verification', '## Rollback or recovery'];
  for (const section of required) {
    if (!page.body.includes(section)) {
      issues.push({
        severity: 'blocker',
        rule: 'high-risk-section',
        message: `High-risk page is missing required section: ${section}`,
        page: page.pageId,
        locale: page.locale,
      });
    }
  }
}

function checkContractReference(page: ParsedPage, issues: Issue[]): void {
  if (page.pageId !== 'configuration-reference') return;
  if (!page.body.includes('<!-- generated:configuration -->')) {
    issues.push({
      severity: 'blocker',
      rule: 'generated-reference',
      message: 'Configuration reference must use the generated contract marker.',
      page: page.pageId,
      locale: page.locale,
    });
  }
}

function checkBodyHeading(page: ParsedPage, issues: Issue[]): void {
  // Starlight renders the frontmatter title as the page H1.
  const prose = page.body.replace(/```[\s\S]*?```/g, '');
  if (/^#\s/m.test(prose)) {
    issues.push({
      severity: 'blocker',
      rule: 'body-h1',
      message: 'Page body must not contain an H1; Starlight renders the frontmatter title.',
      page: page.pageId,
      locale: page.locale,
    });
  }
}

function checkFrontmatter(page: ParsedPage, issues: Issue[]): void {
  if (page.frontmatter.status !== 'published') {
    issues.push({
      severity: 'blocker',
      rule: 'published-status',
      message: 'P0 launch pages must be published.',
      page: page.pageId,
      locale: page.locale,
    });
  }
  for (const locale of LOCALES) {
    if (page.frontmatter.translation[locale] !== 'approved') {
      issues.push({
        severity: 'blocker',
        rule: 'translation-approved',
        message: `P0 translation is not approved for ${locale}.`,
        page: page.pageId,
        locale,
      });
    }
  }
  if (page.frontmatter.priority === 'P0' && !page.frontmatter.verification) {
    issues.push({
      severity: 'blocker',
      rule: 'p0-verification',
      message: 'P0 page has no verification metadata.',
      page: page.pageId,
      locale: page.locale,
    });
  }
  const due = new Date(page.frontmatter.reviewedAt);
  due.setDate(due.getDate() + (page.frontmatter.priority === 'P0' ? 90 : page.frontmatter.priority === 'P1' ? 180 : 365));
  if (due.getTime() < Date.now()) {
    issues.push({
      severity: 'warning',
      rule: 'review-due',
      message: `Review was due on ${page.frontmatter.reviewedAt}.`,
      page: page.pageId,
      locale: page.locale,
    });
  }
}

export function checkDocs(pages: readonly ParsedPage[], snapshot: ContractSnapshot): readonly Issue[] {
  const issues: Issue[] = [];
  for (const locale of LOCALES) {
    const localePages = pages.filter((page) => page.locale === locale);
    const ids = new Set(localePages.map((page) => page.pageId));
    for (const expected of EXPECTED_PAGE_IDS) {
      if (!ids.has(expected)) {
        issues.push({ severity: 'blocker', rule: 'coverage', message: `Missing P0 page: ${expected}`, locale });
      }
    }
    if (localePages.length !== EXPECTED_PAGE_IDS.length) {
      issues.push({ severity: 'blocker', rule: 'page-count', message: `Expected ${EXPECTED_PAGE_IDS.length} pages, found ${localePages.length}.`, locale });
    }
  }

  for (const page of pages) {
    checkBodyHeading(page, issues);
    checkLinks(page, issues);
    checkSourceLinks(page, issues);
    checkSecrets(page, issues);
    checkRequiredSections(page, issues);
    checkContractReference(page, issues);
    checkFrontmatter(page, issues);
  }

  const tests = collectTestIds(pages);
  for (const [key, ids] of tests) {
    for (const id of ids) {
      if (!ALLOWED_TEST_IDS.has(id)) {
        const [locale, pageId] = key.split(':') as [ParsedPage['locale'], string];
        issues.push({ severity: 'blocker', rule: 'unknown-test', message: `Unknown marked example: ${id}`, page: pageId, locale });
      }
    }
  }

  const configuration = snapshot.contracts['configuration'];
  if (!configuration || Object.keys(configuration).length === 0) {
    issues.push({ severity: 'blocker', rule: 'contract-coverage', message: 'Configuration contracts are empty.' });
  }

  for (const locale of LOCALES) {
    const pagesForLocale = pages.filter((page) => page.locale === locale);
    const counts = new Map<string, number>();
    for (const page of pagesForLocale) {
      for (const paragraph of normalizeParagraphs(page.body)) {
        counts.set(paragraph, (counts.get(paragraph) ?? 0) + 1);
      }
    }
    for (const [paragraph, count] of counts) {
      if (count > 1) {
        issues.push({ severity: 'blocker', rule: 'duplicate-paragraph', message: `Repeated paragraph detected in ${count} pages: ${paragraph.slice(0, 80)}...`, locale });
      }
    }
  }

  for (const page of pages) {
    if (page.body.length > 24_000) {
      issues.push({ severity: 'warning', rule: 'page-length', message: 'Page is long; consider splitting by user task.', page: page.pageId, locale: page.locale });
    }
  }

  return issues;
}

export function hasBlockingIssues(issues: readonly Issue[]): boolean {
  return issues.some((issue) => issue.severity === 'blocker');
}

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { docsSiteRoot } from './collect.ts';
import { collectTestIds, hasBlockingIssues } from './gates.ts';
import type { DocsReport, Issue, ParsedPage } from './schemas.ts';

export function buildReport(pages: readonly ParsedPage[], issues: readonly Issue[]): DocsReport {
  const blockers = issues.filter((issue) => issue.severity === 'blocker');
  const warnings = issues.filter((issue) => issue.severity === 'warning');
  const tests = collectTestIds(pages);
  const markedExamples = [...tests.values()].flat().length;
  const sourceLinks = issues.filter((issue) => issue.rule === 'source-link').length;
  const brokenLinks = issues.filter((issue) => issue.rule === 'broken-link').length;
  const p0Pages = pages.filter((page) => page.frontmatter.priority === 'P0').length;
  const expectedCoverage = issues.every((issue) => issue.rule !== 'coverage' && issue.rule !== 'page-count');
  const publishedPages = issues.every((issue) => issue.rule !== 'published-status' && issue.rule !== 'translation-approved');
  const p0Verification = issues.every((issue) => issue.rule !== 'p0-verification' && issue.rule !== 'high-risk-section');
  const noSourceLinks = sourceLinks === 0;
  const noBrokenLinks = brokenLinks === 0;
  const noSecrets = issues.every((issue) => issue.rule !== 'secret');
  const markedExamplesValid = issues.every((issue) => issue.rule !== 'unknown-test');
  const status = hasBlockingIssues(issues) ? 'fail' : 'pass';
  return {
    generatedAt: new Date().toISOString(),
    status,
    gates: {
      expectedCoverage,
      publishedPages,
      p0Verification,
      noSourceLinks,
      noBrokenLinks,
      noSecrets,
      markedExamplesValid,
    },
    metrics: {
      pages: pages.length,
      locales: new Set(pages.map((page) => page.locale)).size,
      p0Pages,
      markedExamples,
      sourceLinks,
      brokenLinks,
      blockers: blockers.length,
      warnings: warnings.length,
    },
    issues: [...issues],
  };
}

export function writeReport(report: DocsReport): { markdownPath: string; jsonPath: string } {
  const outputDir = resolve(docsSiteRoot(), 'docs-quality');
  mkdirSync(outputDir, { recursive: true });
  const markdownPath = join(outputDir, 'report.md');
  const jsonPath = join(outputDir, 'report.json');
  const markdown = [
    '# Web Lair 文档质量报告',
    '',
    `- 生成时间：${report.generatedAt}`,
    `- 状态：**${report.status.toUpperCase()}**`,
    '',
    '## 硬门禁',
    '',
    ...Object.entries(report.gates).map(([name, passed]) => `- ${name}: ${passed ? 'PASS' : 'FAIL'}`),
    '',
    '## 指标',
    '',
    ...Object.entries(report.metrics).map(([name, value]) => `- ${name}: ${value}`),
    '',
    '## 问题',
    '',
    report.issues.length === 0
      ? '无。'
      : report.issues.map((issue) => `- [${issue.severity}] ${issue.rule}: ${issue.message}${issue.page ? ` (${issue.locale}/${issue.page})` : ''}`).join('\n'),
    '',
  ].join('\n');
  writeFileSync(markdownPath, markdown, 'utf8');
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return { markdownPath, jsonPath };
}

import { execSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HOME_PAGE_ID, collectPages, docsSiteRoot } from './collect.ts';
import { generateSnapshot, readSnapshot } from './contracts.ts';
import { EXPECTED_PAGE_IDS, checkDocs, collectTestIds } from './gates.ts';
import { buildReport, writeReport } from './report.ts';
import { LOCALE_DIRECTORIES } from './schemas.ts';
import type { ParsedPage } from './schemas.ts';

function fail(message: string): never {
  console.error(`[docs] ${message}`);
  process.exit(1);
}

function runMarkedTests(pages: readonly ParsedPage[]): void {
  const tests = collectTestIds(pages);
  const requiredLocales = ['zh-CN', 'en'] as const;
  for (const locale of requiredLocales) {
    const key = `${locale}:local-quickstart`;
    const ids = tests.get(key) ?? [];
    if (!ids.includes('runtime-versions')) {
      fail(`Missing runtime-versions marked example in ${key}`);
    }
  }
  const nodeVersion = execSync('node --version', { encoding: 'utf8' }).trim();
  const pnpmVersion = execSync('pnpm --version', { encoding: 'utf8' }).trim();
  if (!/^v24\./.test(nodeVersion)) fail(`Node 24 required, found ${nodeVersion}`);
  if (pnpmVersion !== '12.16.1') fail(`pnpm 12.16.1 required, found ${pnpmVersion}`);
  console.log(`[docs] marked examples passed (${nodeVersion}, pnpm ${pnpmVersion})`);
}

function runReport(pages: readonly ParsedPage[]): void {
  const issues = checkDocs(pages, readSnapshot());
  const report = buildReport(pages, issues);
  const paths = writeReport(report);
  console.log(`[docs] report ${report.status}: ${paths.markdownPath}`);
  if (report.status === 'fail') process.exitCode = 1;
}

function runBuild(): void {
  execSync('pnpm build', { cwd: docsSiteRoot(), stdio: 'inherit' });
}

function verifyArtifact(): void {
  const dist = resolve(docsSiteRoot(), 'dist');
  if (!existsSync(dist)) fail('Documentation artifact does not exist');
  for (const locale of ['zh-CN', 'en'] as const) {
    const localeDir = join(dist, LOCALE_DIRECTORIES[locale]);
    if (!existsSync(join(localeDir, 'index.html'))) fail(`Missing locale index: ${locale}`);
    if (!existsSync(join(localeDir, 'llms.txt'))) fail(`Missing AI index: ${locale}`);
    if (statSync(join(localeDir, 'llms.txt')).size === 0) fail(`Empty AI index: ${locale}`);
    for (const pageId of EXPECTED_PAGE_IDS) {
      const html = pageId === HOME_PAGE_ID ? join(localeDir, 'index.html') : join(localeDir, pageId, 'index.html');
      const markdown = join(localeDir, `${pageId}.md`);
      if (!existsSync(html) || !existsSync(markdown)) fail(`Missing artifact: ${locale}/${pageId}`);
      if (statSync(html).size === 0 || statSync(markdown).size === 0) fail(`Empty artifact: ${locale}/${pageId}`);
    }
  }
  if (!existsSync(join(dist, 'index.html'))) fail('Missing root redirect page');
  if (!existsSync(join(dist, 'index.json'))) fail('Missing page index');
  if (!existsSync(join(dist, 'sitemap-index.xml')) && !existsSync(join(dist, 'sitemap.xml'))) {
    fail('Missing sitemap');
  }
  console.log('[docs] deployment artifact verified');
}

const command = process.argv[2] ?? 'help';
switch (command) {
  case 'snapshot': {
    const snapshot = generateSnapshot();
    console.log(`[docs] snapshot generated (${snapshot.digest})`);
    break;
  }
  case 'check': {
    const pages = collectPages();
    const issues = checkDocs(pages, readSnapshot());
    for (const issue of issues) console.error(`[${issue.severity}] ${issue.rule}: ${issue.message}`);
    if (issues.some((issue) => issue.severity === 'blocker')) process.exitCode = 1;
    break;
  }
  case 'test': {
    runMarkedTests(collectPages());
    break;
  }
  case 'build': {
    runBuild();
    break;
  }
  case 'report': {
    runReport(collectPages());
    break;
  }
  case 'release': {
    const pages = collectPages();
    const issues = checkDocs(pages, readSnapshot());
    if (issues.some((issue) => issue.severity === 'blocker')) {
      for (const issue of issues.filter((item) => item.severity === 'blocker')) {
        console.error(`[blocker] ${issue.rule}: ${issue.message}`);
      }
      process.exit(1);
    }
    runMarkedTests(pages);
    runBuild();
    runReport(pages);
    verifyArtifact();
    break;
  }
  case 'verify-artifact': {
    verifyArtifact();
    break;
  }
  case 'help':
  default: {
    console.log('Usage: cli.ts <snapshot|check|test|build|report|release|verify-artifact>');
    break;
  }
}

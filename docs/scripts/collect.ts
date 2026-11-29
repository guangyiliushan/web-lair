import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { PageFrontmatterSchema, localeFromDirectory, type ParsedPage } from './schemas.ts';
import { parseFrontmatter } from './frontmatter.ts';

const docsSiteDir = resolve(import.meta.dirname, '..');
const contentDir = resolve(docsSiteDir, 'src', 'content', 'docs');

/** The landing page keeps its `docs-home` page id but is routed through `index.md`. */
export const HOME_PAGE_ID = 'docs-home';

function walk(directory: string): readonly string[] {
  const entries = readdirSync(directory, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.isFile() && entry.name.endsWith('.md') ? [path] : [];
  });
}

export function collectPages(): readonly ParsedPage[] {
  const files = [...walk(contentDir)].sort();
  const pages: ParsedPage[] = [];
  for (const path of files) {
    const relativePath = relative(contentDir, path).replace(/\\/g, '/');
    const [localeDirectory, ...rest] = relativePath.split('/');
    const locale = localeFromDirectory(localeDirectory ?? '');
    if (!locale) {
      throw new Error(`Unsupported locale directory: ${relativePath}`);
    }
    const file = rest.join('/');
    const raw = readFileSync(path, 'utf8');
    const parsed = parseFrontmatter(raw);
    const result = PageFrontmatterSchema.safeParse(parsed.frontmatter);
    if (!result.success) throw new Error(`Invalid frontmatter in ${relativePath}: ${result.error.message}`);
    const pageId = result.data.id;
    const expectedFile = pageId === HOME_PAGE_ID ? 'index.md' : `${pageId}.md`;
    if (file !== expectedFile) throw new Error(`File name must be ${expectedFile}, got ${relativePath}`);
    pages.push({
      pageId,
      locale,
      file,
      path,
      frontmatter: result.data,
      body: parsed.body,
      raw,
    });
  }
  return pages;
}

export function pageRoute(page: ParsedPage): string {
  return page.pageId === HOME_PAGE_ID ? '' : page.pageId;
}

export function docsSiteRoot(): string {
  return docsSiteDir;
}

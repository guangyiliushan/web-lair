import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';
import { collectPages, pageRoute } from '../scripts/collect.ts';
import { readSnapshot } from '../scripts/contracts.ts';
import { EXPECTED_PAGE_IDS } from '../scripts/gates.ts';
import { pageMarkdownMirror } from '../scripts/markdown.ts';
import { LOCALE_DIRECTORIES, LOCALES } from '../scripts/schemas.ts';

type PageIndexEntry = {
  id: string;
  locale: string;
  title: string;
  description: string;
  type: string;
  audience: readonly string[];
  status: string;
  owner: string;
  url: string;
  markdown: string;
  contractDigest: string;
};

function pageOrder(pageId: string): number {
  return EXPECTED_PAGE_IDS.indexOf(pageId as (typeof EXPECTED_PAGE_IDS)[number]);
}

/** Writes the per-locale `llms.txt`, Markdown mirrors and `index.json` into the build output. */
export function docsArtifacts(options: { site: string }): AstroIntegration {
  const site = options.site.replace(/\/$/, '');
  return {
    name: 'web-lair-docs-artifacts',
    hooks: {
      'astro:build:done': ({ dir, logger }) => {
        const out = fileURLToPath(dir);
        const pages = collectPages();
        const snapshot = readSnapshot();
        const index: PageIndexEntry[] = [];
        for (const locale of LOCALES) {
          const directory = LOCALE_DIRECTORIES[locale];
          const localePages = pages
            .filter((page) => page.locale === locale)
            .sort((a, b) => pageOrder(a.pageId) - pageOrder(b.pageId));
          const llms: string[] = ['# Web Lair Docs', '', '> Markdown-first documentation for Web Lair.', ''];
          for (const page of localePages) {
            const route = pageRoute(page);
            const url = route ? `${site}/${directory}/${route}/` : `${site}/${directory}/`;
            const markdown = `${site}/${directory}/${page.pageId}.md`;
            writeFileSync(join(out, directory, `${page.pageId}.md`), pageMarkdownMirror(page, snapshot), 'utf8');
            llms.push(`## ${page.frontmatter.title}`, '', `- [${page.frontmatter.title}](${markdown}): ${page.frontmatter.description}`, '');
            index.push({
              id: page.pageId,
              locale,
              title: page.frontmatter.title,
              description: page.frontmatter.description,
              type: page.frontmatter.type,
              audience: page.frontmatter.audience,
              status: page.frontmatter.status,
              owner: page.frontmatter.owner,
              url,
              markdown,
              contractDigest: snapshot.digest,
            });
          }
          writeFileSync(join(out, directory, 'llms.txt'), llms.join('\n'), 'utf8');
        }
        writeFileSync(
          join(out, 'index.json'),
          `${JSON.stringify({ schemaVersion: 1, contractDigest: snapshot.digest, pages: index }, null, 2)}\n`,
          'utf8',
        );
        logger.info(`generated llms.txt, Markdown mirrors and index.json for ${pages.length} pages`);
      },
    },
  };
}

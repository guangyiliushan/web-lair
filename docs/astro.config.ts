import sitemap from '@astrojs/sitemap';
import starlight from '@astrojs/starlight';
import { unified } from '@astrojs/markdown-remark';
import { defineConfig } from 'astro/config';
import { docsArtifacts } from './integrations/docs-artifacts.ts';
import { remarkContractTable } from './integrations/remark-contracts.ts';

const site = (process.env.DOCS_PUBLIC_ORIGIN ?? 'https://docs.web-lair.local').replace(/\/$/, '');

export default defineConfig({
  site,
  markdown: {
    // Astro 7 defaults to the Sätteri processor; the contract table needs remark.
    processor: unified({ remarkPlugins: [remarkContractTable] }),
  },
  integrations: [
    starlight({
      title: { en: 'Web Lair Docs', 'zh-CN': 'Web Lair 文档' },
      defaultLocale: 'en',
      locales: {
        en: { label: 'English', lang: 'en' },
        'zh-cn': { label: '简体中文', lang: 'zh-CN' },
      },
      sidebar: [
        {
          label: 'Start here',
          translations: { 'zh-CN': '开始使用' },
          items: ['local-quickstart', 'first-post', 'markdown-cookbook'],
        },
        {
          label: 'Deploy and operate',
          translations: { 'zh-CN': '部署与运维' },
          items: ['production-deployment', 'environment-and-secrets', 'backup-restore', 'upgrade'],
        },
        {
          label: 'Reference',
          translations: { 'zh-CN': '参考' },
          items: ['content-model', 'configuration-reference', 'troubleshooting', 'ai-readability'],
        },
      ],
    }),
    sitemap(),
    docsArtifacts({ site }),
  ],
});

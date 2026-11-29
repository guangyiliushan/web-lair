import { contractRows, contractTableMarkdown } from './contracts-table.ts';
import type { ContractSnapshot, ParsedPage } from './schemas.ts';

export const GENERATED_CONFIGURATION_MARKER = '<!-- generated:configuration -->';

/** Markdown mirror of a page body with generated contract tables inlined. */
export function pageMarkdownMirror(page: ParsedPage, snapshot: ContractSnapshot): string {
  if (!page.body.includes(GENERATED_CONFIGURATION_MARKER)) return page.body.replace(/^\n+/, '');
  const table = contractTableMarkdown(contractRows(snapshot), page.locale);
  const missing = page.locale === 'zh-CN' ? '_待生成。_' : '_Not generated yet._';
  return page.body.replace(GENERATED_CONFIGURATION_MARKER, table || missing).replace(/^\n+/, '');
}

import type { ContractSnapshot, Locale } from './schemas.ts';

export type ContractRow = { key: string; group: string; value: string };

export function contractRows(snapshot: ContractSnapshot): readonly ContractRow[] {
  const rows: ContractRow[] = [];
  for (const [group, entries] of Object.entries(snapshot.contracts)) {
    for (const [key, value] of Object.entries(entries)) {
      rows.push({ key, group, value: JSON.stringify(value) });
    }
  }
  return rows;
}

export function contractHeaders(locale: Locale): readonly [string, string, string] {
  return locale === 'zh-CN'
    ? ['名称', '契约组', '当前契约']
    : ['Name', 'Contract group', 'Current contract'];
}

export function escapeTableCell(value: string): string {
  return value.replace(/\|/g, '\\|');
}

export function contractTableMarkdown(rows: readonly ContractRow[], locale: Locale): string {
  const [name, group, value] = contractHeaders(locale);
  return [
    `| ${name} | ${group} | ${value} |`,
    '| --- | --- | --- |',
    ...rows.map((row) => `| \`${escapeTableCell(row.key)}\` | ${escapeTableCell(row.group)} | \`${escapeTableCell(row.value)}\` |`),
  ].join('\n');
}

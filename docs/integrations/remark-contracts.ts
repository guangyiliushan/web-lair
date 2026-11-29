import type { Root, Table, TableCell, TableRow } from 'mdast';
import { readSnapshot } from '../scripts/contracts.ts';
import { contractHeaders, contractRows } from '../scripts/contracts-table.ts';
import { GENERATED_CONFIGURATION_MARKER } from '../scripts/markdown.ts';
import type { Locale } from '../scripts/schemas.ts';

function localeFromPath(path: string | undefined): Locale {
  return (path ?? '').replace(/\\/g, '/').includes('/zh-cn/') ? 'zh-CN' : 'en';
}

function textCell(value: string): TableCell {
  return { type: 'tableCell', children: [{ type: 'text', value }] };
}

function codeCell(value: string): TableCell {
  return { type: 'tableCell', children: [{ type: 'inlineCode', value }] };
}

/** Replaces the configuration marker with a table generated from the contract snapshot. */
export function remarkContractTable() {
  const rows = contractRows(readSnapshot());
  return (tree: Root, file: { path?: string | undefined }): void => {
    const index = tree.children.findIndex(
      (node) => node.type === 'html' && node.value.trim() === GENERATED_CONFIGURATION_MARKER,
    );
    if (index === -1) return;
    const [name, group, value] = contractHeaders(localeFromPath(file.path));
    const header: TableRow = { type: 'tableRow', children: [textCell(name), textCell(group), textCell(value)] };
    const body: TableRow[] = rows.map((row) => ({
      type: 'tableRow',
      children: [codeCell(row.key), textCell(row.group), codeCell(row.value)],
    }));
    const table: Table = { type: 'table', align: ['left', 'left', 'left'], children: [header, ...body] };
    tree.children.splice(index, 1, table);
  };
}

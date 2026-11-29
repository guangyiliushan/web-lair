type YamlValue = string | number | boolean | null | readonly YamlValue[] | { readonly [key: string]: YamlValue };

function isBlankOrComment(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length === 0 || trimmed.startsWith('#');
}

function unquote(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function parseScalar(raw: string): YamlValue {
  const value = raw.trim();
  if (value.length === 0) return '';
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null' || value === '~') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  return unquote(value);
}

function parseInlineList(raw: string): readonly YamlValue[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (inner.length === 0) return [];
  return inner.split(',').map((item) => parseScalar(item));
}

function parseList(lines: readonly string[]): readonly YamlValue[] {
  return lines
    .filter((line) => !isBlankOrComment(line))
    .map((line) => parseScalar(line.trim().replace(/^- /, '')));
}

function parseMapping(lines: readonly string[]): Record<string, YamlValue> {
  const result: Record<string, YamlValue> = {};
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (isBlankOrComment(line)) {
      index += 1;
      continue;
    }
    const indent = line.length - line.trimStart().length;
    const match = /^([^:#]+):\s*(.*)$/.exec(line.trim());
    if (!match) {
      index += 1;
      continue;
    }
    const key = unquote(match[1]!.trim());
    const inline = match[2]!.trim();
    if (inline.length > 0) {
      result[key] = inline.startsWith('[') && inline.endsWith(']') ? parseInlineList(inline) : parseScalar(inline);
      index += 1;
      continue;
    }
    const childLines: string[] = [];
    let cursor = index + 1;
    while (cursor < lines.length) {
      const child = lines[cursor] ?? '';
      if (isBlankOrComment(child)) {
        cursor += 1;
        continue;
      }
      const childIndent = child.length - child.trimStart().length;
      if (childIndent <= indent) break;
      childLines.push(child);
      cursor += 1;
    }
    const meaningful = childLines.filter((line) => !isBlankOrComment(line));
    if (meaningful.length === 0) {
      result[key] = '';
    } else if (meaningful.every((line) => line.trim().startsWith('- '))) {
      result[key] = parseList(childLines);
    } else {
      result[key] = parseMapping(childLines);
    }
    index = cursor;
  }
  return result;
}

export function parseFrontmatter(raw: string): { frontmatter: Record<string, unknown>; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) throw new Error('Markdown frontmatter must start and end with ---');
  return {
    frontmatter: parseMapping((match[1] ?? '').split('\n')) as Record<string, unknown>,
    body: match[2] ?? '',
  };
}

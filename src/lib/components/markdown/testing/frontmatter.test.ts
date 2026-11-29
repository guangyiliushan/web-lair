import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import { parseFrontMatter, stripFrontMatter } from '../frontmatter';

describe('parseFrontMatter: recognition', () => {
	it('strips a valid block and returns typed data', () => {
		const source = [
			'---',
			'syntax: l2',
			'spec: 1',
			'title: Hello',
			'draft: true',
			'count: 3',
			'rating: 4.5',
			'tags: [a, "b, c", 3, true, null]',
			'aliases:',
			'  - one',
			'  - "two"',
			'# comment',
			'---',
			'',
			'# Body'
		].join('\n');

		const result = parseFrontMatter(source);
		expect(result.present).toBe(true);
		expect(result.body).toBe('\n# Body');
		expect(result.data).toEqual({
			syntax: 'l2',
			spec: 1,
			title: 'Hello',
			draft: true,
			count: 3,
			rating: 4.5,
			tags: ['a', 'b, c', 3, true, null],
			aliases: ['one', 'two']
		});
		expect(result.errors).toEqual([]);
		expect(result.notices).toEqual([]);
	});

	it('returns the source untouched when there is no block', () => {
		const source = '# Title\n\nText with --- inside';
		const result = parseFrontMatter(source);
		expect(result.present).toBe(false);
		expect(result.body).toBe(source);
		expect(result.data).toEqual({});
	});

	it('does not strip an unclosed opening line', () => {
		const source = '---\nsyntax: l2\n\nHello';
		const result = parseFrontMatter(source);
		expect(result.present).toBe(false);
		expect(result.body).toBe(source);
		expect(result.data).toEqual({});
	});

	it('accepts CRLF line endings and preserves the body terminators', () => {
		const source = '---\r\nsyntax: l1\r\nspec: 1\r\n---\r\nHello\r\nWorld';
		const result = parseFrontMatter(source);
		expect(result.present).toBe(true);
		expect(result.body).toBe('Hello\r\nWorld');
		expect(result.data).toEqual({ syntax: 'l1', spec: 1 });
	});

	it('tolerates a leading BOM', () => {
		const result = parseFrontMatter('\uFEFF---\nsyntax: l2\n---\nBody');
		expect(result.present).toBe(true);
		expect(result.body).toBe('Body');
		expect(result.data.syntax).toBe('l2');
	});

	it('accepts trailing whitespace on the fences and the `...` closer', () => {
		const source = '--- \t\nsyntax: l0\n...  \nBody';
		const result = parseFrontMatter(source);
		expect(result.present).toBe(true);
		expect(result.body).toBe('Body');
		expect(result.data.syntax).toBe('l0');
	});

	it('does not treat a longer rule as an opening fence', () => {
		const result = parseFrontMatter('----\nsyntax: l2\n----\nBody');
		expect(result.present).toBe(false);
		expect(result.body).toBe('----\nsyntax: l2\n----\nBody');
	});

	it('handles an empty block', () => {
		const result = parseFrontMatter('---\n---\nBody');
		expect(result.present).toBe(true);
		expect(result.body).toBe('Body');
		expect(result.data).toEqual({});
		expect(result.errors).toEqual([]);
	});

	it('leaves a later `---` separator in the body', () => {
		const source = '---\nsyntax: l1\n---\n\n---\n\nMore';
		const result = parseFrontMatter(source);
		expect(result.present).toBe(true);
		expect(result.body).toBe('\n---\n\nMore');
	});

	it('does not treat a body-first thematic break as front matter', () => {
		const source = 'Intro\n\n---\n\nOutro';
		expect(parseFrontMatter(source).present).toBe(false);
		expect(stripFrontMatter(source)).toBe(source);
	});
});

describe('parseFrontMatter: values', () => {
	it('parses quoted strings, escapes, comments and nulls', () => {
		const source = [
			'---',
			'double: "a \\"b\\" \\\\ c\\nnext"',
			"single: 'it''s'",
			'empty:',
			'# ignored',
			'---',
			'X'
		].join('\n');
		const result = parseFrontMatter(source);
		expect(result.errors).toEqual([]);
		expect(result.data.double).toBe('a "b" \\ c\nnext');
		expect(result.data.single).toBe("it's");
		expect(result.data.empty).toBe(null);
	});

	it('parses a flow list with quoted commas', () => {
		const result = parseFrontMatter('---\nlist: [a, "b, c", 3, false, ~]\n---\nX');
		expect(result.data.list).toEqual(['a', 'b, c', 3, false, null]);
	});

	it('parses an indented block list', () => {
		const result = parseFrontMatter('---\nitems:\n  - one\n  - "two"\n---\nX');
		expect(result.data.items).toEqual(['one', 'two']);
	});
});

describe('parseFrontMatter: validation', () => {
	it('reports an invalid syntax with line and key, falling back to l1', () => {
		const result = parseFrontMatter('---\nspec: 1\nsyntax: L2\n---\nBody');
		expect(result.present).toBe(true);
		expect(result.data.syntax).toBe('l1');
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]).toMatchObject({ line: 3, key: 'syntax' });
		expect(result.errors[0].message).toContain('syntax');
		expect(result.errors[0].message).toContain('line 3');
		expect(result.notices).toContainEqual(expect.objectContaining({ code: 'syntax-invalid' }));
	});

	it('defaults an absent syntax to l1 without inventing a data key', () => {
		const result = parseFrontMatter('---\ntitle: x\n---\nX');
		expect(result.data).toEqual({ title: 'x' });
		expect(result.notices).toEqual([]);
	});

	it('flags a declared level above maxSyntax', () => {
		const result = parseFrontMatter('---\nsyntax: l2\n---\nX', { maxSyntax: 'l1' });
		expect(result.data.syntax).toBe('l2');
		expect(result.notices).toContainEqual(expect.objectContaining({ code: 'syntax-unsupported' }));
	});

	it('applies the l1 default when maxSyntax is l0', () => {
		const result = parseFrontMatter('---\ntitle: x\n---\nX', { maxSyntax: 'l0' });
		expect(result.notices).toContainEqual(expect.objectContaining({ code: 'syntax-unsupported' }));
	});

	it('reports duplicate keys and keeps the later value', () => {
		const result = parseFrontMatter('---\ntitle: a\ntitle: b\n---\nX');
		expect(result.data.title).toBe('b');
		expect(result.notices).toContainEqual(expect.objectContaining({ code: 'duplicate-key' }));
	});

	it('rejects a non-positive-integer spec but passes the value through', () => {
		const result = parseFrontMatter('---\nspec: nope\n---\nX');
		expect(result.data.spec).toBe('nope');
		expect(result.errors).toContainEqual(expect.objectContaining({ line: 2, key: 'spec' }));

		const zero = parseFrontMatter('---\nspec: 0\n---\nX');
		expect(zero.data.spec).toBe(0);
		expect(zero.errors).toContainEqual(expect.objectContaining({ key: 'spec' }));

		const valid = parseFrontMatter('---\nspec: 2\n---\nX');
		expect(valid.data.spec).toBe(2);
		expect(valid.errors).toEqual([]);
	});
});

describe('parseFrontMatter: malformed lines', () => {
	it('strips the block, keeps parseable keys and reports each bad line', () => {
		const result = parseFrontMatter('---\nsyntax: l1\nnot a pair\n? broken\n---\nBody');
		expect(result.present).toBe(true);
		expect(result.body).toBe('Body');
		expect(result.data).toEqual({ syntax: 'l1' });
		expect(result.errors.map((error) => error.line)).toEqual([3, 4]);
		expect(result.notices.filter((notice) => notice.code === 'malformed-line')).toHaveLength(2);
	});

	it('reports an unsupported mapping value with its key', () => {
		const result = parseFrontMatter('---\nmap: {a: 1}\n---\nX');
		expect(result.body).toBe('X');
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]).toMatchObject({ line: 2, key: 'map' });
	});

	it('reports a list item without a preceding key', () => {
		const result = parseFrontMatter('---\n  - orphan\n---\nX');
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0].line).toBe(2);
		expect(result.notices).toContainEqual(expect.objectContaining({ code: 'malformed-line' }));
	});
});

describe('stripFrontMatter', () => {
	it('equals parseFrontMatter().body', () => {
		const source = '---\nsyntax: l1\n---\nBody';
		expect(stripFrontMatter(source)).toBe(parseFrontMatter(source).body);
		expect(stripFrontMatter('No front matter')).toBe('No front matter');
	});
});

describe('parseFrontMatter: localized notices', () => {
	// Notices are the user-facing strings; they must come from the message
	// catalog (messages/markdown/*.json), not from hard-coded English.
	afterEach(() => {
		overwriteGetLocale(() => 'en');
	});

	it('renders all four notice codes through the catalog', () => {
		overwriteGetLocale(() => 'zh-cn');

		const invalid = parseFrontMatter('---\nsyntax: L2\n---\nX');
		expect(invalid.notices.find((notice) => notice.code === 'syntax-invalid')?.message).toContain(
			'区分大小写'
		);

		const unsupported = parseFrontMatter('---\nsyntax: l2\n---\nX', { maxSyntax: 'l1' });
		expect(
			unsupported.notices.find((notice) => notice.code === 'syntax-unsupported')?.message
		).toContain('超出渲染器上限');

		const duplicate = parseFrontMatter('---\ntitle: a\ntitle: b\n---\nX');
		const duplicateNotice = duplicate.notices.find((notice) => notice.code === 'duplicate-key');
		expect(duplicateNotice?.message).toContain('重复声明');
		expect(duplicateNotice?.message).toContain('title');

		const malformed = parseFrontMatter('---\nmap: {a: 1}\n---\nX');
		expect(malformed.notices.find((notice) => notice.code === 'malformed-line')?.message).toContain(
			'无法解析'
		);
	});
});

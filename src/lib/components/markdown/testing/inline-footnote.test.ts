import { describe, expect, it } from 'vitest';
import type { FootnoteDefinition, Root } from 'mdast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkRehype from 'remark-rehype';
import rehypeStringify from 'rehype-stringify';
import { remarkInlineFootnote } from '../footnote/inline-footnote';

/**
 * Local pipeline for the inline-footnote plugin only. Wiring into the real
 * server/client pipelines belongs to the main lane, so these tests must not
 * depend on markdown.ts.
 */
function render(source: string): string {
	return unified()
		.use(remarkParse)
		.use(remarkGfm)
		.use(remarkMath)
		.use(remarkInlineFootnote)
		.use(remarkRehype)
		.use(rehypeStringify)
		.processSync(source)
		.toString();
}

function makeProcessor() {
	return unified().use(remarkParse).use(remarkGfm).use(remarkInlineFootnote);
}

/** Footnote reference numbers in document order (mdast-util-to-hast output). */
function refNumbers(html: string): string[] {
	return [...html.matchAll(/data-footnote-ref[^>]*>(\d+)<\/a>/g)].map((match) => match[1]);
}

function footnoteSection(html: string): string {
	const start = html.indexOf('<section');
	return start === -1 ? '' : html.slice(start);
}

describe('remarkInlineFootnote: basic parsing', () => {
	it('renders two inline footnotes numbered 1 and 2, and orders the footer', () => {
		const html = render('A^[one] B^[two]');
		expect(refNumbers(html)).toEqual(['1', '2']);

		const section = footnoteSection(html);
		expect(section).not.toBe('');
		const first = section.indexOf('one');
		const second = section.indexOf('two');
		expect(first).toBeGreaterThanOrEqual(0);
		expect(second).toBeGreaterThan(first);

		expect(html).toContain('id="user-content-fn-inline-1"');
		expect(html).toContain('id="user-content-fn-inline-2"');
		expect(html).not.toContain('^[');
	});

	it('interleaves with GFM footnotes by first reference order', () => {
		const html = render(
			'First[^x] then^[BETA-NOTE] last[^y].\n\n[^x]: ALPHA-NOTE\n[^y]: GAMMA-NOTE'
		);
		expect(refNumbers(html)).toEqual(['1', '2', '3']);

		const section = footnoteSection(html);
		const alpha = section.indexOf('ALPHA-NOTE');
		const beta = section.indexOf('BETA-NOTE');
		const gamma = section.indexOf('GAMMA-NOTE');
		expect(alpha).toBeGreaterThanOrEqual(0);
		expect(beta).toBeGreaterThan(alpha);
		expect(gamma).toBeGreaterThan(beta);
	});

	it('numbers an inline footnote before an earlier-written GFM definition when referenced first', () => {
		const html = render('^[BETA-NOTE] then[^x]\n\n[^x]: ALPHA-NOTE');
		expect(refNumbers(html)).toEqual(['1', '2']);
		const section = footnoteSection(html);
		expect(section.indexOf('BETA-NOTE')).toBeLessThan(section.indexOf('ALPHA-NOTE'));
	});

	it('renders inline markdown inside the footnote body', () => {
		const html = render('A^[**bold**]');
		expect(refNumbers(html)).toEqual(['1']);
		expect(footnoteSection(html)).toContain('<strong>bold</strong>');
	});

	it('recursively converts nested inline footnotes', () => {
		const html = render('Outer^[has ^[inner] note]');
		expect(refNumbers(html)).toEqual(['1', '2']);
		const section = footnoteSection(html);
		expect(section).toContain('has');
		expect(section).toContain('inner');
		expect(section).toContain('note');
		const outer = section.indexOf('has');
		const inner = section.indexOf('inner');
		expect(outer).toBeGreaterThanOrEqual(0);
		expect(inner).toBeGreaterThan(outer);
	});

	it('caps recursion at depth 8 and leaves deeper syntax literal', () => {
		let source = 'leaf';
		for (let level = 0; level < 10; level += 1) source = `L${level} ^[${source}]`;
		const html = render(source);
		// depths 0..7 become footnotes; depth 8 stops and keeps the rest literal
		expect(refNumbers(html)).toHaveLength(8);
		expect(footnoteSection(html)).toContain('^[');
	});

	it('reads a nested bracket pair as content, not as the closer', () => {
		const html = render('^[a [b] c]');
		expect(refNumbers(html)).toEqual(['1']);
		expect(footnoteSection(html)).toContain('a [b] c');
	});

	it('treats an escaped bracket as content', () => {
		const html = render('^[a \\] b]');
		expect(refNumbers(html)).toEqual(['1']);
		expect(footnoteSection(html)).toContain('a ] b');
	});

	it('has no left-boundary requirement', () => {
		const html = render('x^[a] and ^[b]');
		expect(refNumbers(html)).toEqual(['1', '2']);
	});
});

describe('remarkInlineFootnote: fallbacks (spec 5)', () => {
	it('keeps an escaped opener literal', () => {
		const html = render('\\^[x]');
		expect(refNumbers(html)).toEqual([]);
		expect(html).toContain('^[x]');
	});

	it('keeps an unclosed opener literal', () => {
		const html = render('^[unclosed');
		expect(refNumbers(html)).toEqual([]);
		expect(html).toContain('^[unclosed');
	});

	it('does not cross a line ending', () => {
		const html = render('^[a\nb]');
		expect(refNumbers(html)).toEqual([]);
		expect(html).toContain('^[a');
		expect(html).toContain('b]');
	});

	it('keeps empty brackets literal', () => {
		const html = render('^[]');
		expect(refNumbers(html)).toEqual([]);
		expect(html).toContain('^[]');
	});

	it('does not trigger inside inline code', () => {
		const html = render('`^[x]`');
		expect(refNumbers(html)).toEqual([]);
		expect(html).toContain('<code>^[x]</code>');
	});

	it('does not trigger inside math', () => {
		const html = render('$^[x]$');
		expect(refNumbers(html)).toEqual([]);
	});

	it('leaves a lone caret literal', () => {
		const html = render('a ^ b');
		expect(refNumbers(html)).toEqual([]);
		expect(html).toContain('a ^ b');
	});
});

describe('remarkInlineFootnote: label allocation', () => {
	it('avoids labels already used by GFM footnotes', () => {
		const source = 'Existing[^inline-1] and inline^[new]\n\n[^inline-1]: existing note';
		const processor = makeProcessor();
		const tree = processor.runSync(processor.parse(source)) as Root;

		const definitions = tree.children.filter(
			(child): child is FootnoteDefinition => child.type === 'footnoteDefinition'
		);
		expect(definitions.map((node) => node.identifier)).toEqual(['inline-1', 'inline-2']);
		expect(definitions[0].label).toBe('inline-1');
		expect(definitions[1].label).toBe('inline-2');
	});

	it('appends one paragraph-wrapped definition per reference, in reference order', () => {
		const processor = makeProcessor();
		const tree = processor.runSync(processor.parse('A^[one] B^[two]')) as Root;
		const definitions = tree.children.filter(
			(child): child is FootnoteDefinition => child.type === 'footnoteDefinition'
		);
		expect(definitions).toHaveLength(2);
		for (const definition of definitions) {
			expect(definition.children).toHaveLength(1);
			expect(definition.children[0].type).toBe('paragraph');
		}
		expect(definitions[0].identifier).toBe('inline-1');
		expect(definitions[1].identifier).toBe('inline-2');
	});
});

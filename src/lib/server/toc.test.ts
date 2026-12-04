import type { Element, ElementContent, Root, Text } from 'hast';
import { describe, expect, it } from 'vitest';
import { collectTocHeadings } from './toc';

const text = (value: string): Text => ({ type: 'text', value });

const element = (
	tagName: string,
	properties: Element['properties'],
	children: ElementContent[]
): Element => ({ type: 'element', tagName, properties, children });

const heading = (tagName: string, id: string | undefined, children: ElementContent[]): Element =>
	element(tagName, id ? { id } : {}, children);

describe('collectTocHeadings', () => {
	it('collects h2–h4 with visible text and skips the generated anchor', () => {
		const tree: Root = {
			type: 'root',
			children: [
				heading('h1', 'page-title', [text('Page title')]),
				heading('h2', 'alpha', [
					text(' Alpha '),
					element('code', {}, [text('beta')]),
					element('a', { className: ['md-anchor'] }, [text('#')])
				]),
				heading('h3', 'gamma', [text('Gamma')]),
				heading('h4', 'delta', [text('Delta')]),
				heading('h5', 'skip', [text('Skip')])
			]
		};

		expect(collectTocHeadings(tree)).toEqual([
			{ id: 'alpha', text: 'Alpha beta', depth: 2 },
			{ id: 'gamma', text: 'Gamma', depth: 3 },
			{ id: 'delta', text: 'Delta', depth: 4 }
		]);
	});

	it('ignores headings without an id or without text', () => {
		const tree: Root = {
			type: 'root',
			children: [
				heading('h2', undefined, [text('No id')]),
				heading('h2', 'blank', [text('   ')]),
				heading('h3', 'kept', [text('Kept')])
			]
		};

		expect(collectTocHeadings(tree)).toEqual([{ id: 'kept', text: 'Kept', depth: 3 }]);
	});
});

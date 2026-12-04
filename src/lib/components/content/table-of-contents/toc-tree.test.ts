import { describe, expect, it } from 'vitest';
import {
	buildTocTree,
	expandPath,
	flattenTocTree,
	pathToNode,
	pickActiveHeading,
	subtreeIds
} from './toc-tree';
import type { TocHeading } from './types';

const heading = (id: string, depth: number): TocHeading => ({ id, depth, text: id });

describe('buildTocTree', () => {
	it('nests headings by level and keeps document order', () => {
		const tree = buildTocTree([
			heading('a', 2),
			heading('b', 3),
			heading('c', 4),
			heading('d', 3),
			heading('e', 2)
		]);

		expect(tree.map((node) => node.id)).toEqual(['a', 'e']);
		expect(tree[0].children.map((node) => node.id)).toEqual(['b', 'd']);
		expect(tree[0].children[0].children.map((node) => node.id)).toEqual(['c']);
		expect(flattenTocTree(tree).map((node) => node.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
	});

	it('compresses skipped levels instead of leaving empty indents', () => {
		const tree = buildTocTree([heading('a', 2), heading('b', 4)]);

		expect(tree).toHaveLength(1);
		expect(tree[0].children).toHaveLength(1);
		expect(tree[0].children[0].level).toBe(1);
	});

	it('promotes a deep heading that appears before a shallower one', () => {
		const tree = buildTocTree([heading('a', 3), heading('b', 2)]);

		expect(tree.map((node) => node.id)).toEqual(['a', 'b']);
	});
});

describe('toc paths', () => {
	const tree = buildTocTree([
		heading('a', 2),
		heading('b', 3),
		heading('c', 4),
		heading('d', 3),
		heading('e', 2)
	]);

	it('returns the ancestor chain for the active heading', () => {
		expect(pathToNode(tree, 'c')).toEqual(['a', 'b', 'c']);
		expect([...expandPath(tree, 'c')]).toEqual(['a', 'b', 'c']);
		expect(pathToNode(tree, 'missing')).toEqual([]);
	});

	it('collects a subtree for a real collapse', () => {
		expect(subtreeIds(tree[0])).toEqual(['a', 'b', 'c', 'd']);
	});
});

describe('pickActiveHeading', () => {
	it('picks the last heading at or above the reading line', () => {
		const positions = [
			{ id: 'a', top: 100 },
			{ id: 'b', top: 300 },
			{ id: 'c', top: 900 }
		];

		expect(pickActiveHeading(positions, 120)).toBe('a');
		expect(pickActiveHeading(positions, 0)).toBe('a');
		expect(
			pickActiveHeading(
				[
					{ id: 'a', top: 100 },
					{ id: 'b', top: 119 }
				],
				120
			)
		).toBe('b');
	});

	it('pins the last heading at the bottom and handles an empty list', () => {
		expect(
			pickActiveHeading(
				[
					{ id: 'a', top: 100 },
					{ id: 'b', top: 900 }
				],
				120,
				true
			)
		).toBe('b');
		expect(pickActiveHeading([], 120)).toBeNull();
	});
});

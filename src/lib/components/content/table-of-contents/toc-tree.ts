import type { TocHeading, TocNode } from './types';

/** Deepest display level (0, 1, 2): h2/h3/h4 at most. */
const MAX_LEVEL = 2;

/**
 * Build the display tree from the flat, document-ordered heading list.
 *
 * Levels are compressed to the depths that actually occur: `h2,h4` renders as
 * two levels instead of leaving an empty h3 slot, which keeps the indentation
 * and the collapse budget small on documents that skip levels.
 */
export function buildTocTree(headings: readonly TocHeading[]): TocNode[] {
	if (headings.length === 0) return [];

	const levels = [...new Set(headings.map((heading) => heading.depth))]
		.sort((a, b) => a - b)
		.slice(0, MAX_LEVEL + 1);
	const levelByDepth = new Map(levels.map((depth, index) => [depth, index]));

	const roots: TocNode[] = [];
	const stack: TocNode[] = [];

	for (const heading of headings) {
		const level = levelByDepth.get(heading.depth) ?? 0;
		const node: TocNode = { ...heading, level, children: [] };

		while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
		if (stack.length === 0) roots.push(node);
		else stack[stack.length - 1].children.push(node);
		stack.push(node);
	}

	return roots;
}

/** Depth-first document order of every node in the tree. */
export function flattenTocTree(nodes: readonly TocNode[]): TocNode[] {
	const out: TocNode[] = [];
	for (const node of nodes) {
		out.push(node);
		out.push(...flattenTocTree(node.children));
	}
	return out;
}

/** Find a node by heading id. */
export function findTocNode(nodes: readonly TocNode[], id: string): TocNode | null {
	for (const node of nodes) {
		if (node.id === id) return node;
		const found = findTocNode(node.children, id);
		if (found) return found;
	}
	return null;
}

/** Ancestor ids from the root down to `id`, inclusive; empty when absent. */
export function pathToNode(nodes: readonly TocNode[], id: string): string[] {
	for (const node of nodes) {
		if (node.id === id) return [node.id];
		const childPath = pathToNode(node.children, id);
		if (childPath.length > 0) return [node.id, ...childPath];
	}
	return [];
}

/** Group ids to open so the active heading and its branch are visible. */
export function expandPath(nodes: readonly TocNode[], id: string): ReadonlySet<string> {
	return new Set(pathToNode(nodes, id));
}

/** A node id plus every descendant id, for a real collapse. */
export function subtreeIds(node: TocNode): string[] {
	return [node.id, ...node.children.flatMap(subtreeIds)];
}

/** First heading id in document order. */
export function firstTocId(nodes: readonly TocNode[]): string | null {
	return nodes[0]?.id ?? null;
}

export interface HeadingPosition {
	id: string;
	/** `getBoundingClientRect().top` in viewport coordinates. */
	top: number;
}

/**
 * Last heading at or above the reading line, or the first one when the page is
 * still at the top. `atBottom` pins the final heading: a short last section
 * otherwise never crosses the reading line.
 */
export function pickActiveHeading(
	positions: readonly HeadingPosition[],
	threshold: number,
	atBottom = false
): string | null {
	if (positions.length === 0) return null;
	if (atBottom) return positions[positions.length - 1].id;

	let active = positions[0].id;
	for (const position of positions) {
		if (position.top > threshold) break;
		active = position.id;
	}
	return active;
}

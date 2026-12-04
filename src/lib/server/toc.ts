import type { Element, Root as HastRoot } from 'hast';
import { visit } from 'unist-util-visit';
import type { TocHeading } from '$lib/components/content/table-of-contents/types';

/**
 * Heading levels that belong in the article outline. h1 is the page title
 * (rendered outside the body) and h5/h6 are too fine-grained for a compact
 * sidebar, so they stay out.
 */
const TOC_DEPTH = new Map([
	['h2', 2],
	['h3', 3],
	['h4', 4]
]);

function isHeadingAnchor(node: Element): boolean {
	const className = node.properties?.className;
	const classes = Array.isArray(className) ? className : [];
	return node.tagName === 'a' && classes.some((name) => name === 'md-anchor');
}

/** Visible text of a heading; the generated trailing `#` anchor is skipped. */
function headingText(node: Element): string {
	let out = '';
	for (const child of node.children) {
		if (child.type === 'text') {
			out += child.value;
		} else if (child.type === 'element' && !isHeadingAnchor(child)) {
			out += headingText(child);
		}
	}
	return out;
}

/**
 * Collect the table-of-contents entries from the rendered hast tree.
 *
 * Runs after `rehypeHeadingAnchors`, so ids are final and unique; the same
 * tree feeds the serialized body, which keeps the TOC links and the heading
 * anchors in lock-step.
 */
export function collectTocHeadings(tree: HastRoot): TocHeading[] {
	const headings: TocHeading[] = [];

	visit(tree, 'element', (node) => {
		const depth = TOC_DEPTH.get(node.tagName);
		if (!depth) return;

		const id = node.properties?.id;
		if (typeof id !== 'string' || id.length === 0) return;

		const text = headingText(node).replace(/\s+/g, ' ').trim();
		if (text.length === 0) return;

		headings.push({ id, text, depth });
	});

	return headings;
}

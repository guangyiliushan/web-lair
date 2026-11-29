import type { Plugin } from 'unified';
import type { Root as HastRoot, Element } from 'hast';
import { visit } from 'unist-util-visit';

/**
 * Footnote anchor normalisation (GFM footnotes, spec 2 #3).
 *
 * Two producers stamp footnote ids: `remark-rehype` emits them with its
 * `clobberPrefix` ('user-content-'), then `rehype-sanitize` clobbers `id` /
 * `ariaDescribedBy` again (DOM-clobbering defence), producing
 * `id="user-content-user-content-fn-1"` while every generated `href` still
 * points at `#user-content-fn-1` — the reference and the back-reference both
 * miss. This pass runs after the sanitizer (and after heading anchors, which
 * re-assign the footnote label heading's id) and:
 *   - collapses exactly ONE duplicated clobber prefix on ids,
 *     aria-describedby and fragment hrefs (raw input is clobbered one extra
 *     time per sanitize, so it can never reach the same single-prefix shape);
 *   - points every footnote reference's aria-describedby at the real label
 *     heading id instead of the dangling `user-content-footnote-label`.
 *
 * Raw-id clobbering is untouched: `<kbd id="x">` still becomes
 * `user-content-x`, and forged double-prefixed ids stay triple-prefixed.
 */

const DOUBLE_PREFIX = /^user-content-user-content-/;

function collapse(value: string): string {
	return value.replace(DOUBLE_PREFIX, 'user-content-');
}

function isFootnoteSection(node: Element): boolean {
	// After sanitize the data attribute is camelCased on the hast element.
	if (node.properties?.dataFootnotes !== undefined) return true;
	const className = node.properties?.className;
	return Array.isArray(className) && className.includes('footnotes');
}

function labelHeadingId(section: Element): string | null {
	for (const child of section.children) {
		if (child.type !== 'element') continue;
		if (!/^h[1-6]$/.test(child.tagName)) continue;
		const id = child.properties?.id;
		if (typeof id === 'string' && id.length > 0) return id;
	}
	return null;
}

export const rehypeFootnoteAnchors: Plugin<[], HastRoot> = () => {
	return (tree) => {
		let labelId: string | null = null;

		// Label first: references may appear before the footnote section in
		// document order, but they need the final heading id.
		visit(tree, 'element', (node: Element) => {
			if (labelId !== null || node.tagName !== 'section' || !isFootnoteSection(node)) return;
			labelId = labelHeadingId(node);
		});

		visit(tree, 'element', (node: Element) => {
			const properties = node.properties;
			if (!properties) return;

			const id = properties.id;
			if (typeof id === 'string') properties.id = collapse(id);

			const describedBy = properties.ariaDescribedBy;
			if (Array.isArray(describedBy)) {
				// hast keeps space-separated aria values as arrays.
				properties.ariaDescribedBy = labelId
					? [labelId]
					: describedBy.map((entry) => (typeof entry === 'string' ? collapse(entry) : entry));
			} else if (typeof describedBy === 'string') {
				// The sanitizer prefixed the pipeline's label reference; the
				// heading id it should point at lives on the footnote section.
				properties.ariaDescribedBy = labelId
					? [labelId]
					: collapse(describedBy).split(/\s+/).filter(Boolean);
			}

			const href = properties.href;
			if (typeof href === 'string' && href.startsWith('#user-content-user-content-')) {
				properties.href = `#${collapse(href.slice(1))}`;
			}
		});
	};
};

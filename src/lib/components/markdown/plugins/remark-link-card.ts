import type { Plugin } from 'unified';
import type { Link, Paragraph, Root } from 'mdast';
import { visit } from 'unist-util-visit';
import { LINK_CARD_PLACEHOLDER_CLASS } from '$lib/components/markdown/link-card/placeholder';

/**
 * remarkLinkCard promotes a paragraph whose entire content is one bare https
 * URL into a LinkCard placeholder (the client upgrades it to `<LinkCard>`).
 *
 * Conservative by design:
 * - only a paragraph with exactly one child - a link - qualifies; a URL inside
 *   running text, a trailing punctuation mark or a second line all keep the
 *   normal autolink rendering;
 * - the link's own span must be exactly the URL text, which excludes the
 *   explicit autolink `<https://…>` (span +2) and `[text](url)` (span +len);
 * - quoted and listed blocks are skipped (no cards inside blockquotes/lists);
 * - https only - `http://` and every other scheme stay plain links.
 *
 * The placeholder keeps the URL as its text and href, so SSR and no-JS keep a
 * working plain link; `MarkdownRenderer` mounts the card component over it.
 */

/** Block ancestors: everything inside them keeps the ordinary link. */
const BLOCKED_ANCESTORS: ReadonlySet<string> = new Set([
	'blockquote',
	'list',
	'table',
	'footnoteDefinition'
]);

const HTTPS_URL = /^https:\/\//i;

export const remarkLinkCard: Plugin<[], Root> = () => {
	return (tree) => {
		// One pass marks every paragraph that lives inside a quote/list/table/
		// footnote; the promotion pass then skips them. `visit` over the whole
		// subtree is the same shape remark-image-embed uses for its guards.
		const blocked = new WeakSet<Paragraph>();
		visit(
			tree,
			(node) => BLOCKED_ANCESTORS.has(node.type),
			(node) => {
				visit(node, 'paragraph', (paragraph: Paragraph) => {
					blocked.add(paragraph);
				});
			}
		);
		visit(tree, 'paragraph', (node: Paragraph) => {
			if (blocked.has(node)) return;
			const link = soleBareHttpsLink(node);
			if (!link) return;
			link.data = {
				...(link.data ?? {}),
				hProperties: {
					...(link.data?.hProperties ?? {}),
					className: [LINK_CARD_PLACEHOLDER_CLASS],
					dataUrl: link.url
				}
			};
		});
	};
};

/** The paragraph's single link, when it is exactly one bare https URL. */
function soleBareHttpsLink(paragraph: Paragraph): Link | null {
	if (paragraph.children.length !== 1) return null;
	const only = paragraph.children[0];
	if (only.type !== 'link') return null;
	if (!HTTPS_URL.test(only.url)) return null;
	if (only.children.length !== 1) return null;
	const text = only.children[0];
	if (text.type !== 'text' || text.value !== only.url) return null;
	const start = only.position?.start?.offset;
	const end = only.position?.end?.offset;
	// A bare autolink literal spans exactly the URL; `<url>` and `[text](url)`
	// spans include their syntax, which is how they stay out of the card.
	if (typeof start !== 'number' || typeof end !== 'number') return null;
	if (end - start !== only.url.length) return null;
	return only;
}

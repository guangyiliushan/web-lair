import type { Plugin } from 'unified';
import type { Image, Root } from 'mdast';
import { visit } from 'unist-util-visit';
import { warnOnce } from './plugin-warnings';
import {
	DEFAULT_LAYOUT_WIDTH,
	IMAGE_LAYOUT_WIDTHS,
	isPercentImageWidth,
	parseImageTail
} from '$lib/components/markdown/image/tail-attrs';

/**
 * Image tail attributes (spec 2 #7): `![alt](src) {width=480 height=320}`.
 *
 * The `{` must be preceded by whitespace — the glued form `![a](u){w=1}`
 * stays literal. The closed key set is width/height (pixel counts, emitted as
 * img attributes so the size actually paints), layout (the closed
 * float-left/float-right set, emitted as `data-layout`/`data-width` — never
 * inline style) and type (the `type=image` flag the embed decision will read
 * in the embed batch; it is not an HTML attribute). A float requires a
 * standalone block image and one of the preset percent widths; incompatible
 * combinations warn once and fall back instead of emitting a misleading size.
 * The raw tail text is preserved on `data.mdTailAttrs` so the embed batch and
 * the editor can both re-parse it; rejected tokens warn once.
 */

const TAIL_REGEX = /^[ \t]+\{([^}]*)\}/;

export const remarkImageAttr: Plugin<[], Root> = () => {
	return (tree) => {
		// The editor's list/quote element transformers consume the line first, so
		// an image inside them is always an inline node there. Collect those
		// images once; the standalone check below must not float them.
		const nestedInListOrQuote = new WeakSet<Image>();
		visit(tree, (node) => {
			if (node.type === 'listItem' || node.type === 'blockquote') {
				visit(node, 'image', (image) => {
					nestedInListOrQuote.add(image);
				});
			}
		});

		visit(tree, 'image', (node, index, parent) => {
			if (!parent || index == null) return;
			const next = parent.children[index + 1];
			if (!next || next.type !== 'text') return;
			const match = TAIL_REGEX.exec(next.value);
			if (!match) return;

			const raw = match[1].trim();
			const parsed = parseImageTail(raw);
			for (const token of parsed.rejected) {
				warnOnce(`image-attr:${token}`, `image: tail attribute "${token}" ignored (spec 2 #7)`);
			}

			// Consume the attribute block so it never renders as text, then let
			// `parent.children` reflect the final shape for the standalone check.
			next.value = next.value.slice(match[0].length);
			if (next.value.trim() === '' && parent.children.length > 1) {
				parent.children.splice(index + 1, 1);
			}

			// A floated image must be a block of its own: an inline image cannot float in
			// the editor, a linked image's inline-block anchor traps floats, and list
			// items/blockquotes always import as inline nodes in the editor.
			const standalone =
				parent.type === 'paragraph' &&
				parent.children.length === 1 &&
				!nestedInListOrQuote.has(node);
			const droppedLayout = parsed.layout != null && !standalone;
			if (parsed.layout && !standalone) {
				warnOnce(
					`image-layout-inline:${parsed.layout}`,
					`image: layout=${parsed.layout} is only supported on standalone image blocks`
				);
			}
			const layout = standalone ? parsed.layout : undefined;

			const props: Record<string, unknown> = {};
			if (layout) {
				props.dataLayout = layout;
				if (parsed.width && isPercentImageWidth(parsed.width)) {
					props.dataWidth = parsed.width;
				} else {
					if (parsed.width) {
						warnOnce(
							`image-layout-width:${parsed.width}`,
							`image: width=${parsed.width} ignored with layout=${layout} — use one of ${IMAGE_LAYOUT_WIDTHS.join('/')}`
						);
					}
					props.dataWidth = DEFAULT_LAYOUT_WIDTH;
				}
			} else if (parsed.width && isPercentImageWidth(parsed.width)) {
				if (!droppedLayout) {
					warnOnce(
						`image-width-layout:${parsed.width}`,
						`image: width=${parsed.width} requires layout=float-left|float-right`
					);
				}
			} else if (parsed.width) {
				props.width = parsed.width;
			}
			if (parsed.height) props.height = parsed.height;

			// `mdTailAttrs` is a plugin-local payload. Module augmentation was
			// tried on both `Data` and `ImageData` — svelte-check's program does
			// not pick either up (unlike the PhrasingContentMap augmentation in
			// attention-marker.ts), so the assignment site carries the cast.
			node.data = {
				...(node.data ?? {}),
				...(Object.keys(props).length > 0
					? { hProperties: { ...(node.data?.hProperties ?? {}), ...props } }
					: {}),
				mdTailAttrs: raw
			} as typeof node.data;
		});
	};
};

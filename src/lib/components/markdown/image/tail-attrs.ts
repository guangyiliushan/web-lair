/**
 * Tail-attribute parser shared by the render plugin (remark-image-attr) and
 * the editor node (ImageNode.applyTailSize). Keeping one parser keeps the two
 * sides from drifting: an invalid value must not apply on either side.
 *
 * Spec 2 #7: the closed key set is width, height, layout and type. Width is a
 * pixel count (capped at four digits so a hostile size cannot blow up the
 * layout) or one of the closed float-layout percentages; height stays pixels;
 * layout is the closed float set; type is the `type=image` flag, consumed by
 * the embed decision.
 */

export const IMAGE_LAYOUTS = ['float-left', 'float-right'] as const;
export type ImageLayout = (typeof IMAGE_LAYOUTS)[number];

export const IMAGE_LAYOUT_WIDTHS = ['25%', '33%', '50%', '66%', '75%'] as const;
export type ImageLayoutWidth = (typeof IMAGE_LAYOUT_WIDTHS)[number];

export const DEFAULT_LAYOUT_WIDTH: ImageLayoutWidth = '33%';

export function isPercentImageWidth(value: string | undefined): value is ImageLayoutWidth {
	return value != null && (IMAGE_LAYOUT_WIDTHS as readonly string[]).includes(value);
}

export interface ImageTail {
	/** Pixel count or one of `IMAGE_LAYOUT_WIDTHS`. */
	width?: string;
	height?: string;
	layout?: ImageLayout;
	type?: string;
	/** Tokens that failed validation or are unknown (callers warn once). */
	rejected: string[];
}

export function parseImageTail(raw: string): ImageTail {
	const tail: ImageTail = { rejected: [] };
	for (const token of raw.split(/\s+/).filter(Boolean)) {
		const eq = token.indexOf('=');
		const key = eq === -1 ? token : token.slice(0, eq);
		const value = eq === -1 ? '' : token.slice(eq + 1);
		if (key === 'width' && (/^\d{1,4}$/.test(value) || isPercentImageWidth(value))) {
			tail.width = value;
		} else if (key === 'height' && /^\d{1,4}$/.test(value)) {
			tail.height = value;
		} else if (key === 'layout' && (IMAGE_LAYOUTS as readonly string[]).includes(value)) {
			tail.layout = value as ImageLayout;
		} else if (key === 'type' && value === 'image') {
			tail.type = 'image';
		} else {
			tail.rejected.push(token);
		}
	}
	return tail;
}

export interface ImageTailPatch {
	layout?: ImageLayout | 'none';
	width?: ImageLayoutWidth;
}

/**
 * Rewrites the tail string for the keys a dialog owns, leaving every other
 * token (known or unknown) in its original order and text. Setting a layout
 * replaces the width with `patch.width ?? DEFAULT_LAYOUT_WIDTH`; removing the
 * layout drops a percent width but keeps a pixel width.
 */
export function patchImageTail(raw: string, patch: ImageTailPatch): string {
	const removeLayout = patch.layout !== undefined;
	const nextLayout = patch.layout && patch.layout !== 'none' ? patch.layout : undefined;
	const kept = raw
		.split(/\s+/)
		.filter(Boolean)
		.filter((token) => {
			const eq = token.indexOf('=');
			const key = eq === -1 ? token : token.slice(0, eq);
			const value = eq === -1 ? '' : token.slice(eq + 1);
			if (removeLayout && key === 'layout') return false;
			if (nextLayout && key === 'width') return false;
			if (patch.layout === 'none' && key === 'width' && isPercentImageWidth(value)) return false;
			return true;
		});
	if (nextLayout) {
		kept.push(`layout=${nextLayout}`);
		kept.push(`width=${patch.width ?? DEFAULT_LAYOUT_WIDTH}`);
	}
	return kept.join(' ');
}

// Footnote transformers for the editor (L1 GFM footnotes; pandoc-style inline
// footnotes). Refs and inline notes become atomic chips; definition lines
// (`[^label]: ...`) stay literal source text.
//
// Guards: a backslash before the opener keeps the text literal (spec 4.4);
// the ref form blocks a trailing colon so the definition line never converts.
import type { TextMatchTransformer } from '@lexical/markdown';
import { FootnoteRefNode, $createFootnoteRefNode, $isFootnoteRefNode } from './footnote-ref-node';
import {
	FootnoteInlineNode,
	$createFootnoteInlineNode,
	$isFootnoteInlineNode
} from './footnote-inline-node';

// One level of bracketed inline content is allowed inside `^[…]` (links,
// nested brackets); an escaped character counts as content. Deeper nesting is
// deliberately not modelled here — the render-side micromark construct handles
// arbitrary depth, the editor chip keeps one level and the source stays intact.
const FOOTNOTE_REF = /(?<!\\)\[\^([^\]\s]+)\](?!:)/;
const FOOTNOTE_INLINE_CONTENT = '(?:\\\\.|[^\\[\\]\\\\]|\\[[^\\[\\]]*\\])+';
const FOOTNOTE_INLINE = new RegExp(`(?<!\\\\)\\^\\[(${FOOTNOTE_INLINE_CONTENT})\\]`);
const FOOTNOTE_INLINE_LIVE = new RegExp(`(?<!\\\\)\\^\\[(${FOOTNOTE_INLINE_CONTENT})\\]$`);

export const footnoteRefTransformer: TextMatchTransformer = {
	dependencies: [FootnoteRefNode],
	importRegExp: FOOTNOTE_REF,
	regExp: /(?<!\\)\[\^([^\]\s]+)\](?!:)$/,
	trigger: ']',
	replace: (textNode, match) => {
		if (textNode.hasFormat('code')) return;
		textNode.replace($createFootnoteRefNode(match[0]));
	},
	export: (node) => ($isFootnoteRefNode(node) ? node.getTextContent() : null),
	type: 'text-match'
};

/**
 * Canonical export for the inline-footnote chip.
 *
 * The importer runs Lexical's `unescapeText` before transformers match, so a
 * source `\]` reaches the chip as a bare `]` and the original spelling is
 * gone. Re-escape what the render-side construct would otherwise read as
 * structure: a backslash (one level was eaten), a `[` that never closes, and
 * any `]` that would close the note early. Balanced pairs stay as written, so
 * `^[见 [链接](url) 说明]` round-trips unchanged.
 */
function serializeFootnoteInline(source: string): string {
	const content = source.startsWith('^[') && source.endsWith(']') ? source.slice(2, -1) : source;
	const text = content.replaceAll('\\', '\\\\');
	const out: string[] = [];
	const openPositions: number[] = [];
	for (let index = 0; index < text.length; index += 1) {
		const character = text[index];
		if (character === '\\') {
			out.push(character, text[index + 1] ?? '');
			index += 1;
			continue;
		}
		if (character === '[') {
			openPositions.push(out.length);
			out.push(character);
			continue;
		}
		if (character === ']') {
			if (openPositions.length > 0) {
				openPositions.pop();
				out.push(character);
			} else {
				out.push('\\]');
			}
			continue;
		}
		out.push(character);
	}
	// A `[` with no matching `]` would swallow the note's closer; escape it.
	for (const position of openPositions) out[position] = '\\[';
	return `^[${out.join('')}]`;
}

export const footnoteInlineTransformer: TextMatchTransformer = {
	dependencies: [FootnoteInlineNode],
	importRegExp: FOOTNOTE_INLINE,
	regExp: FOOTNOTE_INLINE_LIVE,
	trigger: ']',
	replace: (textNode, match) => {
		if (textNode.hasFormat('code')) return;
		textNode.replace($createFootnoteInlineNode(match[0]));
	},
	export: (node) =>
		$isFootnoteInlineNode(node) ? serializeFootnoteInline(node.getTextContent()) : null,
	type: 'text-match'
};

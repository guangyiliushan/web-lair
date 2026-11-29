import { $generateNodesFromMarkdownString, type Transformer } from '@lexical/markdown';
import {
	$addUpdateTag,
	$getSelection,
	$isRangeSelection,
	COMMAND_PRIORITY_HIGH,
	PASTE_COMMAND,
	PASTE_TAG,
	type LexicalEditor,
	type RangeSelection
} from 'lexical';

/**
 * Plain-text Markdown paste: when the clipboard carries only text (or a
 * plain-text-shaped HTML wrapper) and that text is recognisably Markdown,
 * convert it through the editor's own transformer list in ONE update (one
 * undo step) instead of inserting it literally. Rich HTML, files and
 * non-Markdown prose are left to the native handlers.
 */

/** Above this, treat it as a document dump, not a paste (100 KiB). */
const MAX_MARKDOWN_LENGTH = 100 * 1024;

const ATX_HEADING = /^ {0,3}#{1,6}[ \t]+\S/;
const FENCE = /^ {0,3}(?:```|~~~)/;
const BULLET = /^ {0,3}-[ \t]+\S/;
const ORDERED = /^ {0,3}\d{1,9}\.[ \t]+\S/;
const QUOTE = /^ {0,3}>[ \t]?\S/;
const TABLE_DIVIDER = /^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/;
const IMAGE = /!\[[^\]\n]*\]\([^)\s]+(?:\s+"[^"\n]*")?\)/;
const LINK = /\[[^\]\n]+\]\([^)\s]+(?:\s+"[^"\n]*")?\)/;
const BOLD = /\*\*[^*\n]+\*\*/;
const STRIKE = /~~[^~\n]+~~/;
const MARK = /==[^=\n]+==/;

/**
 * Conservative Markdown sniff: block markers at line start, a pipe table
 * (header/divider pair), or the unambiguous inline spans. A plain Chinese
 * sentence, a bare URL or a single ordinary line never qualifies.
 */
export function looksLikeMarkdown(text: string): boolean {
	if (typeof text !== 'string') return false;
	if (text.length === 0 || text.length > MAX_MARKDOWN_LENGTH) return false;
	if (text.trim().length === 0) return false;

	const lines = text.split(/\r?\n/);
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index];
		if (
			ATX_HEADING.test(line) ||
			FENCE.test(line) ||
			BULLET.test(line) ||
			ORDERED.test(line) ||
			QUOTE.test(line)
		) {
			return true;
		}
		// A table needs a header row plus its divider row; the divider alone
		// (or a stray pipe) is not enough.
		const next = lines[index + 1];
		if (next !== undefined && line.includes('|') && TABLE_DIVIDER.test(next)) return true;
	}
	return (
		IMAGE.test(text) || LINK.test(text) || BOLD.test(text) || STRIKE.test(text) || MARK.test(text)
	);
}

const HTML_WRAPPER =
	/<!--[\s\S]*?-->|<!doctype[^>]*>|<\/?(?:html|head|body|meta|span|br)\b[^>]*>/gi;

/**
 * True when the caret sits inside a code block: Markdown there is code, not
 * formatting, so the native plain-text insertion must win.
 */
function selectionInCode(selection: RangeSelection): boolean {
	const node = selection.anchor.getNode();
	if (node.getType() === 'code') return true;
	return node.getParent()?.getType() === 'code';
}

/**
 * True when `text/html` is just the plain text in an envelope (some browsers
 * wrap copied prose in meta/html/body/span/br). Anything with real markup —
 * paragraphs, tables, emphasis — is rich and must not be intercepted.
 */
function isPlainTextHtml(html: string): boolean {
	if (html.trim().length === 0) return true;
	const remainder = html.replace(HTML_WRAPPER, '');
	return !/<[a-z!/][^>]*>/i.test(remainder);
}

export function registerMarkdownPaste(
	editor: LexicalEditor,
	transformers: Transformer[]
): () => void {
	return editor.registerCommand(
		PASTE_COMMAND,
		(event) => {
			const clipboardData = (event as ClipboardEvent).clipboardData;
			if (!clipboardData) return false;
			// Files ride the upload pipeline; never swallow them here.
			if (clipboardData.files.length > 0) return false;

			const plain = clipboardData.getData('text/plain');
			if (plain.trim().length === 0) return false;
			const html = clipboardData.getData('text/html');
			if (html.trim().length > 0 && !isPlainTextHtml(html)) return false;
			if (!looksLikeMarkdown(plain)) return false;

			let inserted = false;
			try {
				// PASTE_COMMAND listeners are invoked inside the dispatch's own
				// editor update (Lexical wraps command dispatch in updateEditorSync).
				// Mutating right here keeps success/failure synchronous — calling
				// editor.update() from this listener would queue a second update and
				// the native handler would already have inserted the plain text.
				// PASTE_TAG marks this update as the paste's own undo unit (same
				// boundary the native rich-text handler uses).
				$addUpdateTag(PASTE_TAG);
				const selection = $getSelection();
				if ($isRangeSelection(selection) && !selectionInCode(selection)) {
					const nodes = $generateNodesFromMarkdownString(plain, transformers);
					if (nodes.length > 0) {
						selection.insertNodes(nodes);
						inserted = true;
					}
				}
			} catch {
				// Conversion failed before insertion: leave the event to the
				// native plain-text handler (no second insertion here).
				inserted = false;
			}

			if (!inserted) return false;
			event.preventDefault();
			return true;
		},
		COMMAND_PRIORITY_HIGH
	);
}

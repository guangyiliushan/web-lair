// The editor's Markdown transformer set.
//
// Lexical's round-trip ($convertToMarkdownString / $convertFromMarkdownString) only
// knows nodes with a registered transformer, so a custom node without one is dropped:
// EDITOR_TRANSFORMERS serves the main editor and NESTED_EDITOR_TRANSFORMERS the
// nested alert/detail editors.
//
// References:
// - https://lexical.dev/docs/packages/lexical-markdown
// - @lexical/markdown@0.46.0 MultilineElementTransformer（regExpStart/regExpEnd/linesInBetween）
import {
	createEditor,
	$createParagraphNode,
	$createTextNode,
	$getRoot,
	$isElementNode,
	$isTextNode,
	type LexicalEditor,
	type LexicalNode,
	type SerializedLexicalNode
} from 'lexical';
import {
	TRANSFORMERS,
	CHECK_LIST,
	isTableRowDivider,
	$convertFromMarkdownString,
	$convertToMarkdownString,
	type ElementTransformer,
	type MultilineElementTransformer,
	type TextMatchTransformer,
	type Transformer
} from '@lexical/markdown';
import {
	HorizontalRuleNode,
	$createHorizontalRuleNode,
	$isHorizontalRuleNode
} from '@lexical/extension';
import { CodeNode, $createCodeNode } from '@lexical/code';
import type { HeadingTagType } from '@lexical/rich-text';
import {
	AnchorHeadingNode,
	$createAnchorHeadingNode,
	$isAnchorHeadingNode
} from '$lib/components/markdown/editor/anchor-heading-node';
import {
	TableNode,
	TableRowNode,
	TableCellNode,
	TableCellHeaderStates,
	$createTableNode,
	$createTableRowNode,
	$createTableCellNode,
	$isTableNode,
	$isTableRowNode,
	$isTableCellNode
} from '@lexical/table';
import {
	ImageNode,
	$createImageNode,
	$isImageNode
} from '$lib/components/markdown/image/image-node';
import {
	RawHtmlNode,
	$createRawHtmlNode,
	$isRawHtmlNode
} from '$lib/components/markdown/editor/raw-html-node';
import { TagNode, $createTagNode, $isTagNode } from '$lib/components/markdown/tag/tag-node';
import {
	SpoilerNode,
	$createSpoilerNode,
	$isSpoilerNode
} from '$lib/components/markdown/spoiler/spoiler-node';
import {
	MentionNode,
	$createMentionNode,
	$isMentionNode
} from '$lib/components/markdown/mention/mention-node';
import {
	AlertNode,
	$createAlertNode,
	$isAlertNode
} from '$lib/components/markdown/alert/alert-node';
import {
	mathInlineTransformer,
	mathParenTransformer,
	mathBlockTransformer,
	mathBlockMultilineTransformer
} from '$lib/components/markdown/math/math-transformers';
import {
	footnoteRefTransformer,
	footnoteInlineTransformer
} from '$lib/components/markdown/footnote/footnote-transformers';
import {
	FootnoteDefinitionNode,
	$createFootnoteDefinitionNode,
	$isFootnoteDefinitionNode
} from '$lib/components/markdown/footnote/footnote-definition-node';
import { decideImage } from '$lib/components/markdown/embed/resolve';
import { EmbedNode, $createEmbedNode } from '$lib/components/markdown/embed/embed-node';
import {
	InlineHtmlNode,
	$createInlineHtmlNode,
	$isInlineHtmlNode,
	isInlineHtmlTag
} from '$lib/components/markdown/editor/inline-html-node';
import {
	embedTransformer,
	mermaidTransformer
} from '$lib/components/markdown/editor/embed-mermaid-transformers';
import { detailsTransformer } from '$lib/components/markdown/details/details-transformers';
import {
	tabsTransformer,
	gridTransformer
} from '$lib/components/markdown/grid/container-transformers';
import { parseAlertMarker } from '$lib/components/markdown/alert/alert-types';
import { EDITOR_THEME, NESTED_EDITOR_NODES } from '$lib/components/markdown/editor/editor-shared';

// ── Tag: `<tag>x</tag>` ↔ TagNode (4.5 whitelist element) ──

/**
 * Inline tag transformer.
 *
 * Spec v0.3 retires the `#content#` syntax (the "explicitly absent" list of
 * spec 2) in favour of the 4.5 whitelist `<tag>` inline element; the render
 * side keeps it through the raw-HTML whitelist and the site layer (L3) styles
 * it with element selectors.
 */
export const tagTransformer: TextMatchTransformer = {
	dependencies: [TagNode],
	importRegExp: /<tag>([^<]+)<\/tag>/,
	regExp: /<tag>([^<]+)<\/tag>$/,
	trigger: '>',
	replace: (textNode, match) => {
		// inline code binds tighter than text-match transformers (4.2)
		if (textNode.hasFormat('code')) return;
		const tagNode = $createTagNode(match[1]);
		textNode.replace(tagNode);
	},
	export: (node) => {
		if (!$isTagNode(node)) return null;
		return `<tag>${node.getTextContent()}</tag>`;
	},
	type: 'text-match'
};

// ── Spoiler: `||x||` ↔ SpoilerNode (2 #6) ──

/** Import form: run-guarded (no `|`/escape adjacent), non-space flanking. */
const SPOILER_IMPORT = /(?<![|\\])[|]{2}(?=\S)([^|]*?\S)[|]{2}(?![|])/;
const SPOILER_LIVE = /(?<![|\\])[|]{2}(?=\S)([^|]*?\S)[|]{2}(?![|])$/;

export const spoilerTransformer: TextMatchTransformer = {
	dependencies: [SpoilerNode],
	importRegExp: SPOILER_IMPORT,
	regExp: SPOILER_LIVE,
	trigger: '|',
	replace: (textNode, match) => {
		if (textNode.hasFormat('code')) return;
		// Inverse of exportFormat's escaping, keeping the round trip stable.
		const inner = match[1].replace(/\\([*_`~\\])/g, '$1');
		const node = $createSpoilerNode(inner);
		node.setFormat(textNode.getFormat());
		textNode.replace(node);
	},
	export: (node, _exportChildren, exportFormat) => {
		if (!$isSpoilerNode(node)) return null;
		// Canonical serialization: exportFormat applies the core's escaping,
		// code-span delimiters and nest order, matching what the render side
		// expects. Formatted spoilers still re-import
		// without their formats.
		return '||' + exportFormat(node, node.getTextContent()) + '||';
	},
	type: 'text-match'
};

// ── Mention: `@gh:user` ↔ MentionNode (2 #4) ──

/** Boundary: line start, whitespace or punctuation (render-side mirror). The
 * escape guard intentionally over-blocks a spaced backslash (`\ \@`) — registered. */
const MENTION_IMPORT = /(?<!\\)(?<=^|[\s\p{P}\p{S}])@(?:gh|tw|tg):[A-Za-z0-9_]{1,40}/u;
/** Live form commits on the terminator space, which replace() re-inserts. */
const MENTION_LIVE = /(?<!\\)(?<=^|[\s\p{P}\p{S}])@(?:gh|tw|tg):[A-Za-z0-9_]{1,40} $/u;

export const mentionTransformer: TextMatchTransformer = {
	dependencies: [MentionNode],
	importRegExp: MENTION_IMPORT,
	regExp: MENTION_LIVE,
	trigger: ' ',
	replace: (textNode, match) => {
		if (textNode.hasFormat('code')) return;
		// the live form commits on a space; the import form must not gain one
		const terminator = match[0].endsWith(' ') ? ' ' : '';
		const node = $createMentionNode(match[0].trimEnd());
		textNode.replace(node);
		if (terminator) node.insertAfter($createTextNode(terminator));
	},
	export: (node) => ($isMentionNode(node) ? node.getTextContent() : null),
	type: 'text-match'
};

// ── HR：`---` / `***` / `___` ↔ HorizontalRuleNode ──

/**
 * Horizontal rule transformer.
 *
 * @lexical/markdown 0.46 no longer bundles an HR transformer (HorizontalRuleNode's
 * getTextContent() returns '\n'); without one $convertToMarkdownString silently
 * drops the rule, so `---` vanishes after saving. Mirrors the upstream
 * playground's HR transformer.
 */
export const hrTransformer: ElementTransformer = {
	dependencies: [HorizontalRuleNode],
	export: (node) => {
		if (!$isHorizontalRuleNode(node)) return null;
		return '---';
	},
	regExp: /^(---|\*\*\*|___)\s?$/,
	replace: (parentNode, _children, _match, isImport) => {
		void isImport;
		const hr = $createHorizontalRuleNode();
		parentNode.replace(hr);
		// Typing path with the rule at the end of the document: add an empty
		// paragraph to hold the cursor
		if (!isImport && !hr.getNextSibling()) {
			const paragraph = $createParagraphNode();
			hr.insertAfter(paragraph);
			paragraph.select();
		}
	},
	type: 'element'
};

// ── Image：`![alt](src)` ↔ ImageNode ──

/**
 * Image transformer (a standalone full-line image ↔ block-level ImageNode).
 *
 * Known limitations (deliberate):
 * - Only block-level standalone images (`![...](...)` alone on a line); an inline
 *   `![...](...)` inside a paragraph stays literal text (the render pipeline turns
 *   it into an <img>)
 * - alt text containing `]` or src containing `)` does not round-trip (rare, not escaped)
 */
export const imageTransformer: ElementTransformer = {
	dependencies: [ImageNode],
	export: (node) => {
		if (!$isImageNode(node) || node.isInline()) return null;
		const tail = node.__tailAttrs ? ` {${node.__tailAttrs}}` : '';
		const title = node.__title ? ` "${node.__title.replace(/"/g, '\\"')}"` : '';
		return `![${node.__alt}](${node.__src}${title})${tail}`;
	},
	regExp: /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+["']([^"']*)["'])?\)(?:\s+\{([^}]*)\})?$/,
	replace: (parentNode, _children, match, isImport) => {
		const alt = match[1] ?? '';
		const src = match[2] ?? '';
		const title = match[3] ?? '';
		const tail = (match[4] ?? '').trim();
		const decision = decideImage({ url: src, tailAttrs: tail || undefined });
		if (decision.kind === 'embed') {
			// spec 3.4: a provider or generic card instead of an image
			const embed = $createEmbedNode(src, alt, decision.provider, tail);
			parentNode.replace(embed);
			// no caret nudge: this transformer only ever runs on import (the same
			// pre-existing characteristic as the image path below)
			return;
		}
		const image = $createImageNode(src, alt, tail, false, title);
		parentNode.replace(image);
		// Typing path with the image at the end of the document: add an empty
		// paragraph to hold the cursor
		if (!isImport && !image.getNextSibling()) {
			const paragraph = $createParagraphNode();
			image.insertAfter(paragraph);
			paragraph.select();
		}
	},
	type: 'element'
};

/**
 * Inline image/embed transformer.
 *
 * The block `imageTransformer` above only matches a whole line. Markdown images
 * are valid inline content too (inside list items, paragraphs, table cells and
 * nested containers), and the published renderer treats them as images there.
 * This text-match transformer keeps that same context visible in the editor.
 */
export const inlineImageTransformer: TextMatchTransformer = {
	dependencies: [ImageNode, EmbedNode],
	importRegExp: /!\[([^\]]*)\]\(([^)\s]+)(?:\s+["']([^"']*)["'])?\)(?:\s+\{([^}]*)\})?/,
	regExp: /!\[([^\]]*)\]\(([^)\s]+)(?:\s+["']([^"']*)["'])?\)(?:\s+\{([^}]*)\})?$/,
	trigger: ')',
	replace: (textNode, match) => {
		if (textNode.hasFormat('code')) return;
		const alt = match[1] ?? '';
		const src = match[2] ?? '';
		const title = match[3] ?? '';
		const tail = (match[4] ?? '').trim();
		const decision = decideImage({ url: src, tailAttrs: tail || undefined });
		if (decision.kind === 'embed') {
			textNode.replace($createEmbedNode(src, alt, decision.provider, tail, true));
			return;
		}
		textNode.replace($createImageNode(src, alt, tail, true, title));
	},
	export: (node) => {
		if (!$isImageNode(node) || !node.isInline()) return null;
		const tail = node.__tailAttrs ? ` {${node.__tailAttrs}}` : '';
		const title = node.__title ? ` "${node.__title.replace(/"/g, '\\"')}"` : '';
		return `![${node.__alt}](${node.__src}${title})${tail}`;
	},
	type: 'text-match'
};

// ── Heading with optional explicit anchor: `## Title {#id}` ──

const HEADING_START = /^(#{1,6})\s/;

export const anchorHeadingTransformer: ElementTransformer = {
	dependencies: [AnchorHeadingNode],
	regExp: HEADING_START,
	replace: (parentNode, children, match, isImport) => {
		void isImport;
		const tag = `h${match[1].length}` as HeadingTagType;
		const node = $createAnchorHeadingNode(tag);
		node.append(...children);
		const marker = /\s*\{#([^}]+)\}\s*$/.exec(node.getTextContent());
		if (marker) {
			node.setAnchorId(marker[1]);
			const last = node.getLastChild();
			if ($isTextNode(last)) {
				last.setTextContent(last.getTextContent().replace(/\s*\{#[^}]+\}\s*$/, ''));
			}
		}
		parentNode.replace(node);
	},
	export: (node, exportChildren) => {
		if (!$isAnchorHeadingNode(node)) return null;
		const level = Number(node.getTag().slice(1));
		const id = node.getAnchorId();
		return '#'.repeat(level) + ' ' + exportChildren(node) + (id ? ` {#${id}}` : '');
	},
	type: 'element'
};

// ── Whitelisted inline HTML: <kbd>, <mark>, <ins>, <del>, <abbr>, <time> ──

const INLINE_HTML_PATTERN = /<(kbd|mark|ins|del|abbr|time)(\s+[^>]*)?>([\s\S]*?)<\/\1>/;

export const inlineHtmlTransformer: TextMatchTransformer = {
	dependencies: [InlineHtmlNode],
	importRegExp: INLINE_HTML_PATTERN,
	regExp: new RegExp(INLINE_HTML_PATTERN.source + '$'),
	trigger: '>',
	replace: (textNode, match) => {
		if (textNode.hasFormat('code')) return;
		const tag = match[1];
		if (!isInlineHtmlTag(tag)) return;
		textNode.replace($createInlineHtmlNode(tag, match[3] ?? '', (match[2] ?? '').trim()));
	},
	export: (node) => {
		if (!$isInlineHtmlNode(node)) return null;
		const attrs = node.__attrs ? ` ${node.__attrs}` : '';
		return `<${node.__tag}${attrs}>${node.getTextContent()}</${node.__tag}>`;
	},
	type: 'text-match'
};

// ── Unknown/degraded directive: keep the body, hide the raw fence ──

const UNKNOWN_DIRECTIVE_START = /^:::([A-Za-z][\w-]*)(?:\{[^}]*\})?\s*$/;
const UNKNOWN_DIRECTIVE_END = /^:::\s*$/;

export const unknownDirectiveTransformer: MultilineElementTransformer = {
	dependencies: [],
	regExpStart: UNKNOWN_DIRECTIVE_START,
	regExpEnd: { regExp: UNKNOWN_DIRECTIVE_END, optional: true },
	handleImportAfterStartMatch({ lines, rootNode, startLineIndex }) {
		const start = UNKNOWN_DIRECTIVE_START.exec(lines[startLineIndex] ?? '');
		if (!start) return null;
		const name = start[1];
		// Known containers have their own transformers earlier in the list. If
		// one of those chose not to consume a malformed declaration, keep its
		// body but do not show raw `:::name` to the author.
		if (['details', 'spoiler', 'grid', 'tabs', 'tab'].includes(name)) return null;
		const body: string[] = [];
		let i = startLineIndex + 1;
		while (i < lines.length && !UNKNOWN_DIRECTIVE_END.test(lines[i] ?? '')) {
			body.push(lines[i] ?? '');
			i += 1;
		}
		const paragraph = $createParagraphNode();
		paragraph.append($createTextNode(body.join('\n').trim()));
		rootNode.append(paragraph);
		return [true, Math.min(i, lines.length - 1)];
	},
	replace: () => false,
	export: () => null,
	type: 'multiline-element'
};

// ── Tilde fenced code: `~~~lang` → CodeNode ──

const TILDE_FENCE_START = /^ {0,3}(~{3,})([\w-]*)[ \t]*$/;

/**
 * CommonMark allows both backtick and tilde code fences. The core Lexical CODE
 * transformer only recognizes backticks, so tilde fences are a separate
 * multiline transformer. Export stays with the core transformer (canonical
 * backticks), which keeps CodeNode serialization byte-stable.
 */
export const tildeCodeTransformer: MultilineElementTransformer = {
	dependencies: [CodeNode],
	regExpStart: TILDE_FENCE_START,
	regExpEnd: { regExp: /^ {0,3}~{3,}[ \t]*$/, optional: true },
	handleImportAfterStartMatch({ lines, rootNode, startLineIndex }) {
		const start = TILDE_FENCE_START.exec(lines[startLineIndex] ?? '');
		if (!start) return null;
		const fence = start[1];
		const language = start[2] || undefined;
		const end = new RegExp('^ {0,3}~{' + fence.length + ',}[ \\t]*$');
		const body: string[] = [];
		let i = startLineIndex + 1;
		while (i < lines.length && !end.test(lines[i] ?? '')) {
			body.push(lines[i] ?? '');
			i++;
		}
		const code = $createCodeNode(language);
		code.append($createTextNode(body.join('\n')));
		rootNode.append(code);
		return [true, Math.min(i, lines.length - 1)];
	},
	replace: () => false,
	export: () => null,
	type: 'multiline-element'
};

// ── Raw block HTML: preserve source in an editable node ──

const RAW_HTML_START = /^ {0,3}<([a-zA-Z][\w-]*)(?:\s[^>]*)?\/?>/;
const RAW_HTML_INLINE_TAGS = new Set([
	'a',
	'abbr',
	'b',
	'br',
	'code',
	'del',
	'em',
	'i',
	'ins',
	'kbd',
	'mark',
	's',
	'span',
	'strong',
	'sub',
	'sup',
	'time',
	'u'
]);
const RAW_HTML_VOID_TAGS = new Set([
	'area',
	'base',
	'br',
	'col',
	'embed',
	'hr',
	'img',
	'input',
	'link',
	'meta',
	'param',
	'source',
	'track',
	'wbr'
]);

/**
 * CommonMark treats a line beginning with an HTML tag as a raw HTML block. The
 * editor keeps that block as a dedicated source-editable node rather than
 * interpreting the markup or dropping it. The server remains the sanitizer.
 */
export const rawHtmlTransformer: MultilineElementTransformer = {
	dependencies: [RawHtmlNode],
	regExpStart: RAW_HTML_START,
	regExpEnd: { regExp: /^ {0,3}<\//, optional: true },
	handleImportAfterStartMatch({ lines, rootNode, startLineIndex }) {
		const first = lines[startLineIndex] ?? '';
		const match = RAW_HTML_START.exec(first);
		if (!match) return null;
		const tag = (match[1] ?? '').toLowerCase();
		if (RAW_HTML_INLINE_TAGS.has(tag)) {
			// A standalone span/anchor line is still a block-level raw HTML
			// example; other inline tags keep the inline-node path.
			const standalone = new RegExp('</' + tag + '\\s*>\\s*$', 'i').test(first);
			if (!standalone || (tag !== 'span' && tag !== 'a')) return null;
		}

		const endTag = new RegExp('</' + tag + '\\s*>', 'i');
		const collected: string[] = [];
		let i = startLineIndex;
		let closed = false;
		while (i < lines.length) {
			const line = lines[i] ?? '';
			collected.push(line);
			if (endTag.test(line)) {
				closed = true;
				i += 1;
				break;
			}
			if (RAW_HTML_VOID_TAGS.has(tag) || /\/>\s*$/.test(line)) {
				closed = true;
				i += 1;
				break;
			}
			if (i > startLineIndex && line.trim() === '') break;
			i += 1;
		}
		if (!closed) return null;

		rootNode.append($createRawHtmlNode(collected.join('\n').trim()));
		return [true, i - 1];
	},
	replace: () => false,
	export: (node) => ($isRawHtmlNode(node) ? node.getHtml() : null),
	type: 'multiline-element'
};

// ── Footnote definition: `[^label]: text` → editable definition block ──

const FOOTNOTE_DEFINITION_START = /^\[\^([^\]]+)\]:[ \t]*(.*)$/;

export const footnoteDefinitionTransformer: MultilineElementTransformer = {
	dependencies: [FootnoteDefinitionNode],
	regExpStart: FOOTNOTE_DEFINITION_START,
	regExpEnd: { regExp: /^(?! {4}|\t|\s*$)/, optional: true },
	handleImportAfterStartMatch({ lines, rootNode, startLineIndex }) {
		const match = FOOTNOTE_DEFINITION_START.exec(lines[startLineIndex] ?? '');
		if (!match) return null;
		const body: string[] = [match[2] ?? ''];
		let i = startLineIndex + 1;
		while (i < lines.length) {
			const line = lines[i] ?? '';
			if (/^(?: {4}|\t)/.test(line)) {
				body.push(line.replace(/^(?: {4}|\t)/, ''));
				i += 1;
				continue;
			}
			if (line.trim() === '' && i + 1 < lines.length && /^(?: {4}|\t)/.test(lines[i + 1] ?? '')) {
				body.push('');
				i += 1;
				continue;
			}
			break;
		}
		rootNode.append($createFootnoteDefinitionNode(match[1], body.join('\n').trimEnd()));
		return [true, i - 1];
	},
	replace: () => false,
	export: (node) => {
		if (!$isFootnoteDefinitionNode(node)) return null;
		const lines = node.getTextContent().split('\n');
		return (
			`[^${node.getLabel()}]: ${lines[0] ?? ''}` +
			lines
				.slice(1)
				.map((line) => `\n    ${line}`)
				.join('')
		);
	},
	type: 'multiline-element'
};

// ── Bare URL → editable LinkCard-style embed ──

/**
 * A standalone bare https URL is rendered by the published pipeline as a
 * LinkCard. Reuse EmbedNode's editable card shell for the editor, with a
 * `bare` marker so export stays a bare URL rather than image syntax.
 */
export const bareUrlTransformer: ElementTransformer = {
	dependencies: [EmbedNode],
	regExp: /^https?:\/\/\S+$/,
	replace: (parentNode, _children, match, isImport) => {
		void isImport;
		const url = match[0];
		parentNode.replace($createEmbedNode(url, url, 'generic', '', false, true));
	},
	export: () => null,
	type: 'element'
};

// ── Table: GFM pipe table ↔ TableNode ──

/** A single pipe-table row (e.g. `| a | b |`) */
const TABLE_ROW_REGEX = /^\s*\|.*\|\s*$/;

/** Parse one pipe-table row into cell texts, handling `\|` escapes */
function parseTableRow(line: string): string[] {
	const content = line.trim().replace(/^\|/, '').replace(/\|$/, '');
	const cells: string[] = [];
	let current = '';
	for (let i = 0; i < content.length; i++) {
		const ch = content[i];
		if (ch === '\\' && content[i + 1] === '|') {
			current += '|';
			i++;
		} else if (ch === '|') {
			cells.push(current.trim());
			current = '';
		} else {
			current += ch;
		}
	}
	cells.push(current.trim());
	return cells;
}

/** Cell → single-line markdown (keeps inline formatting, folds newlines, escapes `|`) */
function tableCellToMarkdown(
	cell: TableCellNode,
	exportChildren: (node: TableCellNode) => string
): string {
	return exportChildren(cell).replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim();
}

/**
 * Cell inline markdown → node spec tree (parsed by the temp editor).
 *
 * Table import takes the custom handleImportAfterStartMatch path and never goes
 * through the inline transformer pipeline; building plain text nodes from cell
 * text would leave bold / inline code / links literal. So the temp editor parses
 * the cell in full and the real editor rebuilds the nodes from the spec tree
 * (node instances cannot be transferred across editors).
 */
function inlineMarkdownToSpecs(markdown: string): SpecNode[] {
	const editor = getNestedTempEditor();
	editor.update(
		() => {
			const root = $getRoot();
			root.clear();
			try {
				$convertFromMarkdownString(
					normalizeMarkdownForImport(markdown),
					NESTED_EDITOR_TRANSFORMERS
				);
				$unescapeImportedText();
			} catch {
				root.clear();
				const p = $createParagraphNode();
				p.append($createTextNode(markdown));
				root.append(p);
			}
		},
		{ discrete: true }
	);
	return editor.getEditorState().read(() => {
		const first = $getRoot().getChildren()[0];
		if (!$isElementNode(first)) return [];
		return first.getChildren().map(specTreeFromNode);
	});
}

/**
 * GFM pipe table transformer.
 *
 * Import: the 0.46 handleImportAfterStartMatch hook starts at the header row and stops
 * at the last consecutive `|` row; the second line must be a `| --- |` divider or the
 * block falls back to plain text, and cell inline syntax is parsed in full by the temp
 * editor.
 * Export: rows and columns walk into a pipe table; cells keep inline formatting through
 * exportChildren, and multiple paragraphs fold into one line.
 * Limitation: alignment (`:---:`) and rowspan/colspan take no part in the round-trip,
 * and the header state is not persisted — GFM pipe syntax needs a divider after row one,
 * so export appends `| --- |`, import reads row one as the header, and TableCellMenu's
 * "toggle header" reverts after save/reload (the text itself is unaffected).
 */
export const tableTransformer: MultilineElementTransformer = {
	dependencies: [TableNode, TableRowNode, TableCellNode],
	regExpStart: TABLE_ROW_REGEX,
	regExpEnd: { regExp: /^(?!\s*\|)/, optional: true },
	handleImportAfterStartMatch({ lines, rootNode, startLineIndex }) {
		// The second line must be the divider row, otherwise this is not a table
		// (return null, letting later transformers try)
		const dividerLine = (lines[startLineIndex + 1] ?? '').trim();
		if (!isTableRowDivider(dividerLine)) return null;

		// Collect the consecutive table rows (header and divider included)
		const rawRows: string[] = [lines[startLineIndex], lines[startLineIndex + 1]];
		let i = startLineIndex + 2;
		while (i < lines.length && TABLE_ROW_REGEX.test(lines[i])) {
			rawRows.push(lines[i]);
			i++;
		}

		const table = $createTableNode();
		rawRows.forEach((line, rowIndex) => {
			if (rowIndex === 1) return; // the separator row yields no data row
			const row = $createTableRowNode();
			for (const text of parseTableRow(line)) {
				const cell = $createTableCellNode(
					rowIndex === 0 ? TableCellHeaderStates.ROW : TableCellHeaderStates.NO_STATUS
				);
				const paragraph = $createParagraphNode();
				if (text) {
					// Inline markdown (bold/italic/inline code/links) parsed in full
					for (const spec of inlineMarkdownToSpecs(text)) {
						paragraph.append(nodeFromSpecTree(spec));
					}
				}
				cell.append(paragraph);
				row.append(cell);
			}
			table.append(row);
		});
		rootNode.append(table);
		// Return the index of the last consumed line
		return [true, i - 1];
	},
	replace: () => {
		// Import is handled by handleImportAfterStartMatch; typed shortcut input never converts tables
		return false;
	},
	export: (node, exportChildren) => {
		if (!$isTableNode(node)) return null;
		const rows = node.getChildren().filter($isTableRowNode);
		if (rows.length === 0) return null;
		const lines: string[] = [];
		rows.forEach((row, rowIndex) => {
			const cells = row.getChildren().filter($isTableCellNode);
			const line = `| ${cells.map((c) => tableCellToMarkdown(c, exportChildren)).join(' | ')} |`;
			lines.push(line);
			if (rowIndex === 0) {
				lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
			}
		});
		return lines.join('\n');
	},
	type: 'multiline-element'
};

// ── Alert: `> [!NOTE] title …` → AlertNode ──

/** A line opening a blockquote alert; the marker itself is parsed in the handler. */
const ALERT_START_REGEX = /^>\s?\[!/;
/** A line that is not part of the blockquote ends the alert. */
const ALERT_END_REGEX = /^(?!>)/;
/** Prefix stripped from every body line before the nested editor parses it. */
const QUOTE_PREFIX_REGEX = /^>\s?/;

/**
 * Internal step of {@link normalizeMarkdownForImport}; not exported.
 *
 * The core CHECK_LIST regex matches `[X]` case-insensitively but compares the state as
 * `match[3] === 'x'`, so an uppercase box silently imports unchecked and the next
 * export rewrites `- [X]` to `- [ ]`; lowercase it on list lines before importing.
 */
function normalizeChecklistMarkers(markdown: string): string {
	// No regex here on purpose: the core's CHECK_LIST shape needs a
	// whitespace class that is awkward to spell in a literal and easy to
	// mangle across tooling layers; plain string ops are exact.
	const lineBreak = String.fromCharCode(10);
	const upper = String.fromCharCode(91) + 'X' + String.fromCharCode(93);
	const lower = String.fromCharCode(91) + 'x' + String.fromCharCode(93);
	return markdown
		.split(lineBreak)
		.map((line) => {
			const trimmed = line.trimStart();
			const hasMarker =
				trimmed.startsWith('- ' + upper) ||
				trimmed.startsWith('* ' + upper) ||
				trimmed.startsWith('+ ' + upper);
			if (!hasMarker) return line;
			const at = line.indexOf(upper);
			if (at === -1) return line;
			return line.slice(0, at) + lower + line.slice(at + upper.length);
		})
		.join(lineBreak);
}

/**
 * normalizeMarkdownForImport normalizes input at every editor import boundary (main
 * editor and the nested temporary editors).
 * CRLF content comes from the FormData transport and line-anchored transformers fail on
 * the trailing `\r` (the image rule's `$` anchor degraded an image to "!"+ link text on
 * reopen — refs-lifecycle e2e). A bare marker line (`- [ ]`, `-`, `#`, `>`) additionally
 * gets one trailing space, which the core CHECK_LIST/QUOTE regexps require, so the parses
 * agree before and after the fix; the space goes before the CRs do.
 * Two guards: lone CRs are promoted to CRLF first, and lines inside ``` / ~~~ fences come
 * back byte-identical, so a fence body that is itself a bare marker (diff fragments, `#`
 * example comments) is never rewritten on open+save.
 */
/**
 * Older editor builds turned tilde fences into paragraphs, and the Markdown
 * exporter then escaped every tilde (`\~\~\~python`). Those drafts otherwise
 * stay stuck as literal text after the tilde transformer ships, so repair the
 * fully-escaped fence lines at the import boundary. Only a line made up solely
 * of escaped tildes (plus an optional info string) is touched, which keeps
 * ordinary escaped tildes in prose intact.
 */
export function repairLegacyEscapedCodeFences(markdown: string): string {
	return markdown
		.split('\n')
		.map((line) =>
			line.replace(
				/^( {0,3})((?:\\~){3,})([\w-]*)([ \t]*)$/,
				(_match: string, indent: string, fence: string, info: string, tail: string) =>
					`${indent}${fence.replaceAll('\\~', '~')}${info}${tail}`
			)
		)
		.join('\n');
}

export function normalizeMarkdownForImport(markdown: string): string {
	const withCrlfEnds = markdown.replace(/\r(?!\n)/g, '\r\n');
	let fence: { char: string; length: number } | null = null;
	const padded = withCrlfEnds
		.split('\n')
		.map((line) => {
			const bare = line.endsWith('\r') ? line.slice(0, -1) : line;
			const opener = /^ {0,3}(`{3,}|~{3,})/.exec(bare);
			if (opener) {
				const marker = opener[1];
				if (!fence) {
					fence = { char: marker[0], length: marker.length };
				} else {
					const rest = bare.slice(opener[0].length).trim();
					if (marker[0] === fence.char && marker.length >= fence.length && rest === '') {
						fence = null;
					}
				}
				return line;
			}
			if (fence) return line;
			return line.replace(
				/^([ \t]*(?:[-*+][ \t]*\[[ xX]?\]|\[[ xX]?\]|[-*+]|\d+\.|#{1,6}|>))\r$/,
				'$1 \r'
			);
		})
		.join('\n');
	return normalizeChecklistMarkers(
		normalizeBlockSyntax(normalizeOuterPipeTables(padded.replace(/\r\n?/g, '\n')))
	);
}

/**
 * Add the optional outer pipes to a GFM table that omits them
 * (`a | b` / `--- | :---:`), so the core table transformer's line contract
 * (header and rows start with `|`) is met without broadening its regex and
 * accidentally treating ordinary prose with `|` as a table.
 */
function normalizeOuterPipeTables(markdown: string): string {
	const lines = markdown.split('\n');
	let fence: { char: string; length: number } | null = null;
	for (let i = 0; i + 1 < lines.length; i += 1) {
		const line = lines[i] ?? '';
		const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (opener) {
			const marker = opener[1];
			if (!fence) fence = { char: marker[0], length: marker.length };
			else if (marker[0] === fence.char && marker.length >= fence.length) fence = null;
			continue;
		}
		if (fence) continue;
		const divider = lines[i + 1] ?? '';
		if (
			line.includes('|') &&
			!line.trimStart().startsWith('|') &&
			/^[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+$/.test(divider)
		) {
			lines[i] = `| ${line.trim()} |`;
			let j = i + 1;
			while (j < lines.length && (lines[j] ?? '').includes('|') && (lines[j] ?? '').trim() !== '') {
				if (!lines[j].trimStart().startsWith('|')) lines[j] = `| ${lines[j].trim()} |`;
				j += 1;
			}
		}
	}
	return lines.join('\n');
}

/**
 * Normalize two CommonMark forms the core Lexical Markdown dialect does not
 * understand by itself:
 *
 * - Setext headings (`Title` + `===` / `---`) → ATX headings.
 * - Top-level 4-space/tab indented code → a fenced code block.
 *
 * Both are still imported by the Lexical Markdown path; this is only a
 * lossless-at-semantic-level source normalization, not a second parser.
 * Fenced code is deliberately left untouched.
 */
function normalizeBlockSyntax(markdown: string): string {
	const lines = markdown.split('\n');
	const out: string[] = [];
	let fence: { char: string; length: number } | null = null;

	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i] ?? '';
		const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (opener) {
			const marker = opener[1];
			if (!fence) {
				fence = { char: marker[0], length: marker.length };
			} else {
				const rest = line.slice(opener[0].length).trim();
				if (marker[0] === fence.char && marker.length >= fence.length && rest === '') {
					fence = null;
				}
			}
			out.push(line);
			continue;
		}
		if (fence) {
			out.push(line);
			continue;
		}

		// Setext heading. A `---` after a blank line is a horizontal rule, not
		// a setext underline, so only convert when the previous line is prose.
		if (/^ {0,3}(?:=+|-+)[ \t]*$/.test(line) && out.length > 0) {
			const previous = out[out.length - 1] ?? '';
			if (
				previous.trim() !== '' &&
				!/^(?: {0,3}(?:[-*+]|\d+\.|>|#)| {0,3}(?:`{3,}|~{3,}))/.test(previous)
			) {
				out[out.length - 1] = `${line.trim()[0] === '=' ? '#' : '##'} ${previous}`;
				continue;
			}
		}

		// Top-level indented code block. The previous-line blank check keeps
		// normal list continuation indentation out of this path.
		if (/^(?: {4}|\t)/.test(line) && (i === 0 || (lines[i - 1] ?? '').trim() === '')) {
			const body: string[] = [];
			let j = i;
			while (j < lines.length) {
				const candidate = lines[j] ?? '';
				if (!/^(?: {4}|\t)/.test(candidate) && candidate.trim() !== '') break;
				body.push(candidate.replace(/^(?: {4}|\t)/, ''));
				j += 1;
			}
			while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();
			if (body.length > 0) {
				out.push('```', ...body, '```');
				i = j - 1;
				continue;
			}
		}

		out.push(line);
	}

	return out.join('\n');
}

/**
 * Counterpart of the core markdown export's safety escaping: the exporter escapes
 * markdown-significant punctuation (`a_b` -> `a\_b`) but the core's plain-text import
 * path never unescapes it, so repeated save/load cycles re-escape the accumulated
 * backslashes (no fixpoint). Mirrors the core's unescapeText rule, and skips code so
 * literal backslashes inside code spans/blocks stay intact.
 */
export function $unescapeImportedText(): void {
	const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');
	for (const node of $getRoot().getAllTextNodes()) {
		// Skip inline code (a text node with the 'code' format bit) and code
		// blocks/code-highlight children: backslash escapes are literal there
		// on the render side, so they must stay literal here too.
		if (node.hasFormat('code')) continue;
		const parent = node.getParent();
		if (parent && (parent.getType() === 'code' || parent.getType() === 'code-highlight')) continue;
		const text = node.getTextContent();
		// Fold control newlines that entered via numeric entities (`&#13;`):
		// the core decodes them AFTER the import boundary, and a CR left in a
		// text node splits the line on the next reopen - a non-fixed round
		// trip. HTML would fold these to spaces anyway.
		const next = unescape(text).replace(/[\r\n]/g, ' ');
		if (next !== text) node.setTextContent(next);
	}
}

/**
 * Transformer subset used by nested editor content: nested editors skip
 * TagNode/AlertNode (no infinite nesting), so alert content parses with the standard
 * transformers; hrTransformer is registered (see NESTED_EDITOR_NODES) so `---`
 * round-trips.
 */
export const NESTED_EDITOR_TRANSFORMERS: Transformer[] = [
	// Custom transformers must come before the core TRANSFORMERS (import tries them in
	// order and the earlier one wins): CHECK_LIST placed after ...TRANSFORMERS gets
	// consumed by UNORDERED_LIST first, which is the same as not fixing it;
	// mermaidTransformer has the same problem with the core CODE transformer, so a
	// ```mermaid block inside container content imports as a plain code block.
	anchorHeadingTransformer,
	CHECK_LIST,
	mermaidTransformer,
	tildeCodeTransformer,
	imageTransformer,
	inlineImageTransformer,
	inlineHtmlTransformer,
	rawHtmlTransformer,
	bareUrlTransformer,
	footnoteDefinitionTransformer,
	tableTransformer,
	...TRANSFORMERS,
	hrTransformer,
	spoilerTransformer,
	mentionTransformer,
	mathInlineTransformer,
	mathParenTransformer,
	mathBlockTransformer,
	mathBlockMultilineTransformer,
	footnoteRefTransformer,
	footnoteInlineTransformer,
	embedTransformer,
	detailsTransformer,
	tabsTransformer,
	gridTransformer,
	unknownDirectiveTransformer
];

// Reused temporary nested editor (headless, no DOM).
// Creating one per export is too expensive, so the module caches a single
// instance.
let nestedTempEditor: LexicalEditor | null = null;

function getNestedTempEditor(): LexicalEditor {
	if (!nestedTempEditor) {
		nestedTempEditor = createEditor({
			namespace: 'markdown-nested-temp',
			nodes: NESTED_EDITOR_NODES,
			theme: EDITOR_THEME,
			onError: (error: Error) => console.error('Nested temp editor error:', error)
		});
	}
	return nestedTempEditor;
}

/** Markdown → alert nested-editor editorState JSON (falls back to a plain-text
 * paragraph when parsing fails) */
export function markdownToAlertJson(markdown: string): string {
	// Always use a fresh editor here: the shared temp editor may have been
	// created before a newly registered node (e.g. TableNode) was available,
	// and a container body must be parsed with the complete nested registry.
	const editor = createEditor({
		namespace: `markdown-nested-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		nodes: NESTED_EDITOR_NODES,
		theme: EDITOR_THEME,
		onError: (error: Error) => console.error('Nested editor error:', error)
	});
	editor.update(
		() => {
			const root = $getRoot();
			root.clear();
			try {
				$convertFromMarkdownString(
					normalizeMarkdownForImport(markdown),
					NESTED_EDITOR_TRANSFORMERS
				);
				$unescapeImportedText();
			} catch {
				root.clear();
				const p = $createParagraphNode();
				p.append($createTextNode(markdown));
				root.append(p);
			}
		},
		{ discrete: true }
	);
	return JSON.stringify(editor.getEditorState().toJSON());
}

/** Alert nested-editor editorState JSON → Markdown (empty string when the JSON is invalid) */
export function alertJsonToMarkdown(json: string): string {
	if (!json?.trim()) return '';
	const editor = getNestedTempEditor();
	try {
		const state = editor.parseEditorState(json);
		let markdown = '';
		state.read(() => {
			markdown = $convertToMarkdownString(NESTED_EDITOR_TRANSFORMERS);
		});
		return markdown;
	} catch {
		return '';
	}
}

/**
 * Alert transformer (multiline block, the blockquote carrier).
 *
 * Import uses handleImportAfterStartMatch: it starts at the marker line and stops at the
 * last consecutive `>` line; the stopping line is not consumed and stays a separate
 * block. The renderer's CommonMark lazy continuation folds it into the quote instead —
 * attribution differs, neither side loses content.
 * The body (with the `> ` prefix stripped) round-trips through nested editor JSON; the
 * title lives in AlertNode.__title and returns to the marker line on export, which
 * writes `> [!type] title` followed by `> `-prefixed lines.
 * Limitation: alerts do not nest — the nested editor does not register this
 * transformer, matching the editor's "no infinite nesting" rule.
 */
export const alertTransformer: MultilineElementTransformer = {
	dependencies: [AlertNode],
	regExpStart: ALERT_START_REGEX,
	regExpEnd: { regExp: ALERT_END_REGEX, optional: true },
	handleImportAfterStartMatch({ lines, rootNode, startLineIndex }) {
		const parsed = parseAlertMarker((lines[startLineIndex] ?? '').replace(QUOTE_PREFIX_REGEX, ''));
		if (!parsed) return null; // unknown marker → the core quote transformer takes it
		const { type } = parsed;
		const title = parsed.rest.trim();
		const bodyLines: string[] = [];
		let i = startLineIndex + 1;
		while (i < lines.length && lines[i].startsWith('>')) {
			bodyLines.push(lines[i].replace(QUOTE_PREFIX_REGEX, ''));
			i++;
		}
		rootNode.append(
			$createAlertNode(type, markdownToAlertJson(bodyLines.join('\n').trim()), title)
		);
		// Return the last consumed line; the terminating line stays in the document.
		return [true, i - 1];
	},
	replace: () => {
		// Import is handled by handleImportAfterStartMatch; typing shortcuts do not
		// create alerts (multi-line blocks need an explicit insert).
		return false;
	},
	export: (node) => {
		if (!$isAlertNode(node)) return null;
		const header = `> [!${node.__alertType.toUpperCase()}]${node.__title ? ` ${node.__title}` : ''}`;
		const inner = alertJsonToMarkdown(node.__jsonContent);
		if (!inner) return header;
		const body = inner
			.split('\n')
			.map((line) => (line ? `> ${line}` : '>'))
			.join('\n');
		return `${header}\n${body}`;
	},
	type: 'multiline-element'
};

// ── Spec-tree transfer helpers (shared by the spec-based transformers) ──

/**
 * Intermediate representation for moving nodes across editors (plain JSON data).
 * Node instances cannot be reused across editors and cannot be created in a read
 * context, so the temp editor only collects a (class, json) spec tree and the real
 * nodes are rebuilt from it inside the target editor's update context.
 */
interface SpecNode {
	klass: typeof LexicalNode;
	json: SerializedLexicalNode;
	children: SpecNode[];
}

function specTreeFromNode(node: LexicalNode): SpecNode {
	return {
		klass: node.constructor as typeof LexicalNode,
		json: node.exportJSON(),
		children: $isElementNode(node) ? node.getChildren().map(specTreeFromNode) : []
	};
}

function nodeFromSpecTree(spec: SpecNode): LexicalNode {
	const clone = spec.klass.importJSON(spec.json);
	if ($isElementNode(clone) && spec.children.length > 0) {
		clone.append(...spec.children.map(nodeFromSpecTree));
	}
	return clone;
}

// ── Sup/Sub: `<sup>x</sup>` / `<sub>x</sub>` ↔ superscript/subscript format ──

/**
 * Superscript/subscript transformer (inline-HTML syntax round-trip).
 *
 * Markdown has no native sup/sub syntax (`~x~` collides with GFM strikethrough),
 * so this uses inline HTML: the render pipeline's remarkRehype
 * (allowDangerousHtml) + rehype-raw already support it, and rehype-sanitize
 * allows sup/sub by default (verified on both the server and client pipelines).
 */
export const superscriptTransformer: TextMatchTransformer = {
	dependencies: [],
	importRegExp: /<sup>(.+?)<\/sup>/,
	regExp: /<sup>(.+?)<\/sup>$/,
	replace: (textNode, match) => {
		// importFoundTextMatchTransformer has already split the textNode at the exact match
		textNode.setTextContent(match[1] ?? '');
		textNode.setFormat('superscript');
	},
	export: (node, _exportChildren, exportFormat) => {
		if (!$isTextNode(node) || !node.hasFormat('superscript')) return null;
		// exportFormat keeps the node's other inline formats (e.g. <sup>**x**</sup>)
		return `<sup>${exportFormat(node, node.getTextContent())}</sup>`;
	},
	trigger: '>',
	type: 'text-match'
};

export const subscriptTransformer: TextMatchTransformer = {
	dependencies: [],
	importRegExp: /<sub>(.+?)<\/sub>/,
	regExp: /<sub>(.+?)<\/sub>$/,
	replace: (textNode, match) => {
		textNode.setTextContent(match[1] ?? '');
		textNode.setFormat('subscript');
	},
	export: (node, _exportChildren, exportFormat) => {
		if (!$isTextNode(node) || !node.hasFormat('subscript')) return null;
		return `<sub>${exportFormat(node, node.getTextContent())}</sub>`;
	},
	trigger: '>',
	type: 'text-match'
};

// ── Mark: `==x==` ↔ highlight format ──
// No custom transformer needed: the core TRANSFORMERS in @lexical/markdown 0.46
// already ship the HIGHLIGHT text format (`==` ↔ highlight) — import, export and
// flanking included; the render side uses remark-mark (micromark attention).

// ── Aggregation ──

/**
 * Full editor transformer list: core syntax + Tag + Alert + HR + Image + Table
 * + Sup/Sub。
 *
 * Ordering rule: custom transformers first (multiline import tries them one by one
 * and text-match export tries them in order, earlier wins), core TRANSFORMERS after.
 */
export const EDITOR_TRANSFORMERS: Transformer[] = [
	anchorHeadingTransformer,
	tagTransformer,
	spoilerTransformer,
	mentionTransformer,
	alertTransformer,
	tildeCodeTransformer,
	hrTransformer,
	imageTransformer,
	inlineImageTransformer,
	inlineHtmlTransformer,
	rawHtmlTransformer,
	bareUrlTransformer,
	footnoteDefinitionTransformer,
	tableTransformer,
	superscriptTransformer,
	subscriptTransformer,
	mathInlineTransformer,
	mathParenTransformer,
	mathBlockTransformer,
	mathBlockMultilineTransformer,
	footnoteRefTransformer,
	footnoteInlineTransformer,
	embedTransformer,
	mermaidTransformer,
	detailsTransformer,
	tabsTransformer,
	gridTransformer,
	unknownDirectiveTransformer,
	// 0.46's core exports CHECK_LIST but leaves it out of TRANSFORMERS — without it
	// `- [ ] x` is consumed by UNORDERED_LIST first and the checkbox degrades to the
	// literal text `[ ]`. It must be tried before UNORDERED_LIST, hence ahead of
	// ...TRANSFORMERS.
	CHECK_LIST,
	...TRANSFORMERS
];

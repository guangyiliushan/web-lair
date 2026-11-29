import {
	TextNode,
	addClassNamesToElement,
	type EditorConfig,
	type NodeKey,
	type SerializedLexicalNode,
	type SerializedTextNode
} from 'lexical';

const ALLOWED_TAGS = ['kbd', 'mark', 'ins', 'del', 'abbr', 'time'] as const;
export type InlineHtmlTag = (typeof ALLOWED_TAGS)[number];

export interface SerializedInlineHtmlNode extends SerializedTextNode {
	type: 'inline-html';
	tag: InlineHtmlTag;
	attrs: string;
}

/**
 * Editable inline HTML from the whitelist (kbd/mark/ins/del/abbr/time).
 *
 * TextNode keeps the content contenteditable and undoable; the tag/attrs are
 * metadata. Only the attributes the render whitelist understands are applied
 * to the DOM (abbr title, time datetime), never arbitrary event handlers.
 */
export class InlineHtmlNode extends TextNode {
	__tag: InlineHtmlTag;
	__attrs: string;

	static getType(): string {
		return 'inline-html';
	}

	static clone(node: InlineHtmlNode): InlineHtmlNode {
		return new InlineHtmlNode(node.__text, node.__tag, node.__attrs, node.__key);
	}

	constructor(text: string, tag: InlineHtmlTag, attrs = '', key?: NodeKey) {
		super(text, key);
		this.__tag = tag;
		this.__attrs = attrs;
	}

	createDOM(config: EditorConfig): HTMLElement {
		void config;
		const dom = document.createElement(this.__tag);
		dom.textContent = this.__text;
		addClassNamesToElement(dom, `rich-editor-inline-${this.__tag}`);
		applySafeAttrs(dom, this.__tag, this.__attrs);
		return dom;
	}

	updateDOM(prev: this, dom: HTMLElement, config: EditorConfig): boolean {
		void config;
		if (prev.__tag !== this.__tag || prev.__attrs !== this.__attrs) return true;
		if (prev.__text !== this.__text) dom.textContent = this.__text;
		return false;
	}

	exportJSON(): SerializedInlineHtmlNode {
		return {
			...super.exportJSON(),
			type: 'inline-html',
			tag: this.__tag,
			attrs: this.__attrs
		};
	}

	static importJSON(serialized: SerializedLexicalNode & Record<string, unknown>): InlineHtmlNode {
		const s = serialized as unknown as SerializedInlineHtmlNode;
		return new InlineHtmlNode(s.text ?? '', s.tag ?? 'kbd', s.attrs ?? '');
	}
}

function applySafeAttrs(dom: HTMLElement, tag: InlineHtmlTag, attrs: string): void {
	if (tag === 'abbr') {
		const title = /\btitle\s*=\s*["']([^"']*)["']/.exec(attrs)?.[1];
		if (title) dom.setAttribute('title', title);
	}
	if (tag === 'time') {
		const datetime = /\bdatetime\s*=\s*["']([^"']*)["']/.exec(attrs)?.[1];
		if (datetime) dom.setAttribute('datetime', datetime);
	}
}

export function $createInlineHtmlNode(
	tag: InlineHtmlTag,
	text: string,
	attrs = ''
): InlineHtmlNode {
	return new InlineHtmlNode(text, tag, attrs);
}

export function $isInlineHtmlNode(node: unknown): node is InlineHtmlNode {
	return node instanceof InlineHtmlNode;
}

export function isInlineHtmlTag(value: string): value is InlineHtmlTag {
	return (ALLOWED_TAGS as readonly string[]).includes(value);
}

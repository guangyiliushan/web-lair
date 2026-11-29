import {
	DecoratorNode,
	type EditorConfig,
	type LexicalEditor,
	type LexicalNode,
	type NodeKey,
	type SerializedLexicalNode
} from 'lexical';

export interface SerializedRawHtmlNode extends SerializedLexicalNode {
	type: 'raw-html';
	html: string;
}

export const RAW_HTML_EDIT_EVENT = 'lexical-raw-html-edit';
export interface RawHtmlEditEventDetail {
	key: string;
}

/**
 * A raw HTML block that stays source-editable instead of executing inside the
 * editor. Publishing still runs the server sanitizer; this node only keeps the
 * author's markup visible and editable.
 */
export class RawHtmlNode extends DecoratorNode<HTMLElement> {
	__html: string;

	constructor(html = '', key?: NodeKey) {
		super(key);
		this.__html = html;
	}

	static getType(): string {
		return 'raw-html';
	}

	static clone(node: RawHtmlNode): RawHtmlNode {
		return new RawHtmlNode(node.__html, node.__key);
	}

	static importJSON(serialized: SerializedLexicalNode & Record<string, unknown>): RawHtmlNode {
		const s = serialized as unknown as SerializedRawHtmlNode;
		return new RawHtmlNode(s.html ?? '');
	}

	exportJSON(): SerializedRawHtmlNode {
		return {
			...super.exportJSON(),
			type: 'raw-html',
			html: this.__html
		};
	}

	getHtml(): string {
		return this.__html;
	}

	setHtml(html: string): void {
		this.getWritable().__html = html;
	}

	getTextContent(): string {
		return this.__html;
	}

	isInline(): boolean {
		return false;
	}

	isKeyboardSelectable(): boolean {
		return true;
	}

	createDOM(_config: EditorConfig, editor: LexicalEditor): HTMLElement {
		const host = document.createElement('div');
		host.className = 'rich-editor-raw-html-host';
		host.contentEditable = 'false';

		const label = document.createElement('div');
		label.className = 'rich-editor-raw-html-label';
		label.textContent = 'HTML';

		const source = document.createElement('pre');
		source.className = 'rich-editor-raw-html-source';
		source.textContent = this.__html;

		const editButton = document.createElement('button');
		editButton.type = 'button';
		editButton.className = 'rich-editor-raw-html-edit';
		editButton.textContent = 'Edit';
		editButton.setAttribute('aria-label', 'Edit raw HTML source');
		editButton.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			host.dispatchEvent(
				new CustomEvent<RawHtmlEditEventDetail>(RAW_HTML_EDIT_EVENT, {
					bubbles: true,
					detail: { key: this.__key }
				})
			);
		});

		host.append(label, source, editButton);
		void editor;
		return host;
	}

	updateDOM(prevNode: RawHtmlNode, dom: HTMLElement): boolean {
		if (prevNode.__html === this.__html) return false;
		const source = dom.querySelector('.rich-editor-raw-html-source');
		if (source) source.textContent = this.__html;
		return false;
	}

	decorate(): null {
		return null;
	}
}

export function $createRawHtmlNode(html: string): RawHtmlNode {
	return new RawHtmlNode(html);
}

export function $isRawHtmlNode(node: LexicalNode | null | undefined): node is RawHtmlNode {
	return node instanceof RawHtmlNode;
}

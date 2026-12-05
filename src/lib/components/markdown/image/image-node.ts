import { DEFAULT_LAYOUT_WIDTH, isPercentImageWidth, parseImageTail } from './tail-attrs';
import {
	DecoratorNode,
	type EditorConfig,
	type LexicalEditor,
	type LexicalNode,
	type NodeKey,
	type SerializedLexicalNode
} from 'lexical';

export const IMAGE_EDIT_EVENT = 'lexical-image-edit';
export interface ImageEditEventDetail {
	key: string;
}

export interface SerializedImageNode extends SerializedLexicalNode {
	type: 'image';
	src: string;
	alt: string;
	title?: string;
	/** Raw tail-attribute text inside `{…}` (spec 2 #7); absent on old documents. */
	tailAttrs?: string;
	/** Inline image inside a paragraph/list item rather than a block figure. */
	inline?: boolean;
}

/**
 * Block-level image node (WYSIWYG).
 *
 * Follows HorizontalRuleNode's pure-DOM DecoratorNode pattern: createDOM builds the
 * figure > img directly, no Svelte decorator needed. isKeyboardSelectable lets the
 * node be selected with the arrow keys and deleted with Backspace/Delete.
 *
 * Markdown round-trip belongs to imageTransformer (markdown-transformers.ts):
 * `![alt](src)` ↔ ImageNode。
 */
export class ImageNode extends DecoratorNode<HTMLElement> {
	__src: string;
	__alt: string;
	/**
	 * Raw tail-attribute text inside `{…}` (spec 2 #7), carried verbatim so an
	 * edit can never drop attributes this version does not understand yet
	 * (width/height are parsed out for the WYSIWYG rendering).
	 */
	__tailAttrs: string;
	__inline: boolean;
	__title: string;

	constructor(src = '', alt = '', tailAttrs = '', key?: NodeKey, inline = false, title = '') {
		super(key);
		this.__src = src;
		this.__alt = alt;
		this.__tailAttrs = tailAttrs;
		this.__inline = inline;
		this.__title = title;
	}

	static getType(): string {
		return 'image';
	}

	static clone(node: ImageNode): ImageNode {
		return new ImageNode(
			node.__src,
			node.__alt,
			node.__tailAttrs,
			node.__key,
			node.__inline,
			node.__title
		);
	}

	static importJSON(serialized: SerializedLexicalNode & Record<string, unknown>): ImageNode {
		const s = serialized as unknown as SerializedImageNode;
		return new ImageNode(
			s.src ?? '',
			s.alt ?? '',
			s.tailAttrs ?? '',
			undefined,
			s.inline === true,
			s.title ?? ''
		);
	}

	exportJSON(): SerializedImageNode {
		return {
			...super.exportJSON(),
			type: 'image',
			src: this.__src,
			alt: this.__alt,
			title: this.__title,
			tailAttrs: this.__tailAttrs,
			inline: this.__inline
		};
	}

	// ── DOM ──
	createDOM(config: EditorConfig, editor: LexicalEditor): HTMLElement {
		void config;
		void editor;
		const host = document.createElement(this.__inline ? 'span' : 'figure');
		host.className = this.__inline
			? 'rich-editor-image rich-editor-image-inline'
			: 'rich-editor-image';
		host.contentEditable = 'false';
		host.appendChild(this.buildImage());
		if (!this.__inline) applyTailLayout(host, this.__tailAttrs);

		const editButton = document.createElement('button');
		editButton.type = 'button';
		editButton.className = 'rich-editor-image-edit';
		editButton.textContent = 'Edit';
		editButton.setAttribute('aria-label', 'Edit image');
		editButton.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			host.dispatchEvent(
				new CustomEvent<ImageEditEventDetail>(IMAGE_EDIT_EVENT, {
					bubbles: true,
					detail: { key: this.__key }
				})
			);
		});
		host.appendChild(editButton);
		return host;
	}

	updateDOM(prevNode: ImageNode, dom: HTMLElement, config: EditorConfig): boolean {
		void config;
		if (prevNode.__inline !== this.__inline) return true;
		if (
			prevNode.__src === this.__src &&
			prevNode.__alt === this.__alt &&
			prevNode.__title === this.__title &&
			prevNode.__tailAttrs === this.__tailAttrs
		) {
			return false;
		}
		const img = dom.querySelector('img');
		if (img) {
			img.setAttribute('src', this.__src);
			img.setAttribute('alt', this.__alt);
			if (this.__title) img.setAttribute('title', this.__title);
			else img.removeAttribute('title');
			applyTailSize(img, this.__tailAttrs);
			if (!this.__inline) applyTailLayout(dom, this.__tailAttrs);
			return false;
		}
		return true;
	}

	// ── Decorator ──
	// Pure DOM mode: decorate returns no component (the base class returns null);
	// createDOM renders the content
	decorate(): null {
		return null;
	}

	// ── Behaviour ──
	isInline(): boolean {
		return this.__inline;
	}

	isInlineImage(): boolean {
		return this.__inline;
	}

	getTailAttrs(): string {
		return this.__tailAttrs;
	}

	setTailAttrs(tailAttrs: string): void {
		this.getWritable().__tailAttrs = tailAttrs;
	}

	isKeyboardSelectable(): boolean {
		return true;
	}

	getTextContent(): string {
		return '';
	}

	// ── Data write-back ──
	setSrc(src: string): void {
		const writable = this.getWritable();
		writable.__src = src;
	}

	setAlt(alt: string): void {
		const writable = this.getWritable();
		writable.__alt = alt;
	}

	setTitle(title: string): void {
		const writable = this.getWritable();
		writable.__title = title;
	}

	getSrc(): string {
		return this.__src;
	}

	getAlt(): string {
		return this.__alt;
	}

	getTitle(): string {
		return this.__title;
	}

	private buildImage(): HTMLImageElement {
		const img = document.createElement('img');
		img.src = this.__src;
		img.alt = this.__alt;
		if (this.__title) img.title = this.__title;
		img.loading = 'lazy';
		img.draggable = false;
		applyTailSize(img, this.__tailAttrs);
		return img;
	}
}

export function $createImageNode(
	src = '',
	alt = '',
	tailAttrs = '',
	inline = false,
	title = ''
): ImageNode {
	return new ImageNode(src, alt, tailAttrs, undefined, inline, title);
}

export function $isImageNode(node: LexicalNode | null | undefined): node is ImageNode {
	return node instanceof ImageNode;
}

/** Applies the size keys of a raw tail-attribute string to an editor img. */
function applyTailSize(img: HTMLImageElement, tailAttrs: string): void {
	const tail = parseImageTail(tailAttrs);
	// A preset percent width belongs to the figure's layout contract, not to the
	// img `width` attribute (which only accepts pixels).
	if (tail.width && !isPercentImageWidth(tail.width)) img.setAttribute('width', tail.width);
	else img.removeAttribute('width');
	if (tail.height) img.setAttribute('height', tail.height);
	else img.removeAttribute('height');
}

/**
 * Mirrors the tail layout keys onto the editor figure. layout.css floats the
 * `data-layout` host so it paints exactly like the published img.
 */
function applyTailLayout(host: HTMLElement, tailAttrs: string): void {
	const tail = parseImageTail(tailAttrs);
	if (!tail.layout) {
		delete host.dataset.layout;
		delete host.dataset.width;
		return;
	}
	host.dataset.layout = tail.layout;
	host.dataset.width =
		tail.width && isPercentImageWidth(tail.width) ? tail.width : DEFAULT_LAYOUT_WIDTH;
}

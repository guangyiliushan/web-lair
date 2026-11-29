import { HeadingNode, type HeadingTagType, type SerializedHeadingNode } from '@lexical/rich-text';
import type { EditorConfig, NodeKey, SerializedLexicalNode } from 'lexical';

export interface SerializedAnchorHeadingNode extends SerializedHeadingNode {
	type: 'anchor-heading';
	anchorId?: string;
}

/**
 * HeadingNode with the optional explicit anchor id used by `## Title {#id}`.
 * The id is metadata; the visible heading text no longer contains the marker.
 */
export class AnchorHeadingNode extends HeadingNode {
	__anchorId: string;

	static getType(): string {
		return 'anchor-heading';
	}

	static clone(node: AnchorHeadingNode): AnchorHeadingNode {
		return new AnchorHeadingNode(node.__tag, node.__anchorId, node.__key);
	}

	constructor(tag: HeadingTagType = 'h1', anchorId = '', key?: NodeKey) {
		super(tag, key);
		this.__anchorId = anchorId;
	}

	createDOM(config: EditorConfig): HTMLElement {
		const dom = super.createDOM(config);
		if (this.__anchorId) dom.id = this.__anchorId;
		return dom;
	}

	updateDOM(prev: this, dom: HTMLElement, config: EditorConfig): boolean {
		const recreate = super.updateDOM(prev, dom, config);
		if (recreate) return true;
		if (prev.__anchorId !== this.__anchorId) {
			if (this.__anchorId) dom.id = this.__anchorId;
			else dom.removeAttribute('id');
		}
		return false;
	}

	getAnchorId(): string {
		return this.__anchorId;
	}

	setAnchorId(anchorId: string): this {
		const self = this.getWritable();
		self.__anchorId = anchorId;
		return self;
	}

	exportJSON(): SerializedAnchorHeadingNode {
		return {
			...super.exportJSON(),
			type: 'anchor-heading',
			anchorId: this.__anchorId
		};
	}

	static importJSON(
		serialized: SerializedLexicalNode & Record<string, unknown>
	): AnchorHeadingNode {
		const s = serialized as unknown as SerializedAnchorHeadingNode;
		return new AnchorHeadingNode(s.tag ?? 'h1', s.anchorId ?? '');
	}
}

export function $createAnchorHeadingNode(tag: HeadingTagType, anchorId = ''): AnchorHeadingNode {
	return new AnchorHeadingNode(tag, anchorId);
}

export function $isAnchorHeadingNode(node: unknown): node is AnchorHeadingNode {
	return node instanceof AnchorHeadingNode;
}

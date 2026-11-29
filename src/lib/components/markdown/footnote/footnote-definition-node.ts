import {
	$createTextNode,
	$parseSerializedNode,
	ParagraphNode,
	type DOMConversionMap,
	type EditorConfig,
	type NodeKey,
	type SerializedLexicalNode,
	type SerializedParagraphNode
} from 'lexical';

export interface SerializedFootnoteDefinitionNode extends SerializedParagraphNode {
	type: 'footnote-definition';
	label: string;
}

/**
 * A GFM footnote definition (`[^label]: text`) as an editable block.
 *
 * It is a ParagraphNode subclass so the definition body keeps normal inline
 * editing (selection, formats, undo) instead of being a read-only preview.
 * The label is metadata rendered by CSS; export puts the original marker back.
 */
export class FootnoteDefinitionNode extends ParagraphNode {
	__label: string;

	static getType(): string {
		return 'footnote-definition';
	}

	static clone(node: FootnoteDefinitionNode): FootnoteDefinitionNode {
		return new FootnoteDefinitionNode(node.__label, node.__key);
	}

	constructor(label: string, key?: NodeKey) {
		super(key);
		this.__label = label;
	}

	static importDOM(): DOMConversionMap | null {
		return {
			div: (node) => {
				const element = node as HTMLElement;
				if (!element.classList.contains('rich-editor-footnote-definition')) return null;
				return {
					conversion: (domNode) => {
						const el = domNode as HTMLElement;
						return {
							node: $createFootnoteDefinitionNode(
								el.getAttribute('data-footnote-label') ?? '',
								el.textContent ?? ''
							)
						};
					},
					priority: 0
				};
			}
		};
	}

	createDOM(config: EditorConfig): HTMLElement {
		const dom = super.createDOM(config);
		dom.classList.add('rich-editor-footnote-definition');
		dom.setAttribute('data-footnote-label', this.__label);
		return dom;
	}

	updateDOM(prevNode: this, dom: HTMLElement, config: EditorConfig): boolean {
		const updated = super.updateDOM(prevNode, dom, config);
		dom.classList.add('rich-editor-footnote-definition');
		dom.setAttribute('data-footnote-label', this.__label);
		return updated;
	}

	getLabel(): string {
		return this.__label;
	}

	setLabel(label: string): void {
		this.getWritable().__label = label;
	}

	exportJSON(): SerializedFootnoteDefinitionNode {
		return {
			...super.exportJSON(),
			type: 'footnote-definition',
			label: this.__label
		};
	}

	static importJSON(
		serialized: SerializedLexicalNode & Record<string, unknown>
	): FootnoteDefinitionNode {
		const s = serialized as unknown as SerializedFootnoteDefinitionNode;
		const node = new FootnoteDefinitionNode(s.label ?? '');
		node.setFormat(s.format ?? '');
		node.setIndent(s.indent ?? 0);
		node.setDirection(s.direction ?? null);
		for (const child of s.children ?? []) {
			node.append($parseSerializedNode(child as SerializedLexicalNode));
		}
		return node;
	}
}

export function $createFootnoteDefinitionNode(label: string, text = ''): FootnoteDefinitionNode {
	const node = new FootnoteDefinitionNode(label);
	if (text) node.append($createTextNode(text));
	return node;
}

export function $isFootnoteDefinitionNode(node: unknown): node is FootnoteDefinitionNode {
	return node instanceof FootnoteDefinitionNode;
}

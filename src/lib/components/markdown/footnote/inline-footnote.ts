import type {
	FootnoteDefinition,
	FootnoteReference,
	Literal,
	Paragraph,
	PhrasingContent,
	Root
} from 'mdast';
import type { Plugin, Processor } from 'unified';
import type {} from 'remark-parse'; // unified.Data augmentation for the extension arrays
import type {
	Code,
	Effects,
	Extension as MicromarkExtension,
	State,
	Token,
	TokenizeContext,
	Tokenizer
} from 'micromark-util-types';
import { codes } from 'micromark-util-symbol';

/**
 * Pandoc-style inline footnotes `^[text]` (spec 2 #3).
 *
 * A micromark text construct, not a post-parse regex: CommonMark consumes
 * `\^` while parsing, so by the time a remark transformer sees text, an
 * escaped caret and a literal one are indistinguishable. Registering at `^`
 * makes the escape mechanism win for `\^[x]` for free, and keeps the syntax
 * out of code spans, math and link destinations by construction.
 *
 * Rules: the `[` must follow the caret immediately; the closer is the first
 * unescaped `]` at nesting depth 0 on the same line; `[...]` pairs nest and
 * `\]`/`\\` are escapes; a line ending, `^[]`, or no closer rewinds to a
 * literal caret (spec 5: never swallow content). The token carries no text
 * children -- `fromMarkdown` slices the raw source into `value`, and the
 * remark transformer re-parses it as inline markdown (bold, links, nested
 * inline footnotes).
 */
declare module 'micromark-util-types' {
	interface TokenTypeMap {
		footnoteInline: Token;
		footnoteInlineMarker: Token;
		footnoteInlineData: Token;
	}
}

/** mdast node produced by the micromark token; `value` is the raw source body. */
export interface InlineFootnote extends Literal {
	type: 'inlineFootnote';
}

declare module 'mdast' {
	interface PhrasingContentMap {
		inlineFootnote: InlineFootnote;
	}

	// RootContentMap is what makes the node part of mdast's `Nodes` union
	// (and therefore assignable to Parent.children during transforms).
	interface RootContentMap {
		inlineFootnote: InlineFootnote;
	}
}

/**
 * Tokenizer for `^[...]`. `footnoteInlineData` is entered lazily so a failed
 * attempt never leaves an empty data token behind (micromark asserts data
 * tokens are non-empty); micromark rewinds every `nok` to the caret.
 */
function tokenizeInlineFootnote(
	this: TokenizeContext,
	effects: Effects,
	ok: State,
	nok: State
): State {
	let dataOpen = false;
	let depth = 0;

	function openData(): void {
		if (dataOpen) return;
		dataOpen = true;
		effects.enter('footnoteInlineData');
	}

	return function start(code: Code): State | undefined {
		if (code !== codes.caret) return nok(code);
		effects.enter('footnoteInline');
		effects.enter('footnoteInlineMarker');
		effects.consume(code);
		return afterCaret;
	};

	function afterCaret(code: Code): State | undefined {
		if (code !== codes.leftSquareBracket) return nok(code);
		effects.consume(code);
		effects.exit('footnoteInlineMarker');
		return inside;
	}

	function inside(code: Code): State | undefined {
		if (code === codes.eof || code === codes.carriageReturn || code === codes.lineFeed) {
			// No closer on this line: fall back to a literal `^` and let the rest
			// of the line tokenize normally. The newline is the boundary because
			// inline footnotes are single-line.
			return nok(code);
		}
		if (code === codes.backslash) {
			openData();
			effects.consume(code);
			return escaped;
		}
		if (code === codes.leftSquareBracket) {
			openData();
			depth += 1;
			effects.consume(code);
			return inside;
		}
		if (code === codes.rightSquareBracket) {
			if (depth > 0) {
				depth -= 1;
				openData();
				effects.consume(code);
				return inside;
			}
			// `^[]` is empty: not a footnote, fall back to literals.
			if (!dataOpen) return nok(code);
			effects.exit('footnoteInlineData');
			effects.enter('footnoteInlineMarker');
			effects.consume(code);
			effects.exit('footnoteInlineMarker');
			return afterClose;
		}
		openData();
		effects.consume(code);
		return inside;
	}

	/** Consume the escaped character as data; a backslash before EOL is not a construct. */
	function escaped(code: Code): State | undefined {
		if (code === codes.eof || code === codes.carriageReturn || code === codes.lineFeed) {
			return nok(code);
		}
		effects.consume(code);
		return inside;
	}

	function afterClose(code: Code): State | undefined {
		effects.exit('footnoteInline');
		return ok(code);
	}
}

/** micromark extension for the `^` text construct. */
function inlineFootnoteSyntax(): MicromarkExtension {
	return {
		// the construct must be an object: micromark calls construct.tokenize
		text: { [codes.caret]: [{ tokenize: tokenizeInlineFootnote as unknown as Tokenizer }] }
	};
}

/**
 * Minimal structural views of `mdast-util-from-markdown`'s compile context.
 * The package is only a transitive dependency here, so its types are not
 * importable; these shapes match what the handlers touch.
 */
interface FromMarkdownEnterContext {
	enter(node: object, token: Token): void;
}

interface FromMarkdownExitContext {
	stack: unknown[];
	exit(token: Token): void;
	sliceSerialize(token: Token, expandTabs?: boolean): string;
}

/** mdast-util-from-markdown extension: build the `inlineFootnote` literal. */
function inlineFootnoteFromMarkdown() {
	return {
		enter: {
			footnoteInline(this: FromMarkdownEnterContext, token: Token) {
				this.enter({ type: 'inlineFootnote', value: '' }, token);
			}
		},
		exit: {
			footnoteInline(this: FromMarkdownExitContext, token: Token) {
				const node = this.stack[this.stack.length - 1] as { value?: string } | undefined;
				if (!node) return;
				const raw = this.sliceSerialize(token);
				// Raw source: escapes are preserved so the transformer's re-parse
				// decodes them with the same CommonMark rules (spec 4.4).
				node.value = raw.startsWith('^[') && raw.endsWith(']') ? raw.slice(2, -1) : raw;
				this.exit(token);
			}
		}
	};
}

/** Maximum nesting of inline footnotes inside inline footnote definitions. */
const MAX_DEPTH = 8;

interface TransformState {
	processor: Processor<Root>;
	/** Existing footnote identifiers (uppercased, mirroring mdast-util-to-hast). */
	used: Set<string>;
	counter: number;
}

/** Uppercase identifier form used by mdast-util-to-hast and GFM footnote matching. */
function identifierKey(identifier: string): string {
	return identifier.trim().toUpperCase();
}

/**
 * Structural view of an mdast node.
 *
 * The project registers `spoiler`/`mark` in `PhrasingContentMap` only, so
 * mdast's own `Nodes` union (`Root | RootContent`) does not include them. A
 * structural shape keeps this walk honest without re-declaring the union.
 */
interface NodeLike {
	type: string;
	identifier?: string;
	value?: unknown;
	children?: unknown[];
}

function asNodeLike(node: unknown): NodeLike | null {
	if (!node || typeof node !== 'object') return null;
	return node as NodeLike;
}

function collectIdentifiers(node: unknown, used: Set<string>): void {
	const candidate = asNodeLike(node);
	if (!candidate) return;
	if (
		(candidate.type === 'footnoteDefinition' || candidate.type === 'footnoteReference') &&
		typeof candidate.identifier === 'string'
	) {
		used.add(identifierKey(candidate.identifier));
	}
	if (Array.isArray(candidate.children)) {
		for (const child of candidate.children) collectIdentifiers(child, used);
	}
}

/**
 * Allocate `inline-1`, `inline-2`, … skipping any label already used by a GFM
 * reference or definition so the two systems cannot collide.
 */
function allocateLabel(state: TransformState): string {
	let label: string;
	do {
		state.counter += 1;
		label = `inline-${state.counter}`;
	} while (state.used.has(identifierKey(label)));
	state.used.add(identifierKey(label));
	return label;
}

/**
 * Flatten a parsed footnote body to phrasing content. Footnote bodies are
 * single-line by construction, so this is normally the children of one
 * paragraph; block-ish shapes (a leading `#`, for instance) still contribute
 * their inline text rather than being dropped.
 */
function phrasingFrom(nodes: readonly unknown[]): PhrasingContent[] {
	const result: PhrasingContent[] = [];
	for (const raw of nodes) {
		const node = asNodeLike(raw);
		if (!node) continue;
		const children = Array.isArray(node.children) ? node.children : [];
		switch (node.type) {
			case 'paragraph':
			case 'heading':
				result.push(...(children as PhrasingContent[]));
				break;
			case 'blockquote':
				result.push(...phrasingFrom(children));
				break;
			case 'list':
				for (const item of children) {
					const itemNode = asNodeLike(item);
					result.push(...phrasingFrom(itemNode?.children ?? []));
				}
				break;
			case 'table':
				for (const row of children) {
					const rowNode = asNodeLike(row);
					for (const cell of rowNode?.children ?? []) {
						const cellNode = asNodeLike(cell);
						result.push(...phrasingFrom(cellNode?.children ?? []));
					}
				}
				break;
			case 'yaml':
				break;
			default:
				if (typeof node.value === 'string') {
					result.push({ type: 'text', value: node.value });
				} else {
					result.push(...(children as PhrasingContent[]));
				}
		}
	}
	return result;
}

/**
 * Convert one `inlineFootnote` to a `footnoteReference` plus a
 * `footnoteDefinition` appended to the root. Labels are allocated in document
 * order, so mdast-util-to-hast numbers references (GFM included) purely by
 * first-reference order; this module never numbers anything itself.
 */
function convertInlineFootnote(
	node: InlineFootnote,
	depth: number,
	root: Root,
	state: TransformState
): PhrasingContent {
	if (depth >= MAX_DEPTH) {
		return { type: 'text', value: `^[${node.value}]` };
	}
	const parsed = state.processor.parse(node.value);
	// Identifiers introduced by the body take part in collision checks too.
	collectIdentifiers(parsed, state.used);
	const children = phrasingFrom(parsed.children);
	const label = allocateLabel(state);
	const identifier = label;
	const reference: FootnoteReference = { type: 'footnoteReference', identifier, label };
	const paragraph: Paragraph = { type: 'paragraph', children };
	const definition: FootnoteDefinition = {
		type: 'footnoteDefinition',
		identifier,
		label,
		children: [paragraph]
	};
	// Definitions trail the document in reference order; to-hast renders the
	// footer in reference order regardless, so GFM and inline notes interleave.
	root.children.push(definition);
	// Nested inline footnotes in the body recurse (bounded by MAX_DEPTH).
	transformContainer(paragraph, depth + 1, root, state);
	return reference;
}

/** Depth-first walk; replacements stay in place, definitions append to the root. */
function transformContainer(
	container: { children: unknown[] },
	depth: number,
	root: Root,
	state: TransformState
): void {
	const children = container.children;
	// Snapshot: converting a node appends definitions to the root, and those
	// must not be visited again by this loop.
	const original = [...children];
	for (let index = 0; index < original.length; index += 1) {
		const child = asNodeLike(original[index]);
		if (!child) continue;
		if (child.type === 'inlineFootnote') {
			children[index] = convertInlineFootnote(child as InlineFootnote, depth, root, state);
		} else if (Array.isArray(child.children)) {
			transformContainer({ children: child.children }, depth, root, state);
		}
	}
}

/**
 * remark plugin: `^[text]` inline footnotes (spec 2 #3, pandoc compatible).
 *
 * Registers the micromark syntax and the mdast compile extension, then
 * rewrites every parsed `inlineFootnote` into a standard footnote reference
 * with an appended definition. It shares GFM's numbering because it uses the
 * same mdast nodes: references stay where they were written and
 * mdast-util-to-hast numbers by first reference.
 */
export const remarkInlineFootnote: Plugin<[], Root> = function () {
	const data = this.data();
	data.micromarkExtensions = [...(data.micromarkExtensions ?? []), inlineFootnoteSyntax()];
	data.fromMarkdownExtensions = [
		...(data.fromMarkdownExtensions ?? []),
		inlineFootnoteFromMarkdown()
	];

	const processor = this as unknown as Processor<Root>;
	return function (tree: Root) {
		const state: TransformState = { processor, used: new Set(), counter: 0 };
		collectIdentifiers(tree, state.used);
		transformContainer(tree, 0, tree, state);
	};
};

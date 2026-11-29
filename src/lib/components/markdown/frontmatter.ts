/**
 * Document front-matter parsing and validation (spec 0, spec 10).
 *
 * Client-safe: pure functions, no node built-ins, no `$lib/server` imports.
 *
 * The block is deliberately not a YAML implementation. It accepts the shapes
 * the spec uses and rejects everything else with a readable, line-numbered
 * error while still stripping the block: a malformed front-matter line must
 * never leak YAML into the rendered body (spec 5).
 *
 *   ---
 *   # comment
 *   syntax: l2
 *   spec: 1
 *   tags: [a, "b, c", 3, true, null]
 *   aliases:
 *     - one
 *     - two
 *   ---
 *
 * An opening `---` without a closing `---`/`...` line is *not* front matter:
 * a leading thematic break is content and must not be swallowed (spec 5).
 */

import { m } from '$lib/paraglide/messages';

/** Negotiable rendering level declared by the document. */
export type FrontMatterSyntax = 'l0' | 'l1' | 'l2';

export type FrontMatterValue = string | number | boolean | null | FrontMatterValue[];

export interface FrontMatterError {
	/** 1-based line number in the original source. */
	line: number;
	key?: string;
	message: string;
}

export type FrontMatterNoticeCode =
	'syntax-unsupported' | 'syntax-invalid' | 'duplicate-key' | 'malformed-line';

export interface FrontMatterNotice {
	code: FrontMatterNoticeCode;
	message: string;
}

export interface FrontMatterResult {
	present: boolean;
	/** Source with the front-matter block removed; the original source when absent. */
	body: string;
	data: Record<string, FrontMatterValue>;
	errors: FrontMatterError[];
	notices: FrontMatterNotice[];
}

export interface ParseFrontMatterOptions {
	/** Highest level the renderer supports; a declared higher level yields a notice. */
	maxSyntax?: FrontMatterSyntax;
}

interface SourceLine {
	/** Line content without its terminator. */
	text: string;
	start: number;
	end: number;
	/** Offset just past the terminator (or `end` at EOF). */
	next: number;
}

const OPENING = /^---[ \t]*$/;
const CLOSING = /^(?:---|\.\.\.)[ \t]*$/;
const BLANK = /^[ \t]*$/;
const COMMENT = /^[ \t]*#/;
const KEY_VALUE = /^([^\s:#[\]{},]+)\s*:\s*(.*)$/;
const BLOCK_ITEM = /^[ \t]+-[ \t]*(.*)$/;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const LEVELS: Record<FrontMatterSyntax, number> = { l0: 0, l1: 1, l2: 2 };

function scanLines(source: string): SourceLine[] {
	const lines: SourceLine[] = [];
	let start = 0;
	for (;;) {
		let end = start;
		while (end < source.length && source[end] !== '\n' && source[end] !== '\r') end += 1;
		let next = end;
		if (end < source.length) {
			next = source[end] === '\r' && source[end + 1] === '\n' ? end + 2 : end + 1;
		}
		lines.push({ text: source.slice(start, end), start, end, next });
		if (end >= source.length) break;
		start = next;
	}
	return lines;
}

type ScalarResult = { ok: true; value: FrontMatterValue } | { ok: false; reason: string };

function parseDoubleQuoted(text: string): ScalarResult {
	let value = '';
	let index = 1;
	while (index < text.length) {
		const character = text[index];
		if (character === '"') {
			if (index !== text.length - 1)
				return { ok: false, reason: 'unexpected text after closing quote' };
			return { ok: true, value };
		}
		if (character === '\\') {
			const next = text[index + 1];
			if (next === undefined) return { ok: false, reason: 'unterminated escape' };
			if (next === '"') value += '"';
			else if (next === '\\') value += '\\';
			else if (next === 'n') value += '\n';
			else if (next === 't') value += '\t';
			else if (next === 'r') value += '\r';
			else return { ok: false, reason: `unsupported escape \\${next}` };
			index += 2;
			continue;
		}
		value += character;
		index += 1;
	}
	return { ok: false, reason: 'unterminated string' };
}

function parseSingleQuoted(text: string): ScalarResult {
	let value = '';
	let index = 1;
	while (index < text.length) {
		if (text[index] === "'") {
			if (text[index + 1] === "'") {
				value += "'";
				index += 2;
				continue;
			}
			if (index !== text.length - 1)
				return { ok: false, reason: 'unexpected text after closing quote' };
			return { ok: true, value };
		}
		value += text[index];
		index += 1;
	}
	return { ok: false, reason: 'unterminated string' };
}

/** Split a flow sequence body on commas that are outside quotes and nested brackets. */
function splitFlowItems(
	inner: string
): { ok: true; items: string[] } | { ok: false; reason: string } {
	const items: string[] = [];
	let current = '';
	let quote: '"' | "'" | null = null;
	let depth = 0;
	for (let index = 0; index < inner.length; index += 1) {
		const character = inner[index];
		if (quote) {
			current += character;
			if (quote === '"' && character === '\\') {
				if (index + 1 >= inner.length) return { ok: false, reason: 'unterminated escape' };
				current += inner[index + 1];
				index += 1;
			} else if (character === quote) {
				if (quote === "'" && inner[index + 1] === "'") {
					current += inner[index + 1];
					index += 1;
				} else {
					quote = null;
				}
			}
			continue;
		}
		if (character === '"' || character === "'") {
			quote = character;
			current += character;
			continue;
		}
		if (character === '[') {
			depth += 1;
			current += character;
			continue;
		}
		if (character === ']') {
			if (depth === 0) return { ok: false, reason: 'unbalanced flow sequence' };
			depth -= 1;
			current += character;
			continue;
		}
		if (character === ',' && depth === 0) {
			if (current.trim() === '') return { ok: false, reason: 'empty flow sequence item' };
			items.push(current.trim());
			current = '';
			continue;
		}
		current += character;
	}
	if (quote) return { ok: false, reason: 'unterminated string' };
	if (depth !== 0) return { ok: false, reason: 'unbalanced flow sequence' };
	if (current.trim() !== '') items.push(current.trim());
	return { ok: true, items };
}

function parseScalar(raw: string): ScalarResult {
	const text = raw.trim();
	if (text === '') return { ok: true, value: null };
	const first = text[0];
	if (first === '"') return parseDoubleQuoted(text);
	if (first === "'") return parseSingleQuoted(text);
	if (text === 'true') return { ok: true, value: true };
	if (text === 'false') return { ok: true, value: false };
	if (text === 'null' || text === '~') return { ok: true, value: null };
	if (NUMBER.test(text)) return { ok: true, value: Number(text) };
	if (first === '{') return { ok: false, reason: 'mapping values are not supported' };
	if (first === '[') {
		if (!text.endsWith(']')) return { ok: false, reason: 'unterminated flow sequence' };
		const split = splitFlowItems(text.slice(1, -1));
		if (!split.ok) return split;
		const values: FrontMatterValue[] = [];
		for (const item of split.items) {
			const parsed = parseScalar(item);
			if (!parsed.ok) return parsed;
			values.push(parsed.value);
		}
		return { ok: true, value: values };
	}
	return { ok: true, value: text };
}

function describeValue(value: FrontMatterValue): string {
	const json = JSON.stringify(value);
	return json === undefined ? String(value) : json;
}

function isSyntax(value: FrontMatterValue): value is FrontMatterSyntax {
	return value === 'l0' || value === 'l1' || value === 'l2';
}

/**
 * Parse and validate a leading front-matter block.
 *
 * `present` is true only when the first line is exactly `---` and a closing
 * `---`/`...` line exists. The block is always stripped when present, even
 * with malformed lines; errors and notices say why.
 */
export function parseFrontMatter(
	source: string,
	options?: ParseFrontMatterOptions
): FrontMatterResult {
	const absent: FrontMatterResult = {
		present: false,
		body: source,
		data: {},
		errors: [],
		notices: []
	};

	// A BOM is an encoding artefact, not content: tolerate it only for block
	// detection. When absent, the caller still gets the source verbatim.
	const hasBom = source.charCodeAt(0) === 0xfeff;
	const text = hasBom ? source.slice(1) : source;
	const lines = scanLines(text);
	if (!OPENING.test(lines[0].text)) return absent;

	let closingIndex = -1;
	for (let index = 1; index < lines.length; index += 1) {
		if (CLOSING.test(lines[index].text)) {
			closingIndex = index;
			break;
		}
	}
	// No closer: the leading `---` is a thematic break and stays content.
	if (closingIndex === -1) return absent;

	const body = text.slice(lines[closingIndex].next);
	const data: Record<string, FrontMatterValue> = {};
	const errors: FrontMatterError[] = [];
	const notices: FrontMatterNotice[] = [];
	const keyLines = new Map<string, number>();
	let pendingListKey: string | null = null;

	const malformed = (line: number, key: string | undefined, reason: string): void => {
		const detail = key ? ` for "${key}"` : '';
		const message = `Malformed front matter at line ${line}${detail}: ${reason}`;
		errors.push({ line, key, message });
		// The notice is user-facing and localized; the error keeps the full
		// English diagnostic (including the key) for logs and tests.
		notices.push({
			code: 'malformed-line',
			message: m.markdown_frontmatter_malformed_line({ line, reason })
		});
	};

	for (let index = 1; index < closingIndex; index += 1) {
		const raw = lines[index].text;
		const line = index + 1;
		if (BLANK.test(raw)) {
			pendingListKey = null;
			continue;
		}
		if (COMMENT.test(raw)) continue;

		const item = BLOCK_ITEM.exec(raw);
		if (item) {
			if (pendingListKey === null) {
				malformed(line, undefined, 'list item without a preceding "key:" line');
				continue;
			}
			const parsed = parseScalar(item[1]);
			if (!parsed.ok) {
				malformed(line, pendingListKey, parsed.reason);
				continue;
			}
			const current = data[pendingListKey];
			if (Array.isArray(current)) current.push(parsed.value);
			else data[pendingListKey] = [parsed.value];
			continue;
		}

		pendingListKey = null;
		const match = KEY_VALUE.exec(raw);
		if (!match) {
			malformed(line, undefined, 'expected "key: value", a list item, a comment, or a blank line');
			continue;
		}
		const key = match[1];
		const valueText = match[2].trim();
		const previousLine = keyLines.get(key);
		if (previousLine !== undefined) {
			notices.push({
				code: 'duplicate-key',
				message: m.markdown_frontmatter_duplicate_key({
					key,
					line,
					first: previousLine
				})
			});
		}
		keyLines.set(key, line);

		if (valueText === '') {
			// `key:` may introduce an indented block list; until an item shows
			// up the YAML value is null.
			data[key] = null;
			pendingListKey = key;
			continue;
		}
		const parsed = parseScalar(valueText);
		if (!parsed.ok) {
			malformed(line, key, parsed.reason);
			continue;
		}
		data[key] = parsed.value;
	}

	// --- validation -------------------------------------------------------
	let effective: FrontMatterSyntax = 'l1';
	if ('syntax' in data) {
		const declared = data.syntax;
		if (isSyntax(declared)) {
			effective = declared;
		} else {
			const line = keyLines.get('syntax') ?? 1;
			errors.push({
				line,
				key: 'syntax',
				message: `Invalid syntax ${describeValue(declared)} at line ${line}: expected "l0", "l1", or "l2".`
			});
			notices.push({
				code: 'syntax-invalid',
				message: m.markdown_frontmatter_syntax_invalid()
			});
			// "回落 l1": the effective level is l1, and the metadata value is
			// normalised to the level actually used.
			data.syntax = 'l1';
			effective = 'l1';
		}
	}

	if ('spec' in data) {
		const spec = data.spec;
		if (!(typeof spec === 'number' && Number.isInteger(spec) && spec > 0)) {
			const line = keyLines.get('spec') ?? 1;
			errors.push({
				line,
				key: 'spec',
				message: `Invalid spec ${describeValue(spec)} at line ${line}: expected a positive integer.`
			});
			// Unknown/invalid values pass through untouched (spec 10).
		}
	}

	const maxSyntax = options?.maxSyntax ?? 'l2';
	if (LEVELS[effective] > LEVELS[maxSyntax]) {
		notices.push({
			code: 'syntax-unsupported',
			message: m.markdown_frontmatter_syntax_unsupported({ level: effective, max: maxSyntax })
		});
	}

	return { present: true, body, data, errors, notices };
}

/** `parseFrontMatter(source).body`, for callers that only need the content. */
export function stripFrontMatter(source: string): string {
	return parseFrontMatter(source).body;
}

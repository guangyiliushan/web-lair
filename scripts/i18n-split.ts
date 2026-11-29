// scripts/i18n-split.ts
//
// Splits the message catalog by domain and rewrites the inlang `pathPattern`.
//
// Layout rule (deterministic, no mapping table to drift):
//   domain = the key's first `_`-separated segment, when that segment is
//            lowercase alphanumeric (`admin_*`, `markdown_*`, `auth_*`, ...).
//   Everything else (currently only the `$schema` header) stays in the core
//   file `messages/{locale}.json`.
//
// Why an array `pathPattern`: the `@inlang/plugin-message-format` settings
// schema types it as `Union(String, Array(String))`, and the SDK's
// `toBeImportedFiles` expands every pattern per locale, so a by-domain layout
// keeps concurrent lanes from colliding in one 180 KB JSON file per locale.
// Do NOT let the inlang editor write back: `saveMessages` still calls
// `.replace()` on the pattern and throws for an array.
//
// Invariants - asserted in memory BEFORE anything is written, exit 1 on
// violation, so a failed run leaves the tree untouched:
//   1. the three locales carry the same key set, before and after;
//   2. every key keeps a byte-identical value (canonical JSON compare);
//   3. each key lands in exactly one file per locale;
//   4. no message key is lost or invented (set equality, both directions).
//
// Usage:
//   node scripts/i18n-split.ts           # rewrite the layout
//   node scripts/i18n-split.ts --check   # no writes; exit 1 if the tree drifts
//
// The run is idempotent: a second run produces identical bytes.

import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from 'prettier';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MESSAGES_DIR = path.join(ROOT, 'messages');
const SETTINGS_PATH = path.join(ROOT, 'project.inlang', 'settings.json');
const CORE_PATTERN = './messages/{locale}.json';
const SCHEMA_URL = 'https://inlang.com/schema/inlang-message-format';

const CHECK_ONLY = process.argv.includes('--check');
const unknownArgs = process.argv.slice(2).filter((arg) => arg !== '--check');
if (unknownArgs.length > 0) {
	console.error(`✗ unknown arguments: ${unknownArgs.join(', ')} (only --check is supported)`);
	process.exit(2);
}

type MessageValue = unknown;
type Catalog = Record<string, MessageValue>;

interface Settings {
	baseLocale: string;
	locales: string[];
	'plugin.inlang.messageFormat': { pathPattern: string | string[] };
	[key: string]: unknown;
}

const settings = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8')) as Settings;
const LOCALES = settings.locales;
const BASE_LOCALE = settings.baseLocale;

function currentPatterns(): string[] {
	const pattern = settings['plugin.inlang.messageFormat'].pathPattern;
	return Array.isArray(pattern) ? pattern : [pattern];
}

/** Absolute path a pattern resolves to for `locale` (same substitution as the SDK). */
function fileFor(pattern: string, locale: string): string {
	return path.join(
		ROOT,
		pattern.replaceAll('{locale}', locale).replaceAll('{languageTag}', locale)
	);
}

const DOMAIN_PATTERN = /^([a-z][a-z0-9]*)_/;
/** A directory this script owns: domain-shaped, no leading underscore or dot. */
const DOMAIN_DIRECTORY = /^[a-z][a-z0-9]*$/;

/** `admin_foo` → `admin`; unprefixed keys (the `$schema` header) → null (core). */
function domainOf(key: string): string | null {
	const match = DOMAIN_PATTERN.exec(key);
	return match ? match[1] : null;
}

function isMessageKey(key: string): boolean {
	// `$schema` is the file header; the plugin skips it on import.
	return !key.startsWith('$');
}

/** Every declared file, merged per locale. A duplicate key throws. */
function readCatalog(): Record<string, Catalog> {
	const catalog: Record<string, Catalog> = {};
	for (const locale of LOCALES) {
		const merged: Catalog = {};
		for (const pattern of currentPatterns()) {
			const file = fileFor(pattern, locale);
			if (!existsSync(file)) {
				throw new Error(`declared message file is missing: ${path.relative(ROOT, file)}`);
			}
			const parsed = JSON.parse(readFileSync(file, 'utf8')) as Catalog;
			for (const [key, value] of Object.entries(parsed)) {
				if (!isMessageKey(key)) continue;
				if (key in merged) {
					throw new Error(`"${key}" is declared twice for ${locale} (${pattern})`);
				}
				merged[key] = value;
			}
		}
		catalog[locale] = merged;
	}
	return catalog;
}

function sortedKeys(catalog: Catalog): string[] {
	return Object.keys(catalog).sort();
}

/** Canonical JSON for a value, so equality is byte-for-byte, not `===`. */
function canonical(value: MessageValue): string {
	return JSON.stringify(value);
}

interface PlannedFile {
	/** Repo-relative POSIX path, for messages. */
	label: string;
	absolute: string;
	text: string;
}

async function render(catalog: Catalog, withSchema: boolean): Promise<string> {
	const ordered: Catalog = {};
	if (withSchema) ordered.$schema = SCHEMA_URL;
	for (const key of sortedKeys(catalog)) ordered[key] = catalog[key];
	const raw = `${JSON.stringify(ordered, null, '\t')}\n`;
	// The catalog is prettier-checked by `pnpm lint`; formatting here keeps a
	// re-run from dirtying the tree and keeps the diff to key movement only.
	return format(raw, { parser: 'json', useTabs: true, printWidth: 100 });
}

async function plan(before: Record<string, Catalog>): Promise<{
	files: PlannedFile[];
	patterns: string[];
	after: Record<string, Catalog>;
}> {
	const baseKeys = sortedKeys(before[BASE_LOCALE] ?? {});
	const domains = [
		...new Set(baseKeys.map(domainOf).filter((d): d is string => d !== null))
	].sort();
	const patterns = [CORE_PATTERN, ...domains.map((domain) => `./messages/${domain}/{locale}.json`)];

	const files: PlannedFile[] = [];
	const after: Record<string, Catalog> = {};

	for (const locale of LOCALES) {
		const buckets = new Map<string, Catalog>([['core', {}]]);
		for (const domain of domains) buckets.set(domain, {});
		for (const key of sortedKeys(before[locale] ?? {})) {
			const domain = domainOf(key) ?? 'core';
			const bucket = buckets.get(domain);
			if (bucket === undefined) {
				throw new Error(`key "${key}" has a domain with no file: ${domain}`);
			}
			bucket[key] = before[locale][key];
		}

		const merged: Catalog = {};
		for (const [domain, bucket] of buckets) {
			const pattern = domain === 'core' ? CORE_PATTERN : `./messages/${domain}/{locale}.json`;
			files.push({
				label: pattern.replace('{locale}', locale),
				absolute: fileFor(pattern, locale),
				text: await render(bucket, true)
			});
			for (const [key, value] of Object.entries(bucket)) merged[key] = value;
		}
		after[locale] = merged;
	}

	return { files, patterns, after };
}

function sameKeys(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((key, index) => key === b[index]);
}

/** Throws with the full list of violations instead of stopping at the first. */
function assertConserved(before: Record<string, Catalog>, after: Record<string, Catalog>): void {
	const problems: string[] = [];

	const baseKeys = sortedKeys(before[BASE_LOCALE] ?? {});
	for (const locale of LOCALES) {
		if (!sameKeys(sortedKeys(before[locale] ?? {}), baseKeys)) {
			problems.push(`${locale} did not carry the base-locale key set before the split`);
		}
		if (!sameKeys(sortedKeys(after[locale] ?? {}), baseKeys)) {
			const got = new Set(sortedKeys(after[locale] ?? {}));
			const missing = baseKeys.filter((key) => !got.has(key));
			const extra = [...got].filter((key) => !baseKeys.includes(key));
			problems.push(
				`${locale}: key set changed — missing ${missing.length} [${missing.slice(0, 5).join(', ')}], extra ${extra.length} [${extra.slice(0, 5).join(', ')}]`
			);
		}
		for (const key of baseKeys) {
			const previous = canonical(before[locale]?.[key]);
			const next = canonical(after[locale]?.[key]);
			if (previous !== next) problems.push(`${locale}: "${key}" value changed`);
		}
	}

	const total = baseKeys.length;
	if (problems.length > 0) {
		console.error(`✗ split invariants violated (${problems.length}):`);
		for (const problem of problems.slice(0, 40)) console.error(`  - ${problem}`);
		if (problems.length > 40) console.error(`  ... and ${problems.length - 40} more`);
		process.exit(1);
	}
	console.log(`✓ invariants hold: ${total} keys per locale × ${LOCALES.length} locales`);
}

/** Files under `messages/` the plan does not produce (stale domain leftovers). */
function staleFiles(plan: PlannedFile[]): string[] {
	const planned = new Set(plan.map((file) => path.resolve(file.absolute)));
	const stale: string[] = [];
	for (const entry of readdirSync(MESSAGES_DIR)) {
		const full = path.join(MESSAGES_DIR, entry);
		if (!statSync(full).isDirectory()) continue;
		// Only domain-shaped directories are ours to clean. Anything else (a
		// drafts folder, a hand-made grouping) is left alone: the guard reports it
		// as undeclared, and a splitter must not delete what it did not write.
		if (!DOMAIN_DIRECTORY.test(entry)) continue;
		for (const name of readdirSync(full)) {
			if (!name.endsWith('.json')) continue;
			const locale = name.slice(0, -'.json'.length);
			if (!LOCALES.includes(locale)) continue;
			if (!planned.has(path.resolve(full, name))) stale.push(path.join(full, name));
		}
	}
	return stale;
}

async function main(): Promise<void> {
	const before = readCatalog();
	const { files, patterns, after } = await plan(before);
	assertConserved(before, after);

	const edits = new Map<string, string>();
	for (const file of files) edits.set(file.absolute, file.text);

	const stale = staleFiles(files);
	if (CHECK_ONLY) {
		const drift: string[] = [];
		for (const file of files) {
			const disk = existsSync(file.absolute) ? readFileSync(file.absolute, 'utf8') : null;
			if (disk === null) drift.push(`missing: ${file.label}`);
			else if (disk !== file.text) drift.push(`differs: ${file.label}`);
		}
		for (const file of stale) drift.push(`stale: ${path.relative(ROOT, file)}`);
		if (!sameKeys(currentPatterns(), patterns)) {
			drift.push(`pathPattern: expected [${patterns.join(', ')}]`);
		}
		if (drift.length > 0) {
			console.error(`✗ catalog layout drifted (${drift.length}):`);
			for (const entry of drift.slice(0, 40)) console.error(`  - ${entry}`);
			if (drift.length > 40) console.error(`  ... and ${drift.length - 40} more`);
			process.exit(1);
		}
		console.log(
			`✓ layout is current: ${files.length} files, ${patterns.length} patterns, ${sortedKeys(after[BASE_LOCALE]).length} keys`
		);
		return;
	}

	for (const [absolute, text] of edits) {
		mkdirSync(path.dirname(absolute), { recursive: true });
		writeFileSync(absolute, text);
	}
	for (const file of stale) {
		rmSync(file);
		const dir = path.dirname(file);
		if (readdirSync(dir).length === 0) rmSync(dir);
		console.log(`  removed stale ${path.relative(ROOT, file)}`);
	}

	settings['plugin.inlang.messageFormat'].pathPattern = patterns;
	const settingsText = await format(`${JSON.stringify(settings, null, '\t')}\n`, {
		parser: 'json',
		useTabs: true,
		printWidth: 100,
		singleQuote: true
	});
	writeFileSync(SETTINGS_PATH, settingsText);

	console.log(`✓ wrote ${edits.size} files (${patterns.length - 1} domains + core)`);
	console.log(`✓ pathPattern: ${patterns.length} entries`);
	for (const pattern of patterns) console.log(`    ${pattern}`);
}

await main();

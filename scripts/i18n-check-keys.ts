// scripts/i18n-check-keys.ts
//
// Guard for the by-domain message catalog (see scripts/i18n-split.ts).
//
// Asserts, for the layout `project.inlang/settings.json` declares:
//   1. every locale resolves to the same message-key set - the invariant a
//      partial translation or a one-sided merge breaks first;
//   2. no key is declared twice for a locale (copy-pasted file, bad merge);
//   3. every locale file lists its keys in sorted order, so review diffs read;
//   4. every value is non-empty (blank copy renders as nothing at runtime);
//   5. no `.json` file under `messages/` is undeclared - Paraglide would
//      silently ignore it, and the keys in it would never ship.
//
// Exits 1 with one line per violation; prints a one-line summary otherwise.
//
// Usage: node scripts/i18n-check-keys.ts

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MESSAGES_DIR = path.join(ROOT, 'messages');
const SETTINGS_PATH = path.join(ROOT, 'project.inlang', 'settings.json');

interface Settings {
	baseLocale: string;
	locales: string[];
	'plugin.inlang.messageFormat': { pathPattern: string | string[] };
}

type MessageValue = string | Array<{ match: Record<string, string> }>;

const settings = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8')) as Settings;
const declared = settings['plugin.inlang.messageFormat'].pathPattern;
const PATTERNS = Array.isArray(declared) ? declared : [declared];
const LOCALES = settings.locales;
const BASE_LOCALE = settings.baseLocale;

const violations: string[] = [];

function relative(file: string): string {
	return path.relative(ROOT, file).split(path.sep).join('/');
}

function fileFor(pattern: string, locale: string): string {
	return path.join(
		ROOT,
		pattern.replaceAll('{locale}', locale).replaceAll('{languageTag}', locale)
	);
}

function isEmpty(value: MessageValue): boolean {
	if (typeof value === 'string') return value.trim().length === 0;
	if (Array.isArray(value)) {
		return (
			value.length === 0 || value.every((variant) => Object.keys(variant.match ?? {}).length === 0)
		);
	}
	return true;
}

const catalogs: Record<string, Record<string, MessageValue>> = {};
const declaredFiles = new Set<string>();

for (const locale of LOCALES) {
	const merged: Record<string, MessageValue> = {};
	const seenIn = new Map<string, string>();
	for (const pattern of PATTERNS) {
		const file = fileFor(pattern, locale);
		declaredFiles.add(path.resolve(file));
		if (!existsSync(file)) {
			violations.push(`missing file: ${relative(file)}`);
			continue;
		}
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, MessageValue>;
		const keys = Object.keys(parsed).filter((key) => !key.startsWith('$'));
		const unsorted = keys.filter((key, index) => index > 0 && keys[index - 1] > key);
		if (unsorted.length > 0) {
			violations.push(
				`${relative(file)}: keys are not sorted (first out of order: "${unsorted[0]}")`
			);
		}
		for (const key of keys) {
			const previous = seenIn.get(key);
			if (previous !== undefined) {
				violations.push(`"${key}" is declared twice for ${locale}: ${previous}, ${relative(file)}`);
				continue;
			}
			seenIn.set(key, relative(file));
			merged[key] = parsed[key];
			if (isEmpty(parsed[key])) violations.push(`${relative(file)}: "${key}" has an empty value`);
		}
	}
	catalogs[locale] = merged;
}

const baseKeys = Object.keys(catalogs[BASE_LOCALE] ?? {}).sort();
for (const locale of LOCALES) {
	if (locale === BASE_LOCALE) continue;
	const keys = Object.keys(catalogs[locale] ?? {});
	const present = new Set(keys);
	const missing = baseKeys.filter((key) => !present.has(key));
	const extra = keys.filter((key) => !baseKeys.includes(key));
	if (missing.length > 0) {
		violations.push(
			`${locale}: ${missing.length} key(s) missing vs ${BASE_LOCALE} [${missing.slice(0, 8).join(', ')}]`
		);
	}
	if (extra.length > 0) {
		violations.push(
			`${locale}: ${extra.length} key(s) absent from ${BASE_LOCALE} [${extra.slice(0, 8).join(', ')}]`
		);
	}
}

// Undeclared files: a domain directory nobody listed is invisible to Paraglide.
for (const entry of readdirSync(MESSAGES_DIR)) {
	const full = path.join(MESSAGES_DIR, entry);
	if (!statSync(full).isDirectory()) continue;
	for (const name of readdirSync(full)) {
		if (!name.endsWith('.json')) continue;
		const file = path.join(full, name);
		if (!declaredFiles.has(path.resolve(file))) {
			violations.push(
				`${relative(file)}: file is not declared by pathPattern (keys would not ship)`
			);
		}
	}
}

if (violations.length > 0) {
	console.error(`✗ message catalog: ${violations.length} violation(s)`);
	for (const violation of violations.slice(0, 60)) console.error(`  - ${violation}`);
	if (violations.length > 60) console.error(`  ... and ${violations.length - 60} more`);
	process.exit(1);
}

console.log(
	`✓ message catalog: ${baseKeys.length} keys × ${LOCALES.length} locales, ${declaredFiles.size} files, ${PATTERNS.length} patterns`
);

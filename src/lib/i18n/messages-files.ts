/**
 * Test-side view of the message catalog.
 *
 * The catalog is split by domain (`messages/<domain>/<locale>.json`) and the
 * inlang project lists every file in `settings.pathPattern`. The app itself
 * never reads these files - Paraglide compiles them - so this module serves the
 * guards only. They read through it instead of hard-coding one file path, so
 * moving a key between domains cannot silently blind a guard.
 *
 * The pattern expansion mirrors the plugin's `toBeImportedFiles`: one file per
 * (pattern, locale), `{locale}`/`{languageTag}` substituted. An array
 * `pathPattern` is supported by the plugin's settings schema, but
 * `saveMessages` still calls `.replace()` on it - never let the inlang editor
 * write back.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SETTINGS_PATH = join(ROOT, 'project.inlang', 'settings.json');

/** A message value: a flat string, or an inlang variant array (pluralized). */
export type MessageValue = string | Array<{ match: Record<string, string> }>;

interface RawSettings {
	baseLocale: string;
	locales: string[];
	'plugin.inlang.messageFormat': { pathPattern: string | string[] };
}

const raw = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8')) as RawSettings;
const declared = raw['plugin.inlang.messageFormat'].pathPattern;

/** Every declared message file pattern, core first. */
export const MESSAGE_PATTERNS: readonly string[] = Array.isArray(declared) ? declared : [declared];
export const LOCALES: readonly string[] = raw.locales;
export const BASE_LOCALE: string = raw.baseLocale;

/** Absolute path of every declared file for `locale`, in pattern order. */
export function messageFilesFor(locale: string): string[] {
	return MESSAGE_PATTERNS.map((pattern) =>
		join(ROOT, pattern.replaceAll('{locale}', locale).replaceAll('{languageTag}', locale))
	);
}

/**
 * The merged catalog for `locale`. A key declared in two files throws: the
 * plugin would import both and the SDK rejects duplicate (bundle, locale)
 * pairs, so the failure belongs here rather than in a compiler stack trace.
 */
export function readLocaleMessages(locale: string): Record<string, MessageValue> {
	const merged: Record<string, MessageValue> = {};
	for (const file of messageFilesFor(locale)) {
		if (!existsSync(file)) throw new Error(`declared message file is missing: ${file}`);
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, MessageValue>;
		for (const [key, value] of Object.entries(parsed)) {
			if (key === '$schema') continue;
			if (key in merged) throw new Error(`"${key}" is declared twice for ${locale}: ${file}`);
			merged[key] = value;
		}
	}
	return merged;
}

/** `readLocaleMessages` for every declared locale. */
export function readAllLocaleMessages(): Record<string, Record<string, MessageValue>> {
	return Object.fromEntries(LOCALES.map((locale) => [locale, readLocaleMessages(locale)]));
}

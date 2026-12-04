/**
 * Static title guard.
 *
 * Every route must emit a document `<title>`. Today there are two accepted
 * shapes: the shared `<SeoHead>` component (which requires `title`) and a
 * literal `<title>` inside `<svelte:head>`. A page with neither ships an empty
 * SSR title — invisible to type-checking, unit tests and smoke tests because
 * hydration can still fill it in later (a known regression class).
 *
 * The inverse is just as wrong: a `+layout.svelte` that sets a `<title>` renders
 * a second element next to the page's own, and the browser keeps the first one —
 * so a record page silently lost its title to the section's generic one. Pages
 * own the document title; layouts only choose the chrome.
 *
 * This file must stay node-pure (it runs directly, like check-entries.ts).
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUTES = path.join(ROOT, 'src', 'routes');
const SKIP_DIRS = new Set(['node_modules', '.svelte-kit', 'build']);

function walk(dir: string, fileName: string, files: string[]): void {
	for (const name of readdirSync(dir, { withFileTypes: true })) {
		if (SKIP_DIRS.has(name.name)) continue;
		const full = path.join(dir, name.name);
		if (name.isDirectory()) {
			walk(full, fileName, files);
		} else if (name.name === fileName) {
			files.push(full);
		}
	}
}

function report(offenders: string[], message: string): never {
	console.error(`titles: ${offenders.length} ${message}`);
	for (const file of offenders)
		console.error(`  - ${path.relative(ROOT, file).replace(/\\/g, '/')}`);
	process.exit(1);
}

const pages: string[] = [];
walk(ROUTES, '+page.svelte', pages);
pages.sort();

const withoutTitle = pages.filter((file) => {
	const source = readFileSync(file, 'utf8');
	return !source.includes('<SeoHead') && !/<title[\s>]/.test(source);
});

if (withoutTitle.length > 0) {
	report(withoutTitle, 'page(s) without <SeoHead> or <title>');
}

const layouts: string[] = [];
walk(ROUTES, '+layout.svelte', layouts);
layouts.sort();

const titledLayouts = layouts.filter((file) => /<title[\s>]/.test(readFileSync(file, 'utf8')));

if (titledLayouts.length > 0) {
	report(titledLayouts, 'layout(s) set a <title>; document titles belong to pages');
}

console.log(
	`titles: OK — ${pages.length} pages carry a <title>, ${layouts.length} layouts leave it to them`
);

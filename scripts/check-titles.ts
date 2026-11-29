/**
 * Static title guard.
 *
 * Every route must emit a document `<title>`. Today there are two accepted
 * shapes: the shared `<SeoHead>` component (which requires `title`) and a
 * literal `<title>` inside `<svelte:head>`. A page with neither ships an empty
 * SSR title — invisible to type-checking, unit tests and smoke tests because
 * hydration can still fill it in later (the F-01 regression class).
 *
 * This file must stay node-pure (it runs directly, like check-entries.ts).
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUTES = path.join(ROOT, 'src', 'routes');
const SKIP_DIRS = new Set(['node_modules', '.svelte-kit', 'build']);

function walk(dir: string, pages: string[]): void {
	for (const name of readdirSync(dir, { withFileTypes: true })) {
		if (SKIP_DIRS.has(name.name)) continue;
		const full = path.join(dir, name.name);
		if (name.isDirectory()) {
			walk(full, pages);
		} else if (name.name === '+page.svelte') {
			pages.push(full);
		}
	}
}

const pages: string[] = [];
walk(ROUTES, pages);
pages.sort();

const offenders = pages.filter((file) => {
	const source = readFileSync(file, 'utf8');
	return !source.includes('<SeoHead') && !/<title[\s>]/.test(source);
});

if (offenders.length > 0) {
	console.error(`titles: ${offenders.length} page(s) without <SeoHead> or <title>`);
	for (const file of offenders)
		console.error(`  - ${path.relative(ROOT, file).replace(/\\/g, '/')}`);
	process.exit(1);
}

console.log(`titles: OK — ${pages.length} pages carry a <title> (SeoHead or svelte:head)`);

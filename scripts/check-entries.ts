/**
 * Entry contract check (CI gate).
 *
 * Asserts:
 *   1. the manifest has no duplicate ids and every file exists;
 *   2. every runtime=node entry's import closure has no `$lib`/`$app` and no
 *      extensionless relative import;
 *   3. deploy hooks only reference existing runtime=node entries;
 *   4. package.json scripts keep only official/third-party passthroughs + `ops`;
 *   5. removed aliases leave no residue in docs or sources (the walk covers the
 *      app, `deploy/`, `docs/` and `installer/`);
 *   6. every document under `deploy/` calls commands through `node bin/lair`,
 *      never `node scripts/...` directly;
 *   7. the runtime image's `COPY --from=build /app/src/...` lines cover every
 *      runtime=node closure (static + literal dynamic + `#jobs-sdk`) and the
 *      builtin job modules.
 *
 * This file must stay node-pure (CI and the container execute it directly).
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENTRIES, GROUPS } from './manifest.ts';
import { DEPLOY_HOOKS } from './deploy-hooks.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Official/third-party passthroughs allowed in package.json. */
const ALLOWED_SCRIPTS = new Set([
	'dev',
	'build',
	'preview',
	'prepare',
	'check',
	'check:watch',
	'lint',
	'format',
	'test',
	'test:unit',
	// Script-suite test entry (scripts/**/*.test.ts), like test:unit — not a lair command.
	'test:scripts',
	'test:e2e',
	'test:integration-refs',
	'test:storage-live',
	'storybook',
	'build-storybook',
	'db:start',
	'db:push',
	'db:generate',
	'db:migrate',
	'db:studio',
	'auth:schema',
	'verify:image',
	'ops'
]);

/** Aliases removed by this consolidation: must not reappear in docs or sources. */
const REMOVED_ALIASES = [
	'db:seed-owner',
	'owner:rebuild',
	'db:seed-demo',
	'db:verify-owner',
	'db:reset-2fa',
	'db:ensure-org',
	'db:verify-review',
	'db:verify-baseline',
	'db:backfill-grid',
	'db:backfill-refs',
	'db:backfill-translation-slug',
	'db:backfill-consent',
	'db:backfill-suppressions',
	'db:verify-suppression-version',
	'db:verify-jobs',
	'jobs:drain',
	'jobs:dev',
	'jobs:enqueue',
	'jobs:check-links',
	'jobs:links-prune',
	'jobs:revisions-prune',
	'jobs:orphans-purge',
	'jobs:trash-purge',
	'jobs:sync-projects',
	'db:ensure-categories',
	'db:ensure-pages',
	'db:ensure-schedules',
	'db:verify-pages',
	'storage:smoke',
	'storage:migrate',
	'e2e:overlay-fixtures',
	'media:audit',
	'media:import',
	'maps:publish',
	'media:purge',
	'db:verify-media',
	'secrets:alerts',
	'db:migrate-webhook-secrets',
	'auth:check',
	'auth:check:migrations',
	'secrets:verify-keys',
	'lint:tw',
	'db:migrate:prod'
];

const violations: string[] = [];

function v(where: string, message: string): void {
	violations.push(`${where}: ${message}`);
}

// --- 1. manifest itself -----------------------------------------------------

const seen = new Set<string>();
for (const e of ENTRIES) {
	const id = `${e.group} ${e.name}`;
	if (seen.has(id)) v('manifest', `duplicate entry: ${id}`);
	seen.add(id);
	if (!GROUPS.some((g) => g.id === e.group)) v('manifest', `unknown group in ${id}`);
	if (!existsSync(path.join(ROOT, e.file))) v('manifest', `${id} -> missing file ${e.file}`);
}

// --- 2. closure check for runtime=node --------------------------------------

function resolveSpec(from: string, spec: string): { file: string | null; hasExt: boolean } {
	// `#jobs-sdk` (package.json `imports`): builtin job modules and the
	// scaffolded user layer import the SDK by this subpath, so the closure walk
	// has to follow it or the SDK graph looks unreachable.
	if (spec.startsWith('#')) {
		const target = packageImportTarget(spec);
		return { file: target && existsSync(target) ? target : null, hasExt: true };
	}
	const base = path.resolve(path.dirname(from), spec);
	const hasExt = path.extname(spec) !== '';
	const candidates = [base, base + '.ts', path.join(base, 'index.ts')];
	for (const c of candidates) {
		if (existsSync(c) && statSync(c).isFile()) return { file: c, hasExt };
	}
	return { file: null, hasExt };
}

/** Resolved target of a package `imports` key (`#jobs-sdk`). */
function packageImportTarget(spec: string): string | null {
	const map = packageImports();
	return map.get(spec) ?? null;
}

let packageImportsCache: Map<string, string> | null = null;

function packageImports(): Map<string, string> {
	packageImportsCache ??= new Map(
		Object.entries(
			(
				JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
					imports?: Record<string, string | { default?: string }>;
				}
			).imports ?? {}
		).map(([spec, target]) => [
			spec,
			path.resolve(ROOT, typeof target === 'string' ? target : (target.default ?? ''))
		])
	);
	return packageImportsCache;
}

/** `from` clauses only: what the alias/extension checks have always inspected. */
function staticSpecifiers(source: string): string[] {
	return [...source.matchAll(/(?:import|export)[^'"]*from\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

/**
 * Every specifier a file can load. `from` clauses plus literal dynamic imports:
 * the jobs SDK lazy-loads its heavy cores (`import('../ai/…')`), so a
 * static-only walk would claim the runtime never touches those trees.
 * `typeof import('…')` in a type position is included on purpose - it costs a
 * harmless over-approximation in the coverage check and never adds a file the
 * image does not already ship.
 */
function importSpecifiers(source: string): string[] {
	const dynamic = [...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
	return [...staticSpecifiers(source), ...dynamic];
}

/** Files a runtime entry really loads (computed dynamic imports excepted). */
function closureFiles(entryFile: string): Set<string> {
	const files = new Set<string>();
	const queue = [path.resolve(ROOT, entryFile)];
	while (queue.length) {
		const file = queue.shift()!;
		if (files.has(file) || !existsSync(file) || !statSync(file).isFile()) continue;
		// Generated `.js` counts: the Paraglide catalog is a STATIC import of
		// `options-registry`, which the jobs SDK pulls in, so a `.ts`-only walk
		// calls a required tree unreachable (that is how the image was built
		// missing `src/lib/paraglide` once already).
		if (!/\.(?:ts|js|mjs)$/.test(file)) continue;
		files.add(file);
		for (const spec of importSpecifiers(readFileSync(file, 'utf8'))) {
			const resolved = resolveSpec(file, spec);
			if (resolved.file) queue.push(resolved.file);
		}
	}
	return files;
}

function closureProblems(entryFile: string): string[] {
	const problems: string[] = [];
	const queue = [path.resolve(ROOT, entryFile)];
	const seenFiles = new Set<string>();
	while (queue.length) {
		const file = queue.shift()!;
		if (seenFiles.has(file) || !file.endsWith('.ts') || !existsSync(file)) continue;
		seenFiles.add(file);
		for (const spec of staticSpecifiers(readFileSync(file, 'utf8'))) {
			if (spec.startsWith('$')) {
				problems.push(`alias import '${spec}' in ${path.relative(ROOT, file)}`);
				continue;
			}
			if (!spec.startsWith('.') && !spec.startsWith('#')) continue;
			const r = resolveSpec(file, spec);
			if (!spec.startsWith('#') && !r.hasExt)
				problems.push(`extensionless import '${spec}' in ${path.relative(ROOT, file)}`);
			if (r.file) queue.push(r.file);
			else problems.push(`unresolved import '${spec}' in ${path.relative(ROOT, file)}`);
		}
	}
	return problems;
}

for (const e of ENTRIES) {
	if (e.runtime !== 'node') continue;
	for (const p of closureProblems(e.file)) v(`${e.group} ${e.name}`, p);
}

// cli.ts is the launcher inside the image: the runtime stage copies only
// scripts/ + bin/, so its import closure must not reach anything outside
// scripts/ (deploy/ is not shipped).
{
	const queue = [path.resolve(ROOT, 'scripts/cli.ts')];
	const seenFiles = new Set<string>();
	while (queue.length) {
		const file = queue.shift()!;
		if (seenFiles.has(file) || !file.endsWith('.ts') || !existsSync(file)) continue;
		seenFiles.add(file);
		const rel = path.relative(ROOT, file).replace(/\\/g, '/');
		if (!rel.startsWith('scripts/')) {
			v('scripts/cli.ts', `closure escapes scripts/ -> ${rel} (not shipped in the runtime image)`);
			continue;
		}
		const src = readFileSync(file, 'utf8');
		for (const m of src.matchAll(/(?:import|export)[^'"]*from\s*['"]([^'"]+)['"]/g)) {
			if (!m[1].startsWith('.')) continue;
			const r = resolveSpec(file, m[1]);
			if (r.file) queue.push(r.file);
		}
	}
}

// --- 3. deploy hooks --------------------------------------------------------

for (const phase of ['pre', 'post'] as const) {
	for (const hook of DEPLOY_HOOKS[phase]) {
		const [group, name] = hook.command.split(' ');
		const e = ENTRIES.find((x) => x.group === group && x.name === name);
		if (!e) {
			v('scripts/deploy-hooks.ts', `${phase}: unknown entry '${hook.command}'`);
			continue;
		}
		if (e.runtime !== 'node')
			v('scripts/deploy-hooks.ts', `${phase}: '${hook.command}' is not node-runnable`);
	}
}

// --- 4. package.json --------------------------------------------------------

const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
for (const key of Object.keys(pkg.scripts)) {
	if (!ALLOWED_SCRIPTS.has(key))
		v('package.json', `unexpected script '${key}' (move it to the manifest)`);
}
for (const key of ALLOWED_SCRIPTS) {
	if (!(key in pkg.scripts)) v('package.json', `missing allowed script '${key}'`);
}

// --- 4b. runtime image ships the src closure, nothing more -------------------
// `jobs/drain.ts` and every runtime=node entry import src/ by relative `.ts`
// path (plain Node type stripping, no bundler), so the runtime stage cannot
// drop src/ outright - but it only needs the files that closure reaches.
// routes/, components/ and the generated paraglide tree are ~95% of src/ and
// are build-only. The Dockerfile's `COPY --from=build /app/src/...` lines are
// the contract: a new import landing outside them fails HERE, in CI, instead of
// at 03:00 when a deploy runs the script that needs the missing file.
{
	const dockerfile = readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
	// Accepts both the subset form (`/app/src/lib/server ./src/lib/server`) and a
	// wholesale copy (`/app/src ./src`): the check only proves nothing is missing,
	// so reverting the Dockerfile must not turn this red.
	const shippedSrc = [...dockerfile.matchAll(/^COPY --from=build \/app\/(src(?:\/\S+)?)\s/gm)].map(
		(m) => m[1].replace(/\/+$/, '')
	);
	if (shippedSrc.length === 0) {
		v(
			'Dockerfile',
			'no `COPY --from=build /app/src...` line: the runtime image would contain no src'
		);
	}
	const shipped = (rel: string) =>
		shippedSrc.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`));

	// Builtins are loaded by name at runtime (`new URL('./builtin/<name>.ts')`),
	// so no static walk finds them: seed them explicitly.
	const builtinDir = path.join(ROOT, 'src/lib/server/jobs/builtin');
	const builtins = existsSync(builtinDir)
		? readdirSync(builtinDir)
				.filter((name) => name.endsWith('.ts'))
				.sort()
				.map((name) => `src/lib/server/jobs/builtin/${name}`)
		: [];
	const seeds = [
		...ENTRIES.filter((e) => e.runtime === 'node').map((e) => e.file),
		'jobs/drain.ts',
		...builtins
	];
	for (const seed of seeds) {
		for (const file of closureFiles(seed)) {
			const rel = path.relative(ROOT, file).replace(/\\/g, '/');
			// scripts/ and jobs/ are copied whole; only src/ is subset.
			if (!rel.startsWith('src/') || shipped(rel)) continue;
			v(seed, `${rel} is not copied into the runtime image (add a COPY line for its tree)`);
		}
	}
}

// --- 5/6. docs and sources residue ------------------------------------------

const SKIP_DIRS = new Set([
	'node_modules',
	'.git',
	'.svelte-kit',
	'build',
	'storybook-static',
	'test-results',
	'.vite',
	'coverage',
	'dist',
	'.astro',
	'docs-quality',
	'.gocache',
	'.gomodcache'
]);
const SCAN_EXTS = new Set([
	'.ts',
	'.js',
	'.svelte',
	'.json',
	'.md',
	'.yml',
	'.yaml',
	'.sh',
	'.service',
	'.example',
	'.env'
]);
const SCAN_FILES = [
	'README.md',
	'.env.example',
	'package.json',
	'Dockerfile',
	'compose.yaml',
	'compose.prod.yaml'
];

const aliasRe = new RegExp(
	`\\bpnpm\\s+(?:run\\s+)?(${REMOVED_ALIASES.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w:-])`,
	'g'
);

/** Bare command names (old names used in UI copy or comments, without `pnpm`). */
const bareRe = new RegExp(
	`(?<![\\w:.-])(${REMOVED_ALIASES.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w:-])`,
	'g'
);

function lineOf(text: string, index: number): number {
	let n = 1;
	for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
	return n;
}

function scanFile(file: string): void {
	const rel = path.relative(ROOT, file).replace(/\\/g, '/');
	// Generated paraglide output and this checker itself (it embeds the alias list).
	if (rel.startsWith('src/lib/paraglide/') || rel.startsWith('src/paraglide/')) return;
	if (rel === 'scripts/check-entries.ts') return;
	const text = readFileSync(file, 'utf8');
	aliasRe.lastIndex = 0;
	for (const m of text.matchAll(aliasRe)) {
		v(`${rel}:${lineOf(text, m.index ?? 0)}`, `references removed alias 'pnpm ${m[1]}'`);
	}
	bareRe.lastIndex = 0;
	for (const m of text.matchAll(bareRe)) {
		const idx = m.index ?? 0;
		const before = text.slice(Math.max(0, idx - 8), idx);
		if (/pnpm\s+$/.test(before)) continue; // already reported above
		v(`${rel}:${lineOf(text, idx)}`, `stale command name '${m[1]}' — use 'lair <group> <cmd>'`);
	}
	if (rel.startsWith('deploy/') && rel.endsWith('.md')) {
		// `node jobs/drain.ts` is deliberately allowed: it mirrors the systemd
		// ExecStart line, which stays on the direct path.
		for (const m of text.matchAll(/\bnode\s+(?:\.\/)?scripts\/[\w./-]+\.ts/g)) {
			v(
				`${rel}:${lineOf(text, m.index ?? 0)}`,
				`direct node invocation '${m[0]}' — use 'node bin/lair <group> <cmd>'`
			);
		}
	}
}

function walk(dir: string): void {
	for (const name of readdirSync(dir)) {
		if (SKIP_DIRS.has(name)) continue;
		const full = path.join(dir, name);
		const st = statSync(full);
		if (st.isDirectory()) {
			walk(full);
			continue;
		}
		const ext = path.extname(full);
		if (!SCAN_EXTS.has(ext) && !SCAN_FILES.includes(path.relative(ROOT, full).replace(/\\/g, '/')))
			continue;
		if (st.size > 2_000_000) continue;
		scanFile(full);
	}
}

for (const f of SCAN_FILES) {
	const full = path.join(ROOT, f);
	if (existsSync(full)) scanFile(full);
}
// `docs/` and `installer/` carry operator-facing command lines too; without
// them a removed alias (e.g. `pnpm jobs:dev`) can live on in the public docs.
for (const dir of [
	'src',
	'scripts',
	'e2e',
	'messages',
	'deploy',
	'.github',
	'jobs',
	'docs',
	'installer'
]) {
	const full = path.join(ROOT, dir);
	if (existsSync(full)) walk(full);
}

// --- result -----------------------------------------------------------------

if (violations.length > 0) {
	console.error(`entry contract: ${violations.length} violation(s)`);
	for (const line of violations) console.error(`  - ${line}`);
	process.exit(1);
}
console.log(
	`entry contract: OK — ${ENTRIES.length} entries, ${GROUPS.length} groups, ${Object.keys(pkg.scripts).length} package.json scripts`
);

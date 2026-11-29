#!/usr/bin/env node
/**
 * Glyph tile manifest — the reproducibility contract for `static/maps/glyphs/**`.
 *
 * The map style asks for `/maps/glyphs/{fontstack}/{range}.pbf`, so the tiles
 * must exist in the build (`Dockerfile: COPY . .`) and must stay byte-identical
 * to the upstream build the style was checked against. Git records the bytes
 * but not "which upstream commit produced them", so this script owns
 * `static/maps/glyphs.manifest.json`: the font stacks, the 256-codepoint range
 * grid, the upstream commit, and one sha256 per tile. A re-sync then shows up
 * as a reviewable manifest diff instead of a silent 12 MB binary swap.
 *
 * Usage (deliberately no package.json script: `scripts/**` is shared lane
 * space, so the entry point is spelled out):
 *
 *   node scripts/gen-glyphs.ts --verify [--root <dir>]  exit 1 on any drift
 *   node scripts/gen-glyphs.ts --write  [--root <dir>]  regenerate the manifest
 *   node scripts/gen-glyphs.ts --list   [--root <dir>]  print the inventory
 *
 * `<dir>` is the maps root holding `glyphs/` and `glyphs.manifest.json`
 * (default `static/maps`); tests point it at a temp fixture.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLYPH_FONT_STACKS, GLYPH_RANGE_COUNT } from '../src/lib/components/photos/map-glyphs.ts';

/** File names this script owns, relative to the maps root (`static/maps`). */
export const TREE_DIR = 'glyphs';
export const MANIFEST_FILE = 'glyphs.manifest.json';

/** Every block is 256 codepoints wide; U+FFFF is the last codepoint the style asks for. */
export const RANGE_WIDTH = 256;
const MAX_CODEPOINT = 0xffff;
const SCHEMA_VERSION = 1;

/**
 * Provenance of the committed tiles. `commit` was verified on 2026-11-24 by
 * re-cloning the repository at that commit and comparing all 768 sha256 values
 * (identical). Re-syncing the tiles means editing this block and re-running
 * `--write`, so the manifest never claims a commit the files did not come from.
 */
export const UPSTREAM = {
	repository: 'https://github.com/protomaps/basemaps-assets',
	path: 'fonts',
	commit: '028c18f713baecad011301ff7a69acc39bcc2ae7',
	retrievedAt: '2026-11-23',
	verifiedAt: '2026-11-24',
	license: 'SIL Open Font License 1.1 (Noto Sans, Copyright 2022 The Noto Project Authors)'
} as const;

export type GlyphUpstream = {
	repository: string;
	path: string;
	commit: string;
	retrievedAt: string;
	verifiedAt: string;
	license: string;
};

/** One shipped tile: its size and content hash. */
export type GlyphRange = { bytes: number; sha256: string };

export type GlyphFont = {
	fileCount: number;
	totalBytes: number;
	/** Digest over this font's `range\0bytes\0sha256` lines; see `digestOf`. */
	treeSha256: string;
	ranges: Record<string, GlyphRange>;
};

export type GlyphManifest = {
	schemaVersion: number;
	generator: string;
	rangeWidth: number;
	rangeCount: number;
	codepointRange: { min: number; max: number };
	upstream: GlyphUpstream;
	fonts: Record<string, GlyphFont>;
	/** Digest over every `font/range` line in the manifest. */
	treeSha256: string;
};

/**
 * What the code expects to find. Production calls pass nothing and get the
 * constants from `map-glyphs.ts`; the tests substitute a small grid so a
 * fixture does not have to write 768 files.
 */
export type GlyphGrid = { fonts: readonly string[]; rangeCount: number };

export const DEFAULT_GRID: GlyphGrid = { fonts: GLYPH_FONT_STACKS, rangeCount: GLYPH_RANGE_COUNT };

export type VerifyResult = { ok: boolean; problems: string[]; manifest: GlyphManifest | null };

/** Result of walking `glyphs/<font>/` once. */
type Scan = {
	fontDirs: string[];
	ranges: Record<string, Record<string, GlyphRange>>;
	/** Entries inside a font directory that are not `.pbf` tiles. */
	strays: string[];
	problems: string[];
};

function sha256(bytes: Buffer): string {
	return createHash('sha256').update(bytes).digest('hex');
}

/** Sorting by numeric start keeps the manifest diff readable and order-stable. */
function rangeStart(name: string): number {
	const start = Number(name.split('-')[0]);
	return Number.isFinite(start) ? start : Number.MAX_SAFE_INTEGER;
}

export function sortedRangeNames(names: Iterable<string>): string[] {
	return [...names].sort((a, b) => rangeStart(a) - rangeStart(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** The full `0-255`, `256-511`, … grid the style walks. */
export function expectedRangeNames(rangeCount: number, width = RANGE_WIDTH): string[] {
	return Array.from({ length: rangeCount }, (_, index) => {
		const start = index * width;
		return `${start}-${start + width - 1}`;
	});
}

/**
 * Order-independent digest of a set of tiles. Includes the path, so a renamed
 * or moved tile changes the digest even when its bytes do not.
 */
function digestOf(entries: Record<string, GlyphRange>): string {
	const hash = createHash('sha256');
	for (const name of sortedRangeNames(Object.keys(entries))) {
		const entry = entries[name];
		hash.update(`${name}\u0000${entry.bytes}\u0000${entry.sha256}\n`);
	}
	return hash.digest('hex');
}

export function scanTree(root: string): Scan {
	const treeRoot = join(root, TREE_DIR);
	const scan: Scan = { fontDirs: [], ranges: {}, strays: [], problems: [] };
	let entries;
	try {
		entries = readdirSync(treeRoot, { withFileTypes: true });
	} catch {
		scan.problems.push(`missing glyph tree: ${treeRoot}`);
		return scan;
	}
	for (const font of entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort()) {
		scan.fontDirs.push(font);
		const dir = join(treeRoot, font);
		const ranges: Record<string, GlyphRange> = {};
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith('.pbf')) {
				scan.strays.push(`${font}/${entry.name}`);
				continue;
			}
			const bytes = readFileSync(join(dir, entry.name));
			ranges[entry.name.slice(0, -'.pbf'.length)] = {
				bytes: bytes.byteLength,
				sha256: sha256(bytes)
			};
		}
		scan.ranges[font] = ranges;
	}
	return scan;
}

/** Describe a scan. Descriptive only — the grid check lives in `treeProblems`. */
function manifestFor(
	scan: Scan,
	rangeCount: number,
	upstream: GlyphUpstream = UPSTREAM
): GlyphManifest {
	const fonts: Record<string, GlyphFont> = {};
	const all: Record<string, GlyphRange> = {};
	for (const font of Object.keys(scan.ranges).sort()) {
		const ranges: Record<string, GlyphRange> = {};
		let totalBytes = 0;
		for (const name of sortedRangeNames(Object.keys(scan.ranges[font]))) {
			ranges[name] = scan.ranges[font][name];
			totalBytes += ranges[name].bytes;
			all[`${font}/${name}`] = ranges[name];
		}
		fonts[font] = {
			fileCount: Object.keys(ranges).length,
			totalBytes,
			treeSha256: digestOf(ranges),
			ranges
		};
	}
	return {
		schemaVersion: SCHEMA_VERSION,
		generator: 'scripts/gen-glyphs.ts',
		rangeWidth: RANGE_WIDTH,
		rangeCount,
		codepointRange: { min: 0, max: MAX_CODEPOINT },
		upstream,
		fonts,
		treeSha256: digestOf(all)
	};
}

export function buildManifest(
	root: string,
	options: { upstream?: GlyphUpstream; rangeCount?: number } = {}
): GlyphManifest {
	return manifestFor(
		scanTree(root),
		options.rangeCount ?? DEFAULT_GRID.rangeCount,
		options.upstream ?? UPSTREAM
	);
}

export function serializeManifest(manifest: GlyphManifest): string {
	return `${JSON.stringify(manifest, null, '\t')}\n`;
}

export function readManifestAt(root: string): { manifest: GlyphManifest | null; problem?: string } {
	const path = join(root, MANIFEST_FILE);
	let text: string;
	try {
		text = readFileSync(path, 'utf8');
	} catch {
		return { manifest: null, problem: `missing manifest: ${path} (run --write)` };
	}
	try {
		return { manifest: JSON.parse(text) as GlyphManifest };
	} catch (error) {
		return { manifest: null, problem: `unparsable manifest ${path}: ${(error as Error).message}` };
	}
}

function describe(names: string[]): string {
	return names.length > 4
		? `${names.slice(0, 4).join(', ')} … (${names.length} total)`
		: names.join(', ');
}

/** Compare an expected name set against what is on disk, both directions. */
function setProblems(kind: string, expected: string[], actual: string[]): string[] {
	const expectedSet = new Set(expected);
	const actualSet = new Set(actual);
	const missing = expected.filter((name) => !actualSet.has(name));
	const unexpected = actual.filter((name) => !expectedSet.has(name));
	const problems: string[] = [];
	if (missing.length) problems.push(`missing ${kind}: ${describe(missing)}`);
	if (unexpected.length) problems.push(`unexpected ${kind}: ${describe(unexpected)}`);
	return problems;
}

/** Grid problems on disk: the tile tree must be exactly `grid.fonts × grid.rangeCount`. */
function treeProblems(scan: Scan, grid: GlyphGrid): string[] {
	const problems = [
		...scan.problems,
		...scan.strays.map((stray) => `unexpected entry in the tile tree: ${stray}`)
	];
	problems.push(...setProblems('font stack', [...grid.fonts].sort(), scan.fontDirs));
	const expected = expectedRangeNames(grid.rangeCount);
	for (const font of [...grid.fonts].sort()) {
		problems.push(...setProblems(`${font} range`, expected, Object.keys(scan.ranges[font] ?? {})));
	}
	return problems;
}

/** The manifest must describe the same grid the code expects, and be self-consistent. */
function declaredProblems(declared: GlyphManifest, grid: GlyphGrid): string[] {
	const problems: string[] = [];
	if (declared.schemaVersion !== SCHEMA_VERSION) {
		problems.push(`manifest schemaVersion ${declared.schemaVersion} != ${SCHEMA_VERSION}`);
	}
	if (declared.rangeWidth !== RANGE_WIDTH) {
		problems.push(`manifest rangeWidth ${declared.rangeWidth} != ${RANGE_WIDTH}`);
	}
	if (declared.rangeCount !== grid.rangeCount) {
		problems.push(`manifest rangeCount ${declared.rangeCount} != ${grid.rangeCount}`);
	}
	const fonts = declared.fonts ?? {};
	problems.push(
		...setProblems('manifest font stack', [...grid.fonts].sort(), Object.keys(fonts).sort())
	);
	const expected = expectedRangeNames(grid.rangeCount);
	const all: Record<string, GlyphRange> = {};
	for (const font of Object.keys(fonts).sort()) {
		const entry = fonts[font];
		const ranges = entry.ranges ?? {};
		problems.push(...setProblems(`manifest ${font} range`, expected, Object.keys(ranges)));
		if (entry.fileCount !== Object.keys(ranges).length) {
			problems.push(
				`manifest ${font} fileCount ${entry.fileCount} != listed ${Object.keys(ranges).length}`
			);
		}
		const totalBytes = Object.values(ranges).reduce((sum, range) => sum + (range.bytes ?? 0), 0);
		if (entry.totalBytes !== totalBytes) {
			problems.push(`manifest ${font} totalBytes ${entry.totalBytes} != listed ${totalBytes}`);
		}
		if (entry.treeSha256 !== digestOf(ranges)) {
			problems.push(`manifest ${font} treeSha256 does not match its own ranges`);
		}
		for (const [name, range] of Object.entries(ranges)) all[`${font}/${name}`] = range;
	}
	if (declared.treeSha256 !== digestOf(all)) {
		problems.push('manifest treeSha256 does not match its own ranges');
	}
	return problems;
}

/**
 * `--verify`: the manifest on disk must describe the grid the code expects, and
 * every tile must match its recorded size and sha256. Any drift is a problem —
 * the caller exits 1 so a stale or hand-edited manifest cannot ship.
 */
export function verifyTree(
	root: string,
	options: { declared?: GlyphManifest; grid?: GlyphGrid } = {}
): VerifyResult {
	const grid = options.grid ?? DEFAULT_GRID;
	const problems: string[] = [];
	let declared = options.declared ?? null;
	if (!declared) {
		const read = readManifestAt(root);
		if (read.problem) problems.push(read.problem);
		declared = read.manifest;
	}
	if (declared) problems.push(...declaredProblems(declared, grid));

	const scan = scanTree(root);
	problems.push(...treeProblems(scan, grid));

	const expectedRanges = expectedRangeNames(grid.rangeCount);
	for (const font of [...grid.fonts].sort()) {
		const declaredFont = declared?.fonts?.[font];
		if (!declaredFont) continue;
		for (const name of expectedRanges) {
			const actual = scan.ranges[font]?.[name];
			const want = declaredFont.ranges?.[name];
			if (!actual || !want) continue; // absence is already reported by the set checks
			if (actual.bytes !== want.bytes) {
				problems.push(`${font}/${name}.pbf: ${actual.bytes} bytes != manifest ${want.bytes} bytes`);
			} else if (actual.sha256 !== want.sha256) {
				problems.push(
					`${font}/${name}.pbf: sha256 ${actual.sha256.slice(0, 12)}… != manifest ${want.sha256.slice(0, 12)}…`
				);
			}
		}
	}
	return { ok: problems.length === 0, problems, manifest: declared };
}

function formatBytes(bytes: number): string {
	return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function formatListing(manifest: GlyphManifest): string {
	const lines = [
		`manifest: ${MANIFEST_FILE} (schema ${manifest.schemaVersion}, ${manifest.rangeWidth}-codepoint ranges, U+0000..U+${MAX_CODEPOINT.toString(16).toUpperCase()})`,
		`upstream: ${new URL(manifest.upstream.repository).pathname.slice(1)}@${manifest.upstream.commit.slice(0, 12)} ${manifest.upstream.path}/ (retrieved ${manifest.upstream.retrievedAt}, verified ${manifest.upstream.verifiedAt})`,
		`license:  ${manifest.upstream.license}`
	];
	let totalFiles = 0;
	let totalBytes = 0;
	for (const font of Object.keys(manifest.fonts).sort()) {
		const entry = manifest.fonts[font];
		totalFiles += entry.fileCount;
		totalBytes += entry.totalBytes;
		lines.push(
			`${font.padEnd(20)} ${String(entry.fileCount).padStart(3)} ranges  ${formatBytes(entry.totalBytes).padStart(9)}  tree ${entry.treeSha256.slice(0, 12)}`
		);
	}
	lines.push(
		`total: ${Object.keys(manifest.fonts).length} fonts / ${totalFiles} ranges / ${formatBytes(totalBytes)} / tree ${manifest.treeSha256.slice(0, 12)}`
	);
	return lines.join('\n');
}

const USAGE = `glyph tiles: static/maps/${TREE_DIR}/<fontstack>/<start>-<end>.pbf

  node scripts/gen-glyphs.ts --verify [--root <dir>]  check tiles against ${MANIFEST_FILE} (exit 1 on drift)
  node scripts/gen-glyphs.ts --write  [--root <dir>]  regenerate ${MANIFEST_FILE} from the tiles
  node scripts/gen-glyphs.ts --list   [--root <dir>]  print the manifest inventory

  <dir> defaults to static/maps.
  Re-syncing tiles: refresh glyphs/, edit UPSTREAM in this script, run --write, then --verify.`;

function usageProblem(message: string): number {
	console.error(`glyphs: ${message}`);
	console.error(USAGE);
	return 2;
}

/** `<grid>` is a test seam: production callers always run the real 3×256 grid. */
export function run(argv: string[], options: { grid?: GlyphGrid } = {}): number {
	const grid = options.grid ?? DEFAULT_GRID;
	let verb: 'verify' | 'write' | 'list' | null = null;
	let root = resolve(process.cwd(), 'static', 'maps');

	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--verify' || arg === '--write' || arg === '--list') {
			verb = arg.slice(2) as 'verify' | 'write' | 'list';
		} else if (arg === '--root') {
			const value = argv[index + 1];
			if (!value) return usageProblem('--root needs a directory');
			root = resolve(value);
			index += 1;
		} else if (arg.startsWith('--root=')) {
			root = resolve(arg.slice('--root='.length));
		} else if (arg === '--help' || arg === '-h') {
			console.log(USAGE);
			return 0;
		} else {
			return usageProblem(`unknown argument: ${arg}`);
		}
	}

	if (!verb) return usageProblem('pick one of --verify, --write, --list');

	if (verb === 'verify') {
		const result = verifyTree(root, { grid });
		for (const problem of result.problems) console.error(`glyphs: ${problem}`);
		if (!result.ok || !result.manifest) {
			console.error(`glyphs: FAILED (${result.problems.length} problem(s)) at ${root}`);
			return 1;
		}
		const fonts = Object.values(result.manifest.fonts);
		const ranges = fonts.reduce((sum, font) => sum + font.fileCount, 0);
		console.log(
			`glyphs: OK ${fonts.length} fonts / ${ranges} ranges / tree ${result.manifest.treeSha256.slice(0, 12)} at ${root}`
		);
		return 0;
	}

	if (verb === 'write') {
		const scan = scanTree(root);
		const problems = treeProblems(scan, grid);
		if (problems.length) {
			for (const problem of problems) console.error(`glyphs: ${problem}`);
			console.error(
				`glyphs: refusing to write a manifest for a tree that does not match GLYPH_FONT_STACKS/GLYPH_RANGE_COUNT (${root})`
			);
			return 1;
		}
		const manifest = manifestFor(scan, grid.rangeCount);
		const existing = readManifestAt(root).manifest;
		const path = join(root, MANIFEST_FILE);
		writeFileSync(path, serializeManifest(manifest));
		if (existing && existing.treeSha256 !== manifest.treeSha256) {
			console.log(
				`glyphs: tree ${existing.treeSha256.slice(0, 12)}… -> ${manifest.treeSha256.slice(0, 12)}… — update UPSTREAM in this script if the tiles came from a new upstream commit`
			);
		}
		console.log(
			`glyphs: wrote ${path} (${Object.keys(manifest.fonts).length} fonts / ${Object.values(manifest.fonts).reduce((sum, font) => sum + font.fileCount, 0)} ranges)`
		);
		return 0;
	}

	const read = readManifestAt(root);
	if (!read.manifest) {
		console.error(`glyphs: ${read.problem}`);
		return 1;
	}
	console.log(formatListing(read.manifest));
	return 0;
}

const invokedDirectly =
	typeof process.argv[1] === 'string' &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
	process.exitCode = run(process.argv.slice(2));
}

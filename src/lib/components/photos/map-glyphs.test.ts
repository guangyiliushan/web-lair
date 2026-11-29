import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GLYPHS_URL, GLYPH_FONT_STACKS, GLYPH_RANGE_COUNT } from './map-glyphs';
import {
	MANIFEST_FILE,
	TREE_DIR,
	buildManifest,
	run,
	serializeManifest,
	verifyTree,
	type GlyphGrid
} from '../../../../scripts/gen-glyphs';

/**
 * The map must render offline: the glyphs URL has to stay root-relative and the
 * shipped asset tree has to back it. This test fails when someone re-points the
 * style at a CDN or deletes/renames a font stack, instead of silently losing
 * every label at runtime.
 */
const glyphRoot = resolve(process.cwd(), 'static', 'maps', 'glyphs');
const mapsRoot = resolve(process.cwd(), 'static', 'maps');

/** A two-tile, one-stack grid: the manifest checks are grid-agnostic, so the fixture stays tiny. */
const TEST_GRID: GlyphGrid = { fonts: ['Test Sans'], rangeCount: 2 };

function writeFixture(root: string): void {
	const dir = join(root, TREE_DIR, TEST_GRID.fonts[0]);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, '0-255.pbf'), Buffer.from('tile:0'));
	writeFileSync(join(dir, '256-511.pbf'), Buffer.from('tile:1'));
	writeFileSync(
		join(root, MANIFEST_FILE),
		serializeManifest(buildManifest(root, { rangeCount: TEST_GRID.rangeCount }))
	);
}

describe('self-hosted map glyphs', () => {
	it('serves glyphs from our own origin, never a CDN', () => {
		expect(GLYPHS_URL.startsWith('/')).toBe(true);
		expect(GLYPHS_URL).not.toMatch(/^https?:/);
		expect(GLYPHS_URL).toContain('{fontstack}');
		expect(GLYPHS_URL).toContain('{range}');
	});

	it.each(GLYPH_FONT_STACKS)('ships the full range set for %s', (stack) => {
		const files = readdirSync(join(glyphRoot, stack)).filter((name) => name.endsWith('.pbf'));
		expect(files).toHaveLength(GLYPH_RANGE_COUNT);
	});

	it.each(GLYPH_FONT_STACKS)('ships real Latin glyphs for %s', (stack) => {
		const basic = statSync(join(glyphRoot, stack, '0-255.pbf'));
		expect(basic.size).toBeGreaterThan(1000);
		// Kana and the ideograph block exist as upstream ships them; the point is
		// that the files resolve (200) instead of 404-ing inside the map.
		expect(statSync(join(glyphRoot, stack, '12288-12543.pbf')).isFile()).toBe(true);
		expect(statSync(join(glyphRoot, stack, '19968-20223.pbf')).isFile()).toBe(true);
	});
});

/**
 * `scripts/gen-glyphs.ts` is the other half of the contract: the tile tree is
 * reproducible from `glyphs.manifest.json` (upstream commit + one sha256 per
 * tile), and `--verify` fails on any drift. These cases pin both directions so
 * a bad re-sync cannot land as "just more binaries".
 */
describe('glyph manifest', () => {
	it('verifies the committed manifest against the committed tiles', () => {
		const result = verifyTree(mapsRoot);
		expect(result.problems).toEqual([]);
		expect(result.ok).toBe(true);
	});

	it('records every font stack, 256 hashed ranges, and the upstream commit', () => {
		const manifest = JSON.parse(readFileSync(join(mapsRoot, MANIFEST_FILE), 'utf8'));
		expect(Object.keys(manifest.fonts).sort()).toEqual([...GLYPH_FONT_STACKS].sort());
		for (const stack of GLYPH_FONT_STACKS) {
			expect(manifest.fonts[stack].fileCount).toBe(GLYPH_RANGE_COUNT);
			expect(Object.keys(manifest.fonts[stack].ranges)).toHaveLength(GLYPH_RANGE_COUNT);
		}
		expect(manifest.upstream.commit).toMatch(/^[0-9a-f]{40}$/);
	});

	it('fails --verify after a single tile byte changes', () => {
		const root = mkdtempSync(join(tmpdir(), 'glyph-manifest-'));
		try {
			writeFixture(root);
			expect(run(['--verify', '--root', root], { grid: TEST_GRID })).toBe(0);

			// Same length, one flipped byte: only the sha256 comparison can catch it.
			const tile = join(root, TREE_DIR, TEST_GRID.fonts[0], '256-511.pbf');
			const bytes = readFileSync(tile);
			bytes[0] ^= 0xff;
			writeFileSync(tile, bytes);

			const tampered = verifyTree(root, { grid: TEST_GRID });
			expect(tampered.ok).toBe(false);
			expect(tampered.problems.join('\n')).toMatch(/sha256/);
			expect(tampered.problems.join('\n')).toContain(`${TEST_GRID.fonts[0]}/256-511.pbf`);
			// The exit code is what CI and ops see, so assert it, not just the helper.
			expect(run(['--verify', '--root', root], { grid: TEST_GRID })).toBe(1);

			// A re-baseline has to be an explicit --write, and --verify must accept it.
			expect(run(['--write', '--root', root], { grid: TEST_GRID })).toBe(0);
			expect(run(['--verify', '--root', root], { grid: TEST_GRID })).toBe(0);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}, 15_000);

	it('fails --verify when a tile is missing', () => {
		const root = mkdtempSync(join(tmpdir(), 'glyph-manifest-'));
		try {
			writeFixture(root);
			rmSync(join(root, TREE_DIR, TEST_GRID.fonts[0], '0-255.pbf'));
			expect(run(['--verify', '--root', root], { grid: TEST_GRID })).toBe(1);
			const fonts = buildManifest(root, { rangeCount: TEST_GRID.rangeCount }).fonts;
			expect(fonts[TEST_GRID.fonts[0]].fileCount).toBe(TEST_GRID.rangeCount - 1);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}, 15_000);
});

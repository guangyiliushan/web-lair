/**
 * Self-hosted map glyphs.
 *
 * The basemap style used to point at `https://protomaps.github.io/...` for
 * fonts, so an offline (or China-network) visitor got a label-less map. The
 * PBF glyph ranges now ship as static assets under `static/maps/glyphs/` and
 * are served from our own origin; `map-glyphs.test.ts` keeps the asset tree
 * and this template welded together.
 */
export const GLYPHS_URL = '/maps/glyphs/{fontstack}/{range}.pbf';

/** Font stacks the style actually references (kept in sync with @protomaps/basemaps). */
export const GLYPH_FONT_STACKS = [
	'Noto Sans Regular',
	'Noto Sans Medium',
	'Noto Sans Italic'
] as const;

/**
 * Every codepoint block is 256 wide; upstream ships U+0000..U+FFFF, including
 * header-only stubs for ranges without glyphs (a stub answers 200, so a
 * missing glyph never surfaces as a console-fetch error).
 */
export const GLYPH_RANGE_COUNT = 256;

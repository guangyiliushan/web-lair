import { describe, expect, it } from 'vitest';
import { buildLangCells, chipDotClass } from './translation-lang-cells';

/**
 * The language ruler is shared by both editors; these nails pin the ordering
 * and the "current vs sibling vs missing" algebra so a change here cannot
 * silently reorder one editor's bar and not the other's.
 */
const presence = {
	en: { targetId: 'post-en', status: 'published', hasContent: true },
	'zh-cn': { targetId: 'post-zh', status: 'draft', hasContent: true }
};

describe('buildLangCells', () => {
	it('leads with the group source, then sorts the rest', () => {
		const cells = buildLangCells({
			langs: ['en', 'zh-cn', 'ja'],
			currentLang: 'zh-cn',
			sourceLang: 'ja',
			presence,
			current: { id: 'post-zh', status: 'draft' }
		});
		expect(cells.map((cell) => cell.lang)).toEqual(['ja', 'en', 'zh-cn']);
		expect(cells.map((cell) => cell.kind)).toEqual(['missing', 'sibling', 'current']);
	});

	it('keeps a legacy language outside the option list in the ruler', () => {
		const cells = buildLangCells({
			langs: ['en'],
			currentLang: 'fr',
			sourceLang: 'en',
			presence: {}
		});
		expect(cells.map((cell) => cell.lang)).toEqual(['en', 'fr']);
		expect(cells.find((cell) => cell.lang === 'fr')?.kind).toBe('current');
	});

	it('carries the current row id/status so the chip and drawer agree', () => {
		const cells = buildLangCells({
			langs: ['en'],
			currentLang: 'en',
			sourceLang: 'en',
			presence: {},
			current: { id: 'post-en', status: 'published' }
		});
		expect(cells[0]).toMatchObject({ kind: 'current', id: 'post-en', status: 'published' });
	});
});

describe('chipDotClass', () => {
	const candidates: Array<{
		targetLang: string;
		status: string;
		content: string | null;
		error: string | null;
	}> = [];

	it('marks a failed candidate destructive', () => {
		expect(
			chipDotClass({
				lang: 'ja',
				presence: {},
				candidates: [{ targetLang: 'ja', status: 'draft', content: null, error: 'boom' }]
			})
		).toBe('bg-destructive');
	});

	it('marks a ready candidate and a published sibling with the accent dot', () => {
		expect(
			chipDotClass({
				lang: 'ja',
				presence: {},
				candidates: [{ targetLang: 'ja', status: 'draft', content: 'body', error: null }]
			})
		).toBe('bg-primary-text');
		expect(chipDotClass({ lang: 'en', presence, candidates })).toBe('bg-primary-text');
	});

	it('leaves a missing language dotless', () => {
		expect(chipDotClass({ lang: 'ja', presence, candidates })).toBe('');
	});
});

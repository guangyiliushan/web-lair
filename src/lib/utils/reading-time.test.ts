import { describe, expect, it } from 'vitest';
import { estimateReadingSeconds, toIsoDuration } from './reading-time';

describe('estimateReadingSeconds', () => {
	it('reads latin text at the 220-words-per-minute budget', () => {
		expect(estimateReadingSeconds(`<p>${'word '.repeat(220)}</p>`)).toBe(60);
	});

	it('reads CJK text at the 400-characters-per-minute budget', () => {
		expect(estimateReadingSeconds(`<p>${'字'.repeat(400)}</p>`)).toBe(60);
	});

	it('adds the CJK and latin budgets instead of picking one', () => {
		expect(estimateReadingSeconds(`<p>${'字'.repeat(200)} ${'word '.repeat(110)}</p>`)).toBe(60);
	});

	it('never counts markup, entities or code blocks', () => {
		const code = `<pre><code>${'word '.repeat(2000)}</code></pre>`;
		expect(estimateReadingSeconds(`${code}<p>&amp; tiny</p>`)).toBe(30);
	});

	it('floors a short article at the 30-second minimum', () => {
		expect(estimateReadingSeconds('')).toBe(30);
		expect(estimateReadingSeconds('<p>Hi.</p>')).toBe(30);
	});
});

describe('toIsoDuration', () => {
	it('rounds to whole minutes with a one-minute floor', () => {
		expect(toIsoDuration(1)).toBe('PT1M');
		expect(toIsoDuration(30)).toBe('PT1M');
		expect(toIsoDuration(90)).toBe('PT2M');
		expect(toIsoDuration(600)).toBe('PT10M');
	});
});

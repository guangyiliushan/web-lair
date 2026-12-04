import { describe, expect, it } from 'vitest';
import {
	buildPulseModel,
	PULSE_ENTRY_LIMIT,
	PULSE_WEEKS,
	PULSE_WINDOW_MS,
	type PulseModel
} from './pulse';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

function entry(slug: string, days: number, kind: 'post' | 'note' = 'post') {
	return { kind, lang: 'en', slug, title: `Title ${slug}`, publishedAt: daysAgo(days) };
}

const flatEntries = (model: PulseModel) => model.dots.flatMap((dot) => dot.entries);

describe('buildPulseModel', () => {
	it('keeps entries in week order', () => {
		const model = buildPulseModel([entry('a', 1), entry('b', 2, 'note'), entry('c', 30)], {
			locale: 'en',
			now: NOW
		});

		expect(flatEntries(model).map((item) => item.slug)).toEqual(['c', 'b', 'a']);
	});

	it('drops entries outside the year', () => {
		const model = buildPulseModel(
			[entry('future', -1), entry('stale', 400), entry('new', 3), entry('old', 100)],
			{ locale: 'en', now: NOW }
		);

		expect(flatEntries(model).map((item) => item.slug)).toEqual(['old', 'new']);
	});

	it('draws one dot per active week with its entries', () => {
		const model = buildPulseModel([entry('a', 1), entry('b', 2), entry('c', 60)], {
			locale: 'en',
			now: NOW
		});

		expect(model.dots).toHaveLength(2);
		expect(model.dots[0]?.count).toBe(1);
		expect(model.dots[0]?.entries.map((item) => item.slug)).toEqual(['c']);
		expect(model.dots[0]?.x).toBeGreaterThan(80);
		expect(model.dots[0]?.x).toBeLessThan(88);
		expect(model.dots.at(-1)?.count).toBe(2);
		expect(model.dots.at(-1)?.entries.map((item) => item.slug)).toEqual(['b', 'a']);
		expect(model.dots.at(-1)?.x).toBeCloseTo(((PULSE_WEEKS - 0.5) / PULSE_WEEKS) * 100, 2);
		expect(model.dots.at(-1)?.date).toBe(daysAgo(1).getTime());
	});

	it('caps the payload at the newest entries of the window', () => {
		const many = Array.from({ length: PULSE_ENTRY_LIMIT + 10 }, (_, index) =>
			entry(`e${index}`, 300 - index)
		);
		const model = buildPulseModel(many, { locale: 'en', now: NOW });
		const flat = flatEntries(model);

		expect(flat).toHaveLength(PULSE_ENTRY_LIMIT);
		expect(flat[0]?.slug).toBe('e10');
		expect(flat.at(-1)?.slug).toBe(`e${PULSE_ENTRY_LIMIT + 9}`);
	});

	it('renders month ticks across the window', () => {
		const model = buildPulseModel([], { locale: 'en', now: NOW });

		expect(model.months).toHaveLength(12);
		expect(model.months[0]?.label).toBeTruthy();
		const xs = model.months.map((month) => month.x);
		expect(xs).toEqual([...xs].sort((a, b) => a - b));
		expect(xs[0]).toBeGreaterThan(0);
		expect(xs.at(-1)).toBeLessThan(100);
	});

	it('renders an empty rail without dots when there is nothing to show', () => {
		const model = buildPulseModel([], { locale: 'en', now: NOW });

		expect(model.dots).toEqual([]);
		expect(model.months.length).toBeGreaterThan(0);
	});

	it('falls back to the wall clock when `now` is invalid', () => {
		const model = buildPulseModel([], { locale: 'en', now: new Date('nope') });

		expect(model.months.length).toBeGreaterThan(0);
		for (const month of model.months) expect(Number.isFinite(month.x)).toBe(true);
	});

	it('exposes the window length it actually bucketed', () => {
		expect(PULSE_WINDOW_MS).toBe(PULSE_WEEKS * 7 * 86_400_000);
	});
});

/**
 * Publishing model for the homepage's "recent" section.
 *
 * One year of publishing folded into weekly positions on a 0–100 rail: one
 * dot per active week, month ticks under the line, and the newest entries in
 * the list below. The rail is a scale, not a chart — no chart library, no
 * client-side data massaging. The whole model is computed on the server and
 * serialised into the page.
 */

export const PULSE_WEEKS = 52;
/** Hard cap on the serialised payload: the newest entries of the window. */
export const PULSE_ENTRY_LIMIT = 120;
/** Entries listed in a dot card before linking out to the timeline. */
export const PULSE_TIP_LIMIT = 5;
const PULSE_DAY_MS = 86_400_000;
const PULSE_WEEK_MS = 7 * PULSE_DAY_MS;
export const PULSE_WINDOW_MS = PULSE_WEEKS * PULSE_WEEK_MS;

export type PulseKind = 'post' | 'note';

/** A single publication on the rail. */
export interface PulseEntry {
	date: number;
	kind: PulseKind;
	/** Content language, used to build the canonical (prefixed) entry href. */
	lang: string;
	locked: boolean;
	slug: string;
	title: string;
}

/** One active week: a dot on the rail. */
export interface PulseDot {
	/** Publications inside the week; more than one fills the dot. */
	count: number;
	/** Latest publication in the week. */
	date: number;
	/** Oldest first, for the hover card and the derived recent list. */
	entries: PulseEntry[];
	/** Dot centre as a percentage of the rail width. */
	x: number;
}

export interface PulseMonth {
	label: string;
	/** Month start as a percentage of the rail width. */
	x: number;
}

export interface PulseModel {
	dots: PulseDot[];
	months: PulseMonth[];
}

/** Raw loader row; the builder normalises dates and drops stale rows. */
export interface PulseSourceEntry {
	kind: PulseKind;
	lang: string;
	locked?: boolean;
	publishedAt: Date | number;
	slug: string;
	title: string;
}

export interface PulseOptions {
	locale?: string;
	now?: Date;
}

const round = (value: number) => Math.round(value * 100) / 100;

function monthMarks(start: number, end: number, locale: string): PulseMonth[] {
	const labels = new Intl.DateTimeFormat(locale, { month: 'short' });
	const cursor = new Date(start);
	cursor.setHours(0, 0, 0, 0);
	cursor.setDate(1);
	// First boundary strictly after the window start.
	cursor.setMonth(cursor.getMonth() + 1);

	const marks: PulseMonth[] = [];
	while (cursor.getTime() <= end) {
		marks.push({
			label: labels.format(cursor),
			x: round(((cursor.getTime() - start) / (end - start)) * 100)
		});
		cursor.setMonth(cursor.getMonth() + 1);
	}
	return marks;
}

/**
 * Fold publications into the 52-week window ending at `now`.
 *
 * Dots sit at the centre of their week. Four posts on the same afternoon are
 * one week, one dot — the rail answers "when did this site ship?", not "how
 * many clicks does this chart have?".
 */
export function buildPulseModel(
	source: readonly PulseSourceEntry[],
	{ locale = 'en', now = new Date() }: PulseOptions = {}
): PulseModel {
	// A bad clock must not poison the whole rail with NaN geometry.
	const end = Number.isFinite(now.getTime()) ? now.getTime() : Date.now();
	const start = end - PULSE_WINDOW_MS;

	const entries: PulseEntry[] = (Array.isArray(source) ? source : [])
		.map((entry) => ({
			date: entry.publishedAt instanceof Date ? entry.publishedAt.getTime() : entry.publishedAt,
			kind: entry.kind,
			lang: entry.lang,
			locked: entry.locked ?? false,
			slug: entry.slug,
			title: entry.title
		}))
		.filter((entry) => Number.isFinite(entry.date) && entry.date >= start && entry.date <= end)
		.sort(
			(a, b) => a.date - b.date || a.kind.localeCompare(b.kind) || a.slug.localeCompare(b.slug)
		);

	// Keep the payload bounded: the rail only needs the newest slice of the year.
	const shown = entries.slice(-PULSE_ENTRY_LIMIT);

	const buckets: PulseDot[] = Array.from({ length: PULSE_WEEKS }, (_, index) => ({
		count: 0,
		date: 0,
		entries: [],
		x: round(((index + 0.5) / PULSE_WEEKS) * 100)
	}));

	for (const entry of shown) {
		const index = Math.min(PULSE_WEEKS - 1, Math.floor((entry.date - start) / PULSE_WEEK_MS));
		buckets[index].count += 1;
		buckets[index].date = entry.date;
		buckets[index].entries.push(entry);
	}

	return {
		dots: buckets.filter((bucket) => bucket.count > 0),
		months: monthMarks(start, end, locale)
	};
}

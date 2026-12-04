import { and, desc, eq } from 'drizzle-orm';
import { getLocale } from '$lib/paraglide/runtime';
import { db } from '$lib/server/db';
import { posts } from '$lib/server/db/content';
import { getOption } from '$lib/server/config/options-registry';
import { listNoteSummaries } from '$lib/server/services/notes';
import { visiblePostCondition } from '$lib/server/services/post-visibility';
import { formatDate } from '$lib/utils/i18n';
import { noteDateLabel, noteDisplayTimeZone } from '$lib/utils/note-date';
import type { PageServerLoad } from './$types';

export interface TimelineItem {
	kind: 'post' | 'note';
	slug: string;
	title: string;
	date: string;
	day: string;
	dateTime: string;
	/** Password-gated notes keep their lock marker in the stream. */
	locked: boolean;
}

interface TimelineMonth {
	month: number;
	label: string;
	items: TimelineItem[];
}

interface TimelineYear {
	year: number;
	count: number;
	months: TimelineMonth[];
}

/**
 * Timeline: one chronological stream over the content types. `?type=post` /
 * `?type=note` filter it; anything else (default, `all`, `memory`) shows
 * everything currently wired. Gated notes carry their lock marker.
 */
export const load: PageServerLoad = async ({ url }) => {
	const lang = getLocale();
	const now = new Date();
	const siteTz = await getOption('site.timezone');
	const requested = url.searchParams.get('type');
	const type = requested === 'post' || requested === 'note' ? requested : 'all';

	const postRows =
		type === 'note'
			? []
			: await db
					.select({ slug: posts.slug, title: posts.title, publishedAt: posts.publishedAt })
					.from(posts)
					.where(and(eq(posts.lang, lang), visiblePostCondition(now)))
					.orderBy(desc(posts.publishedAt), desc(posts.id));
	const noteRows = type === 'post' ? [] : await listNoteSummaries(lang, { now });

	const items: Array<
		Omit<TimelineItem, 'date' | 'day' | 'dateTime'> & {
			tz: string | null;
			publishedAt: Date;
		}
	> = [
		...postRows.flatMap((row) =>
			row.publishedAt
				? [
						{
							kind: 'post' as const,
							slug: row.slug,
							title: row.title,
							locked: false,
							tz: null,
							publishedAt: row.publishedAt
						}
					]
				: []
		),
		...noteRows.map((row) => ({
			kind: 'note' as const,
			slug: row.slug,
			title: row.title,
			locked: row.locked,
			tz: row.tz,
			publishedAt: row.publishedAt
		}))
	]
		// Deterministic across equal timestamps: notes before posts, then slug — the
		// concatenation order must not leak into output. Mirrors the mega-menu
		// tie-break in `loadTimelineMegaData`.
		.sort(
			(a, b) =>
				b.publishedAt.getTime() - a.publishedAt.getTime() ||
				a.kind.localeCompare(b.kind) ||
				a.slug.localeCompare(b.slug)
		);

	const dateFormatters = new Map<string, Intl.DateTimeFormat>();
	const monthFormatter = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' });
	const groupedItems = new Map<number, Map<number, TimelineItem[]>>();

	for (const { publishedAt, tz, ...item } of items) {
		const timeZone = item.kind === 'note' ? noteDisplayTimeZone(tz, siteTz) : undefined;
		const formatterKey = timeZone ?? '';
		let formatter = dateFormatters.get(formatterKey);
		if (!formatter) {
			formatter = new Intl.DateTimeFormat(lang, {
				year: 'numeric',
				month: 'numeric',
				day: 'numeric',
				...(timeZone ? { timeZone } : {})
			});
			dateFormatters.set(formatterKey, formatter);
		}

		const parts = formatter.formatToParts(publishedAt);
		const yearPart = parts.find((part) => part.type === 'year')?.value;
		const monthPart = parts.find((part) => part.type === 'month')?.value;
		const dayPart = parts.find((part) => part.type === 'day')?.value;
		if (!yearPart || !monthPart || !dayPart) {
			throw new Error('Unable to derive timeline calendar date');
		}

		const year = Number(yearPart);
		const month = Number(monthPart);
		const day = Number(dayPart);
		const dateTime = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
		const timelineItem: TimelineItem = {
			...item,
			date: item.kind === 'note' ? noteDateLabel(publishedAt, tz, siteTz) : formatDate(publishedAt),
			day: String(day).padStart(2, '0'),
			dateTime
		};

		let months = groupedItems.get(year);
		if (!months) {
			months = new Map();
			groupedItems.set(year, months);
		}
		const monthItems = months.get(month) ?? [];
		monthItems.push(timelineItem);
		months.set(month, monthItems);
	}

	const years: TimelineYear[] = [...groupedItems.entries()]
		.sort(([yearA], [yearB]) => yearB - yearA)
		.map(([year, months]) => {
			const monthGroups = [...months.entries()]
				.sort(([monthA], [monthB]) => monthB - monthA)
				.map(([month, monthItems]) => ({
					month,
					label: monthFormatter.format(new Date(Date.UTC(year, month - 1, 1))),
					items: monthItems
				}));

			return {
				year,
				count: monthGroups.reduce((total, month) => total + month.items.length, 0),
				months: monthGroups
			};
		});

	return {
		type,
		totalCount: items.length,
		years
	};
};

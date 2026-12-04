import { and, desc, gte, inArray } from 'drizzle-orm';
import { locales } from '$lib/paraglide/runtime';
import { db } from '$lib/server/db';
import { notes, posts } from '$lib/server/db/content';
import { PULSE_ENTRY_LIMIT, PULSE_WINDOW_MS, type PulseSourceEntry } from '$lib/utils/pulse';
import { visibleNoteCondition } from './note-visibility';
import { visiblePostCondition } from './post-visibility';

/**
 * Homepage pulse read path: the site's published output over the pulse
 * window, across every content language.
 *
 * The pulse is a site-level vital sign, not a per-locale reading: the
 * homepage is locale-free, so pinning the chart to the request locale would
 * show a flatline to a reader whose cookie points at a language with no
 * entries yet. Each entry keeps its own `lang` so the model can build the
 * canonical `/{lang}/...` link.
 *
 * Both reads are capped at the shared payload limit, newest first. The model
 * trims the merged rows again, so a busy year never ships an unbounded page
 * payload.
 */
export async function loadPulseEntries(now: Date = new Date()): Promise<PulseSourceEntry[]> {
	const at = Number.isFinite(now.getTime()) ? now : new Date();
	const since = new Date(at.getTime() - PULSE_WINDOW_MS);
	const langs = [...locales];

	const [postRows, noteRows] = await Promise.all([
		db
			.select({
				lang: posts.lang,
				slug: posts.slug,
				title: posts.title,
				publishedAt: posts.publishedAt
			})
			.from(posts)
			.where(
				and(inArray(posts.lang, langs), visiblePostCondition(at), gte(posts.publishedAt, since))
			)
			.orderBy(desc(posts.publishedAt), desc(posts.id))
			.limit(PULSE_ENTRY_LIMIT),
		db
			.select({
				lang: notes.lang,
				slug: notes.slug,
				title: notes.title,
				publishedAt: notes.publishedAt,
				passwordHash: notes.passwordHash
			})
			.from(notes)
			.where(
				and(inArray(notes.lang, langs), visibleNoteCondition(at), gte(notes.publishedAt, since))
			)
			.orderBy(desc(notes.publishedAt), desc(notes.id))
			.limit(PULSE_ENTRY_LIMIT)
	]);

	return [
		...postRows.flatMap((row) =>
			row.publishedAt
				? [
						{
							kind: 'post' as const,
							lang: row.lang,
							slug: row.slug,
							title: row.title,
							publishedAt: row.publishedAt,
							locked: false
						}
					]
				: []
		),
		...noteRows.flatMap((row) =>
			row.publishedAt
				? [
						{
							kind: 'note' as const,
							lang: row.lang,
							slug: row.slug,
							title: row.title,
							publishedAt: row.publishedAt,
							locked: row.passwordHash !== null
						}
					]
				: []
		)
	];
}

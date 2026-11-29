import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
// Type-only: the module never owns a connection - the executor is injected, so
// node scripts and route loaders can share it without loading the pool twice.
import type { db } from '../db/index.ts';
import { postRelatedPosts, posts } from '../db/content/index.ts';
import { visiblePostCondition } from './post-visibility.ts';
import { isUuid } from '../../utils/uuid.ts';

/**
 * Related posts ("read next") for one article.
 *
 * `post_related_posts` is an ordered, author-picked edge list
 * (`post_id -> related_post_id`, `position` ascending). Two readers:
 *
 * - the editor (admin) stores the exact order the author sees;
 * - the public detail page only ever returns *visible* targets, prefers the
 *   reader's language and hides the section when nothing is visible.
 *
 * The table has `on delete cascade` on both edges, so deleting either side
 * removes the rows; the service still filters unknown ids on write, because a
 * target can disappear between the page load and the submit.
 */

/** Transaction-or-db executor (same structural shape as file-references). */
export type RelatedExecutor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Upper bound on one article's list; the editor shows the same cap. */
export const MAX_RELATED_POSTS = 6;

/** Public page slot count. */
export const PUBLIC_RELATED_LIMIT = 3;

export interface RelatedSelectionRow {
	id: string;
	title: string;
	slug: string;
	lang: string;
	status: string;
	position: number;
}

export interface RelatedCandidateRow {
	id: string;
	title: string;
	slug: string;
	lang: string;
	status: string;
}

export interface PublicRelatedRow {
	slug: string;
	title: string;
	summary: string | null;
	lang: string;
}

/**
 * The submitted ids, in the author's order: trim, drop blanks/self/duplicates
 * and anything that is not a uuid (a malformed id must never reach the uuid
 * column - Postgres answers 22P02 and the action would 500), then cap.
 */
export function normalizeRelatedIds(postId: string, ids: readonly string[]): string[] {
	const seen = new Set<string>();
	for (const raw of ids) {
		const id = String(raw ?? '').trim();
		if (!isUuid(id) || id === postId || seen.has(id)) continue;
		seen.add(id);
		if (seen.size === MAX_RELATED_POSTS) break;
	}
	return [...seen];
}

/**
 * The author's current list, in `position` order. Rows whose target vanished
 * cannot appear (the inner join drops them), which is exactly what the editor
 * should display.
 */
export async function readRelatedSelection(
	executor: RelatedExecutor,
	postId: string
): Promise<RelatedSelectionRow[]> {
	return executor
		.select({
			id: posts.id,
			title: posts.title,
			slug: posts.slug,
			lang: posts.lang,
			status: posts.status,
			position: postRelatedPosts.position
		})
		.from(postRelatedPosts)
		.innerJoin(posts, eq(postRelatedPosts.relatedPostId, posts.id))
		.where(eq(postRelatedPosts.postId, postId))
		.orderBy(asc(postRelatedPosts.position), asc(posts.title));
}

/**
 * Posts the editor may point at: everything but the article itself and the
 * trash, same language first so the common case is the top of the list.
 */
export async function listRelatedCandidates(
	executor: RelatedExecutor,
	postId: string,
	lang: string,
	limit = 100
): Promise<RelatedCandidateRow[]> {
	return executor
		.select({
			id: posts.id,
			title: posts.title,
			slug: posts.slug,
			lang: posts.lang,
			status: posts.status
		})
		.from(posts)
		.where(and(ne(posts.id, postId), ne(posts.status, 'trash')))
		.orderBy(sql`case when ${posts.lang} = ${lang} then 0 else 1 end`, asc(posts.title))
		.limit(limit);
}

/**
 * Replaces the list atomically. Ids that no longer resolve to a post row are
 * dropped rather than failing the save (a concurrent delete is not the
 * author's error). Returns the ids actually stored, in order.
 */
export async function saveRelatedSelection(
	executor: RelatedExecutor,
	postId: string,
	ids: readonly string[]
): Promise<string[]> {
	const wanted = normalizeRelatedIds(postId, ids);
	const existing = wanted.length
		? await executor.select({ id: posts.id }).from(posts).where(inArray(posts.id, wanted))
		: [];
	const known = new Set(existing.map((row) => row.id));
	// Keep the submitted order, not the select's order.
	const kept = wanted.filter((id) => known.has(id));

	await executor.transaction(async (tx) => {
		await tx.delete(postRelatedPosts).where(eq(postRelatedPosts.postId, postId));
		if (kept.length > 0) {
			await tx
				.insert(postRelatedPosts)
				.values(kept.map((relatedPostId, position) => ({ postId, relatedPostId, position })));
		}
	});
	return kept;
}

/**
 * Public read: visible targets only (published, or scheduled and due), the
 * reader's language first, then the author's order. `limit` keeps the section
 * a reading suggestion rather than a second archive.
 */
export async function readRelatedForPublic(
	executor: RelatedExecutor,
	options: { postId: string; lang: string; limit?: number; now?: Date }
): Promise<PublicRelatedRow[]> {
	const { postId, lang, limit = PUBLIC_RELATED_LIMIT, now = new Date() } = options;
	return executor
		.select({
			slug: posts.slug,
			title: posts.title,
			summary: posts.summary,
			lang: posts.lang
		})
		.from(postRelatedPosts)
		.innerJoin(posts, eq(postRelatedPosts.relatedPostId, posts.id))
		.where(and(eq(postRelatedPosts.postId, postId), visiblePostCondition(now)))
		.orderBy(
			sql`case when ${posts.lang} = ${lang} then 0 else 1 end`,
			asc(postRelatedPosts.position),
			desc(posts.publishedAt)
		)
		.limit(limit);
}

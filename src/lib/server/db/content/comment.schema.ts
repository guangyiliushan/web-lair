import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
	boolean,
	check,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uuid
} from 'drizzle-orm/pg-core';
import { user } from '../auth.schema.ts';
import { notes } from './note.schema.ts';
import { pages } from './page.schema.ts';
import { posts } from './post.schema.ts';
import type { CommentAnchor } from '$lib/utils/comment-anchor';

/**
 * Comment threads with an exclusive-arc target: exactly
 * one of post_id / note_id / page_id is set, enforced by CHECK
 * (num_nonnulls(...) = 1) instead of the old ref_type/ref_id pair.
 *
 * Two axes are kept separate on purpose: `state` is the
 * moderation decision (pending/approved/rejected) while `is_deleted` /
 * `deleted_at` express removal.
 *
 * Types: the arc columns are uuid like their targets; `reader_id` /
 * `reviewed_by` point at the auth tables and therefore remain text
 * permanently.
 */
export const comments = pgTable(
	'comments',
	{
		id: uuid('id')
			.primaryKey()
			.default(sql`uuidv7()`)
			.notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		postId: uuid('post_id').references(() => posts.id, { onDelete: 'cascade' }),
		noteId: uuid('note_id').references(() => notes.id, { onDelete: 'cascade' }),
		pageId: uuid('page_id').references(() => pages.id, { onDelete: 'cascade' }),
		author: text('author'),
		mail: text('mail'),
		url: text('url'),
		text: text('text').notNull(),
		// Editorial language of the comment body. NULL means "unlabelled"
		// and is read as "any language"; existing rows are never backfilled.
		lang: text('lang'),
		state: text('state').notNull().default('pending'),
		reviewedBy: text('reviewed_by').references(() => user.id, { onDelete: 'set null' }),
		reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
		parentCommentId: uuid('parent_comment_id').references((): AnyPgColumn => comments.id, {
			onDelete: 'cascade'
		}),
		rootCommentId: uuid('root_comment_id').references((): AnyPgColumn => comments.id, {
			onDelete: 'cascade'
		}),
		replyCount: integer('reply_count').notNull().default(0),
		latestReplyAt: timestamp('latest_reply_at', { withTimezone: true }),
		isDeleted: boolean('is_deleted').notNull().default(false),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		ip: text('ip'),
		agent: text('agent'),
		pin: boolean('pin').notNull().default(false),
		location: text('location'),
		isWhisper: boolean('is_whisper').notNull().default(false),
		avatar: text('avatar'),
		authProvider: text('auth_provider'),
		meta: jsonb('meta').$type<Record<string, unknown> | null>(),
		readerId: text('reader_id').references(() => user.id, { onDelete: 'set null' }),
		editedAt: timestamp('edited_at', { withTimezone: true }),
		// Type-only narrowing: `$type` is a TS-level annotation and
		// produces no DDL, so the anchor contract lives in the application layer.
		anchor: jsonb('anchor').$type<CommentAnchor | null>(),
		isOwnerReply: boolean('is_owner_reply').notNull().default(false),
		countryCode: text('country_code'),
		// The region the deployment's edge resolved at request
		// time. Only set when `comments.privacy.collectCountry` is on; cleared
		// by the retention job. The raw IP is never stored (`ip` stays null).
		regionCode: text('region_code')
	},
	(table) => [
		check(
			'comments_ref_exclusive_check',
			sql`num_nonnulls(${table.postId}, ${table.noteId}, ${table.pageId}) = 1`
		),
		check('comments_state_check', sql`${table.state} in ('pending', 'approved', 'rejected')`),
		check(
			'comments_lang_check',
			sql`${table.lang} is null or ${table.lang} in ('en', 'zh-cn', 'ja')`
		),
		// The two removal markers must agree (mirrors user_profiles.deleted_at).
		check(
			'comments_deleted_at_check',
			sql`(${table.isDeleted}) = (${table.deletedAt} is not null)`
		),
		index('comments_post_thread_idx')
			.on(table.postId, table.parentCommentId, table.pin, table.createdAt)
			.where(sql`${table.postId} is not null`),
		index('comments_root_idx').on(table.rootCommentId, table.createdAt),
		index('comments_reader_idx').on(table.readerId),
		// Self-referential FK cascade needs a leading index on the child column.
		index('comments_parent_idx')
			.on(table.parentCommentId)
			.where(sql`${table.parentCommentId} is not null`),
		// Every CASCADE / SET NULL FK on this table gets a partial leading index:
		// deleting a note/page or a user must not scan the table.
		index('comments_note_idx')
			.on(table.noteId)
			.where(sql`${table.noteId} is not null`),
		// Note thread query shape (mirrors the post thread index).
		index('comments_note_thread_idx')
			.on(table.noteId, table.parentCommentId, table.pin, table.createdAt)
			.where(sql`${table.noteId} is not null`),
		index('comments_page_idx')
			.on(table.pageId)
			.where(sql`${table.pageId} is not null`),
		// Pages thread query shape (mirrors the note/post thread index).
		index('comments_page_thread_idx')
			.on(table.pageId, table.parentCommentId, table.pin, table.createdAt)
			.where(sql`${table.pageId} is not null`),
		// Language-filtered page comments: live rows only, so the partial
		// predicate keeps tombstones out of the read path.
		index('comments_page_lang_idx')
			.on(table.pageId, table.lang)
			.where(sql`${table.pageId} is not null and ${table.isDeleted} = false`),
		index('comments_reviewed_by_idx')
			.on(table.reviewedBy)
			.where(sql`${table.reviewedBy} is not null`),
		// Review queue lists only the pending state - partial index.
		index('comments_review_idx')
			.on(table.state, table.createdAt)
			.where(sql`${table.state} = 'pending'`)
	]
);

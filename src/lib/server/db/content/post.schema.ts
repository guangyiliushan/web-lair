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
	uniqueIndex,
	uuid
} from 'drizzle-orm/pg-core';
import { categories } from './category.schema.ts';
import { user } from '../auth.schema.ts';
import type { ContentLicenseOverride } from '../../../utils/content-license.ts';

/** AI-line meta contract: per-post translation / AI settings. */
export interface PostsMeta {
	translate?: { mode?: 'auto' | 'review' | 'manual'; targets?: string[] };
	aiGen?: { level: 'none' | 'assist' | 'generated' };
	license?: ContentLicenseOverride;
	[key: string]: unknown;
}

/**
 * Posts are multi-language: `lang` + `translation_group` + `unique(lang,
 * slug)` + `unique(translation_group, lang)`; the default language is `en`.
 * Visibility is a status machine with a single `published_at` (scheduling =
 * future value, read side judges lazily).
 */
export const posts = pgTable(
	'posts',
	{
		id: uuid('id')
			.primaryKey()
			.default(sql`uuidv7()`)
			.notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).$onUpdate(() => new Date()),
		title: text('title').notNull(),
		slug: text('slug').notNull(),
		content: text('content'),
		contentFormat: text('content_format').notNull().default('markdown'),
		summary: text('summary'),
		images: jsonb('images').$type<string[] | null>(),
		meta: jsonb('meta').$type<PostsMeta | null>(),
		status: text('status').notNull().default('draft'),
		publishedAt: timestamp('published_at', { withTimezone: true }),
		version: integer('version').notNull().default(0),
		lang: text('lang').notNull().default('en'),
		translationGroup: uuid('translation_group')
			.notNull()
			.default(sql`uuidv7()`),
		translatedFromPostId: uuid('translated_from_post_id').references((): AnyPgColumn => posts.id, {
			onDelete: 'set null'
		}),
		translationOrigin: text('translation_origin'),
		// AI provenance (two axes: how much of the *writing* was AI, and which
		// parts it helped with). Image-level AI claims live on the asset in the
		// media pipeline, not on the article. Nullable = the author chose not to
		// disclose; null is never treated as "none".
		writingOrigin: text('writing_origin'),
		aiHelp: text('ai_help').array(),
		provenanceSource: text('provenance_source'),
		provenanceUpdatedAt: timestamp('provenance_updated_at', { withTimezone: true }),
		provenanceUpdatedBy: text('provenance_updated_by').references(() => user.id, {
			onDelete: 'set null'
		}),
		categoryId: uuid('category_id')
			.notNull()
			.references(() => categories.id, { onDelete: 'restrict' }),
		copyright: boolean('copyright').notNull().default(true),
		readCount: integer('read_count').notNull().default(0),
		likeCount: integer('like_count').notNull().default(0),
		pinAt: timestamp('pin_at', { withTimezone: true }),
		allowComment: boolean('allow_comment').notNull().default(true)
	},
	(table) => [
		check(
			'posts_status_check',
			sql`${table.status} in ('draft', 'scheduled', 'published', 'trash')`
		),
		check('posts_content_format_check', sql`${table.contentFormat} in ('markdown')`),
		check('posts_lang_check', sql`${table.lang} in ('en', 'zh-cn', 'ja')`),
		check(
			'posts_translation_origin_check',
			sql`${table.translationOrigin} in ('human', 'ai', 'machine')`
		),
		check(
			'posts_writing_origin_check',
			sql`${table.writingOrigin} in ('none', 'assist', 'mostly_ai', 'ai_full')`
		),
		check(
			'posts_provenance_source_check',
			sql`${table.provenanceSource} in ('author', 'c2pa', 'import')`
		),
		check(
			'posts_provenance_source_by_check',
			sql`${table.provenanceUpdatedBy} is null or ${table.provenanceSource} is not null`
		),
		uniqueIndex('posts_lang_slug_uniq').on(table.lang, table.slug),
		uniqueIndex('posts_translation_group_lang_uniq').on(table.translationGroup, table.lang),
		index('posts_updated_at_idx').on(table.updatedAt),
		index('posts_created_at_idx').on(table.createdAt),
		index('posts_category_id_idx').on(table.categoryId),
		// Front-end lists filter by language first.
		index('posts_status_pin_published_idx').on(
			table.lang,
			table.status,
			table.pinAt.desc().nullsLast(),
			table.publishedAt.desc()
		),
		index('posts_category_status_published_idx').on(
			table.categoryId,
			table.lang,
			table.status,
			table.pinAt.desc().nullsLast(),
			table.publishedAt.desc()
		),
		// A SET NULL FK needs a leading (partial) index.
		index('posts_translated_from_idx')
			.on(table.translatedFromPostId)
			.where(sql`${table.translatedFromPostId} is not null`),
		index('posts_provenance_updated_by_idx')
			.on(table.provenanceUpdatedBy)
			.where(sql`${table.provenanceUpdatedBy} is not null`),
		// Exactly one source row per translation group (fail-closed DB
		// backstop); "at least one source" and "no chained translations" stay
		// application-level checks + test nails.
		uniqueIndex('posts_group_source_uniq')
			.on(table.translationGroup)
			.where(sql`${table.translatedFromPostId} is null`)
	]
);

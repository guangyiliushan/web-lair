import { readSchemaSql } from '$lib/server/db/migration-folders';
import { describe, expect, it } from 'vitest';

/**
 * Schema contract: `comments.lang` is an optional editorial label.
 *
 * NULL means "unlabelled" and the read side treats it as "any language", so
 * the column must stay nullable, defaultless and free of backfills. These
 * assertions pin the regenerated single baseline, not the TS table object.
 * Read the whole append-built schema: the newest folder holds only its own
 * addition, so the baseline DDL is invisible through `latestMigrationFolder`.
 */
const BASELINE = readSchemaSql();
const TABLE_START = BASELINE.indexOf('CREATE TABLE "comments"');
const TABLE_BLOCK = BASELINE.slice(
	TABLE_START,
	BASELINE.indexOf('--> statement-breakpoint', TABLE_START)
);

describe('comment language baseline (W5)', () => {
	it('adds lang as a nullable, defaultless column', () => {
		expect(TABLE_BLOCK).toContain('"lang" text,');
		expect(TABLE_BLOCK).not.toMatch(/"lang" text (default|not null)/);
	});

	it('whitelists en/zh-cn/ja only when non-null', () => {
		expect(TABLE_BLOCK).toContain(
			'CONSTRAINT "comments_lang_check" CHECK ("lang" is null or "lang" in (\'en\', \'zh-cn\', \'ja\'))'
		);
	});

	it('indexes live page comments by (page_id, lang)', () => {
		expect(BASELINE).toMatch(
			/CREATE INDEX "comments_page_lang_idx" ON "comments" \("page_id","lang"\) WHERE "page_id" is not null and "is_deleted" = false/
		);
	});
});

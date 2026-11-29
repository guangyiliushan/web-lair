import { readFileSync } from 'node:fs';
import { readMigrationFolders, readSchemaSql } from '$lib/server/db/migration-folders';
import { describe, expect, it } from 'vitest';

/**
 * Migration teeth: the retry columns must exist with the exact defaults the
 * drain relies on.
 *
 * The single-baseline rebuild folded every historic migration (including the
 * one that added these columns) now lives in `0000_baseline.sql`, so the
 * invariants are asserted against the folded DDL and the single journal entry
 * rather than a per-migration file. A fresh database never contains legacy
 * delivery rows, so the old backfill statement has no counterpart here.
 */
// The whole append-built schema: the newest folder holds only its own
// addition, so the baseline DDL is invisible through latestMigrationFolder.
const BASELINE = readSchemaSql();
const TABLE_START = BASELINE.indexOf('CREATE TABLE "webhook_deliveries"');
const TABLE_BLOCK = BASELINE.slice(
	TABLE_START,
	BASELINE.indexOf('--> statement-breakpoint', TABLE_START)
);

describe('webhook delivery retry schema (baseline)', () => {
	it('defines attempt_count as a non-null defaulted column', () => {
		expect(TABLE_BLOCK).toContain('"attempt_count" integer DEFAULT 0 NOT NULL');
	});

	it('defines next_attempt_at with a now() default', () => {
		expect(TABLE_BLOCK).toContain(
			'"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL'
		);
	});

	it('keeps the non-negative attempt invariant', () => {
		expect(TABLE_BLOCK).toContain('"webhook_deliveries_attempt_count_check"');
		expect(TABLE_BLOCK).toContain('"attempt_count" >= 0');
	});

	it('indexes the due query (status, next_attempt_at)', () => {
		expect(BASELINE).toMatch(
			/CREATE INDEX "webhook_deliveries_due_idx".*\("status","next_attempt_at"\)/
		);
	});

	it('keeps the folded DDL in the pinned baseline folder', () => {
		// Append policy: folder 1 is the pinned CREATE-only baseline, every
		// later folder is an addition. The retry DDL must live in folder 1
		// (a fresh database gets it there, not from an append).
		const folders = readMigrationFolders();
		expect(folders.length).toBeGreaterThanOrEqual(1);
		expect(folders[0].name).toBe('20261129014437_baseline');
		const baselineFolderSql = readFileSync(folders[0].sqlPath, 'utf8');
		expect(baselineFolderSql).toContain('"attempt_count" integer DEFAULT 0 NOT NULL');
		expect(baselineFolderSql).toContain('CREATE INDEX "webhook_deliveries_due_idx"');
		// The fold must not have dropped earlier work: the comments column from
		// the comments migration and the retry columns both survive in the baseline.
		expect(BASELINE).toMatch(/CREATE TABLE "comments" \([\s\S]*?"region_code"/);
		expect(TABLE_BLOCK).toContain('"attempt_count"');
		expect(TABLE_BLOCK).toContain('"next_attempt_at"');
		expect(BASELINE).toContain('CREATE INDEX "webhook_deliveries_due_idx"');
	});
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
const BASELINE = readFileSync(
	fileURLToPath(new URL('../../../../../drizzle/0000_baseline.sql', import.meta.url)),
	'utf8'
);
const JOURNAL = readFileSync(
	fileURLToPath(new URL('../../../../../drizzle/meta/_journal.json', import.meta.url)),
	'utf8'
);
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

	it('is registered as the single baseline entry with a root snapshot', () => {
		const entries = JSON.parse(JOURNAL).entries as Array<{ idx: number; tag: string }>;
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ idx: 0, tag: '0000_baseline' });

		const snapshot = JSON.parse(
			readFileSync(
				fileURLToPath(new URL('../../../../../drizzle/meta/0000_snapshot.json', import.meta.url)),
				'utf8'
			)
		) as {
			prevId: string;
			tables: Record<
				string,
				{ columns: Record<string, unknown>; indexes: Record<string, unknown> }
			>;
		};
		expect(snapshot.prevId).toBe('00000000-0000-0000-0000-000000000000');

		// The fold must not have dropped earlier work: the comments column from
		// the comments migration and the retry columns both survive in the baseline.
		expect(snapshot.tables['public.comments'].columns).toHaveProperty('region_code');
		const delivery = snapshot.tables['public.webhook_deliveries'];
		expect(delivery.columns).toHaveProperty('attempt_count');
		expect(delivery.columns).toHaveProperty('next_attempt_at');
		expect(delivery.indexes).toHaveProperty('webhook_deliveries_due_idx');
	});
});

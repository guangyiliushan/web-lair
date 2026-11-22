import { sql } from 'drizzle-orm';
import { check, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Job script source of truth: one row per job name, holding the TypeScript
 * source that is materialized to a content-addressed temp directory and
 * imported at run time.
 *
 * `name` is the identity (not a surrogate uuid): it is already unique, stable
 * and the lookup key, so the primary key costs no extra column or index.
 * `content_hash` is the sha256 of `code` and is re-checked before every load;
 * `builtin_hash` records which shipped version the row was forked from, and
 * `dismissed_hashes` suppresses "upstream changed" prompts for versions the
 * owner has already reviewed. There is intentionally no `updated_by`: the
 * activities ledger is the audit record, and duplicating it here would drift.
 */
export const jobScripts = pgTable(
	'job_scripts',
	{
		name: text('name').primaryKey().notNull(),
		/** TypeScript module source (bounded by the code size CHECK). */
		code: text('code').notNull(),
		/** sha256(code) as lowercase hex; verified before materialization. */
		contentHash: text('content_hash').notNull(),
		/** Hash of the built-in version this row was forked from, if any. */
		builtinHash: text('builtin_hash'),
		/** When the owner forked the built-in script into this row. */
		forkedAt: timestamp('forked_at', { withTimezone: true }),
		/** Built-in hashes whose update prompt was dismissed. */
		dismissedHashes: jsonb('dismissed_hashes')
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'::jsonb`),
		/** Per-script timeout override; null falls back to the job default. */
		timeoutMs: integer('timeout_ms'),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
	},
	(table) => [
		// Lone names must stay URL/path-safe (they become file names when
		// materialized) and short enough for a temp path component.
		check(
			'job_scripts_name_check',
			sql`${table.name} ~ '^[a-z0-9][a-z0-9.-]*$' and octet_length(${table.name}) <= 64`
		),
		// 256 KiB of source is far above any real script and keeps every row
		// well inside TOAST's practical range for the read path.
		check('job_scripts_code_size_check', sql`octet_length(${table.code}) <= 262144`),
		check('job_scripts_content_hash_check', sql`${table.contentHash} ~ '^[0-9a-f]{64}$'`),
		check(
			'job_scripts_builtin_hash_check',
			sql`${table.builtinHash} is null or ${table.builtinHash} ~ '^[0-9a-f]{64}$'`
		),
		// The loader treats this as a set; a non-array would silently disable
		// the already-reviewed suppression instead of failing loudly.
		check(
			'job_scripts_dismissed_shape_check',
			sql`jsonb_typeof(${table.dismissedHashes}) = 'array'`
		),
		// Timeout override stays between 5 s and 1 h; outside that range the
		// scheduler's own bounds no longer apply to the run.
		check(
			'job_scripts_timeout_check',
			sql`${table.timeoutMs} is null or (${table.timeoutMs} >= 5000 and ${table.timeoutMs} <= 3600000)`
		)
	]
);

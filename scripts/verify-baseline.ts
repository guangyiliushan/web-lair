// scripts/verify-baseline.ts
//
// Unified baseline gate: (a) every Drizzle v1 migration folder, parsed as one
// concatenated schema, against the hard
// contract (table set, counts, naming rules, junction composite PKs,
// constraint/predicate pins, retired tables); (b) the target database against
// the parsed baseline (table/column/index/check/FK inventories, FK leading
// indexes, migration ledger hash) - only when DATABASE_URL is set.
// Phase A (default) is read-only and degrades to file checks without a
// database. Phase B (--write-probes) drives the constraint teeth from a single
// rolled-back transaction: run it on throwaway databases only (it consumes
// identity numbers that rollback does not restore).
//
// Usage: `pnpm ops db verify-baseline` (phase A, DATABASE_URL optional);
// `pnpm ops db verify-baseline --write-probes` (A + probes, throwaway DB).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { readMigrationFolders } from '../src/lib/server/db/migration-folders.ts';

const DB_URL = process.env.DATABASE_URL ?? null;
const WRITE_PROBES = process.argv.includes('--write-probes');
const unknownArgs = process.argv.slice(2).filter((a) => a !== '--write-probes');
if (unknownArgs.length > 0) {
	console.error(
		`✗ unknown arguments: ${unknownArgs.join(', ')} (only --write-probes is supported)`
	);
	process.exit(2);
}

const MIGRATION_FOLDERS = readMigrationFolders(
	fileURLToPath(new URL('../drizzle', import.meta.url))
);
// Append policy (M8-06 onward): schema additions append a migration folder
// instead of regenerating the baseline, so live databases just run `migrate`.
// The pinned CREATE-only baseline is the FIRST folder (its name and hash only
// change on a deliberate squash window); the newest folder is what a fresh
// ledger row must match. Every future append MUST bump
// EXPECTED_MIGRATION_FOLDERS and the EXPECTED counts below in the same change
// (asserted in fileChecks, so a stray folder fails even without a database).
// 2026-11-28: the three appends after the M8 baseline were squashed back into
// folder 1 (note cover, notification secrets, abc_night) — EXPECTED_MIGRATION_FOLDERS=1.
// The folder name is `<YYYYMMDDHHMMSS>_baseline`: the 14-digit prefix is a v1
// migrator requirement (it slices `created_at` out of the name), the name part
// stays generic — no branch/task/design words in migration identities.
const BASELINE = MIGRATION_FOLDERS[0];
const LATEST = MIGRATION_FOLDERS[MIGRATION_FOLDERS.length - 1];
const EXPECTED_MIGRATION_FOLDERS = 1;
const VISUALIZER_PATH = fileURLToPath(new URL('../.drizzle/visualizer.json', import.meta.url));

const EXPECTED = { tables: 60, indexes: 138, checks: 138, fks: 63, uuidv7: 40 };

const EXPECTED_TABLE_NAMES: string[] = [
	'account',
	'activities',
	'ai_agent_conversations',
	'ai_agent_memories',
	'ai_agent_messages',
	'ai_agent_proposals',
	'ai_model_pool',
	'ai_providers',
	'ai_provider_secrets',
	'ai_usage',
	'categories',
	'comment_moderation_events',
	'comments',
	'drafts',
	'email_suppressions',
	'file_references',
	'files',
	'glossary_terms',
	'home_hero',
	'invitation',
	'job_runs',
	'job_schedules',
	'job_scripts',
	'link_prechecks',
	'links',
	'member',
	'moments',
	'notes',
	'notification_deliveries',
	'notification_secrets',
	'options',
	'organization',
	'pages',
	'passkey',
	'photo_tags',
	'photos',
	'post_related_posts',
	'post_revisions',
	'post_tags',
	'posts',
	'projects',
	'quotes',
	'session',
	'site_identity',
	'slug_trackers',
	'storage_secrets',
	'subscriptions',
	'summaries',
	'tags',
	'thoughts',
	'topics',
	'transcripts',
	'translations',
	'two_factor',
	'user',
	'user_profiles',
	'verification',
	'webhook_deliveries',
	'webhook_secrets',
	'webhooks'
];

/** Nullable audit links: deliberately not indexed (low cardinality). */
const MIGRATION_FK_INDEX_GAPS = [
	// drizzle v1 emits these references inline (unnamed), so Postgres derives
	// the `_fkey` suffix; the v0 migration declared them as `_fk`.
	'ai_provider_secrets.ai_provider_secrets_updated_by_user_id_fkey',
	'webhook_secrets.webhook_secrets_updated_by_user_id_fkey',
	'home_hero.home_hero_updated_by_user_id_fkey',
	'site_identity.site_identity_updated_by_user_id_fkey',
	'storage_secrets.storage_secrets_updated_by_user_id_fkey',
	'notification_secrets.notification_secrets_updated_by_user_id_fkey'
];

const OFFICIAL_GENERATED_TABLES = new Set([
	'account',
	'invitation',
	'member',
	'organization',
	'passkey',
	'session',
	'two_factor',
	'user',
	'verification'
]);

/** Inline (tool-named) UNIQUE constraints allowed to skip the `_uniq` rule. */
const INLINE_UNIQUE_ALLOWED = new Set([
	'user_profiles_slug_unique',
	'user_email_unique',
	'session_token_unique',
	'organization_slug_unique'
]);

/** Tables that must NOT exist any more (renames / retirements across batches). */
const RETIRED_TABLE_NAMES = [
	'memos',
	'recent_items',
	'snippets',
	'serverless_logs',
	'serverless_storages',
	'poll_votes',
	'poll_vote_options',
	'meta_presets',
	'analytics',
	'search_documents',
	'enrichment_cache',
	'webhook_events',
	'draft_histories',
	'translation_entries',
	'insights',
	'api_keys',
	'device_codes',
	'admin_account',
	'owner_profiles',
	// Retired by an append (Z-04): zero consumers, LinkCard caches instead.
	'enrichment_captures'
];

/** Retired index names that must not reappear in the baseline. */
const RETIRED_INDEX_NAMES = [
	'notes_nid_desc_idx',
	'notes_published_public_created_idx',
	'notes_topic_id_idx',
	'projects_name_uniq',
	// The plaintext token column and its index were dropped.
	'subscriptions_token_uniq'
];

/** Composite-PK constraint names for junction tables. */
const JUNCTION_PKS: Record<string, string> = {
	photo_tags: 'photo_tags_pkey',
	post_related_posts: 'post_related_posts_pkey',
	post_tags: 'post_tags_pkey',
	file_references: 'file_references_pkey'
};

/** Constraint names that must be present (curated). */
const REQUIRED_CONSTRAINT_NAMES: string[] = [
	'notes_status_check',
	'notes_content_format_check',
	'notes_mood_check',
	'notes_cover_image_check',
	'drafts_cover_image_check',
	'notes_weather_code_check',
	'notes_temperature_c_check',
	'notes_coordinates_check',
	'drafts_ref_type_check',
	'slug_trackers_type_check',
	'activities_event_check',
	'activities_ref_pair_check',
	'activities_ref_type_check',
	'files_status_check',
	'email_suppressions_reason_check',
	'job_runs_status_check',
	'job_runs_trigger_check',
	'links_backlink_required_check',
	'links_banned_reason_check',
	'links_https_check',
	'links_lost_since_check',
	'links_ring_check',
	'links_status_check',
	'links_streak_check',
	'moments_type_check',
	'notes_lang_check',
	'comments_lang_check',
	'notes_translation_origin_check',
	'posts_translation_origin_check',
	'posts_writing_origin_check',
	'posts_provenance_source_check',
	'posts_provenance_source_by_check',
	'pages_content_format_check',
	'pages_content_object_check',
	'pages_description_object_check',
	'pages_external_url_check',
	'pages_status_check',
	'pages_title_object_check',
	'photos_coords_check',
	'photos_description_shape_check',
	'photos_title_shape_check',
	'projects_external_id_check',
	'projects_provider_check',
	'projects_status_check',
	'subscriptions_lang_check',
	'subscriptions_status_check',
	'subscriptions_token_nonce_len_check',
	'subscriptions_unsubscribed_at_check',
	'subscriptions_verified_at_check',
	'translations_origin_check',
	'translations_source_arc_check',
	'translations_status_check',
	'translations_target_arc_check',
	'translations_target_lang_check',
	'webhook_deliveries_status_check',
	'webhooks_payload_url_check',
	'notification_secrets_id_check',
	'notification_secrets_key_version_check',
	'notification_secrets_ciphertext_check',
	'notification_secrets_hint_check',
	'drafts_payload_object_check',
	'categories_source_lang_check',
	'categories_name_i18n_shape_check',
	'categories_name_i18n_keys_check',
	'categories_name_i18n_no_source_check',
	'categories_name_i18n_nonblank_check',
	'topics_source_lang_check',
	'topics_name_i18n_shape_check',
	'topics_name_i18n_keys_check',
	'topics_name_i18n_no_source_check',
	'topics_name_i18n_nonblank_check',
	'topics_description_i18n_shape_check',
	'topics_description_i18n_keys_check',
	'topics_description_i18n_no_source_check',
	'topics_description_i18n_nonblank_check',
	'tags_name_ascii_check',
	'tags_name_shape_check',
	'tags_slug_shape_check'
];

/** Index predicate pins (checked against the baseline text; each must match). */
const PREDICATE_PINS: Array<[string, RegExp]> = [
	[
		'ai_agent_proposals_actor_idx',
		/CREATE INDEX "ai_agent_proposals_actor_idx" .*WHERE "ai_agent_proposals"\."actor_id" is not null/
	],
	[
		'transcripts_actor_idx',
		/CREATE INDEX "transcripts_actor_idx" .*WHERE "transcripts"\."actor_id" is not null/
	],
	[
		'categories_default_uniq',
		/CREATE UNIQUE INDEX "categories_default_uniq" .*WHERE "categories"\."is_default"/
	],
	[
		'projects_extid_uniq',
		/CREATE UNIQUE INDEX "projects_extid_uniq" .*WHERE "projects"\."external_id" is not null/
	],
	[
		'projects_url_uniq',
		/CREATE UNIQUE INDEX "projects_url_uniq" .*WHERE "projects"\."external_id" is null/
	],
	[
		'job_runs_job_queued_uniq',
		/CREATE UNIQUE INDEX "job_runs_job_queued_uniq" .*WHERE "job_runs"\."status" = 'queued'/
	],
	['notes_lang_slug_uniq', /CREATE UNIQUE INDEX "notes_lang_slug_uniq" .*\("lang","slug"\)/],
	[
		'notes_translation_group_lang_uniq',
		/CREATE UNIQUE INDEX "notes_translation_group_lang_uniq" .*\("translation_group","lang"\)/
	],
	[
		'notes_nid_uniq',
		/CREATE UNIQUE INDEX "notes_nid_uniq" .*WHERE "notes"\."translated_from_note_id" is null/
	],
	[
		'notes_group_source_uniq',
		/CREATE UNIQUE INDEX "notes_group_source_uniq" .*WHERE "notes"\."translated_from_note_id" is null/
	],
	[
		'notes_translated_from_idx',
		/CREATE INDEX "notes_translated_from_idx" .*WHERE "notes"\."translated_from_note_id" is not null/
	],
	[
		'translations_draft_post_uniq',
		/CREATE UNIQUE INDEX "translations_draft_post_uniq" .*WHERE "translations"\."status" = 'draft' and "translations"\."source_post_id" is not null/
	],
	[
		'translations_draft_note_uniq',
		/CREATE UNIQUE INDEX "translations_draft_note_uniq" .*WHERE "translations"\."status" = 'draft' and "translations"\."source_note_id" is not null/
	],
	[
		'translations_source_post_idx',
		/CREATE INDEX "translations_source_post_idx" .*WHERE "translations"\."source_post_id" is not null/
	],
	[
		'translations_source_note_idx',
		/CREATE INDEX "translations_source_note_idx" .*WHERE "translations"\."source_note_id" is not null/
	],
	[
		'translations_target_post_idx',
		/CREATE INDEX "translations_target_post_idx" .*WHERE "translations"\."target_post_id" is not null/
	],
	[
		'translations_target_note_idx',
		/CREATE INDEX "translations_target_note_idx" .*WHERE "translations"\."target_note_id" is not null/
	],
	[
		'translations_reviewed_by_idx',
		/CREATE INDEX "translations_reviewed_by_idx" .*WHERE "translations"\."reviewed_by" is not null/
	],
	[
		'posts_provenance_updated_by_idx',
		/CREATE INDEX "posts_provenance_updated_by_idx" .*WHERE "posts"\."provenance_updated_by" is not null/
	],
	['links_review_idx', /CREATE INDEX "links_review_idx" .*WHERE "links"\."status" = 'pending'/],
	[
		'links_due_idx',
		/CREATE INDEX "links_due_idx" .*WHERE "links"\."status" in \('approved', 'outdated'\)/
	],
	[
		'links_reviewed_by_idx',
		/CREATE INDEX "links_reviewed_by_idx" .*WHERE "links"\."reviewed_by" is not null/
	],
	[
		'files_uploaded_by_idx',
		/CREATE INDEX "files_uploaded_by_idx" .*WHERE "files"\."uploaded_by" is not null/
	],
	[
		'notes_status_pin_published_idx',
		/CREATE INDEX "notes_status_pin_published_idx" .*\("status","pin_at" DESC NULLS LAST,"published_at" DESC NULLS LAST\)/
	],
	[
		'notes_topic_status_published_idx',
		/CREATE INDEX "notes_topic_status_published_idx" .*\("topic_id","status","pin_at" DESC NULLS LAST,"published_at" DESC NULLS LAST\)/
	],
	['drafts_topic_idx', /CREATE INDEX "drafts_topic_idx" .*WHERE "drafts"\."topic_id" is not null/],
	[
		'comments_post_thread_idx',
		/^CREATE INDEX "comments_post_thread_idx" .*\("post_id","parent_comment_id","pin","created_at"\) WHERE "comments"\."post_id" is not null$/
	],
	[
		'comments_note_thread_idx',
		/^CREATE INDEX "comments_note_thread_idx" .*\("note_id","parent_comment_id","pin","created_at"\) WHERE "comments"\."note_id" is not null$/
	],
	[
		'comments_page_thread_idx',
		/^CREATE INDEX "comments_page_thread_idx" .*\("page_id","parent_comment_id","pin","created_at"\) WHERE "comments"\."page_id" is not null$/
	],
	[
		'comments_page_lang_idx',
		/^CREATE INDEX "comments_page_lang_idx" .*\("page_id","lang"\) WHERE "comments"\."page_id" is not null and "comments"\."is_deleted" = false$/
	]
];

const COLUMN_TYPE_PINS: Array<[string, string, string]> = [
	['photos', 'latitude', 'numeric'],
	['photos', 'longitude', 'numeric'],
	['photos', 'f_number', 'numeric'],
	['photos', 'focal_length_mm', 'numeric'],
	['photos', 'exposure_time_s', 'numeric'],
	['photos', 'altitude_m', 'numeric'],
	['webhook_deliveries', 'response_code', 'integer'],
	['files', 'byte_size', 'bigint'],
	['notes', 'weather_code', 'smallint'],
	['notes', 'temperature_c', 'numeric'],
	['drafts', 'weather_code', 'smallint'],
	['drafts', 'temperature_c', 'numeric'],
	['drafts', 'payload', 'jsonb'],
	['email_suppressions', 'key_version', 'smallint'],
	['notification_secrets', 'key_version', 'integer'],
	['posts', 'allow_comment', 'boolean'],
	['posts', 'writing_origin', 'text'],
	['posts', 'provenance_source', 'text'],
	['posts', 'ai_help', 'ARRAY'],
	['user_profiles', 'header_label', 'text'],
	['comments', 'region_code', 'text'],
	['comments', 'lang', 'text']
];

/** Official generated-table exception for the FK leading-index rule. */
const FK_INDEX_EXCEPTION = 'invitation.invitation_inviter_id_user_id_fkey';

function fail(message: string): never {
	throw new Error(message);
}

function expect(cond: boolean, message: string): void {
	if (!cond) fail(message);
}

function sameSets(actual: string[], expected: string[], label: string): void {
	const a = [...actual].sort();
	const e = [...expected].sort();
	expect(
		JSON.stringify(a) === JSON.stringify(e),
		`${label} mismatch\n  actual:   ${a.join(', ')}\n  expected: ${e.join(', ')}`
	);
}

// Parse every migration folder as one concatenated schema (the append
// policy: folder 1 is the pinned baseline, folder 2+ are additions).

const text = MIGRATION_FOLDERS.map((folder) => readFileSync(folder.sqlPath).toString('utf8')).join(
	'\n'
);
const sha = BASELINE.hash;

// The parsed inventory is the LIVE schema, so a table retired by a later
// folder (`DROP TABLE`, Z-04) must disappear from every count below — the
// baseline still creates it, and leaving it in would pin a table no database
// has. Retirement is asserted in fileChecks (`RETIRED_TABLE_NAMES`).
const DROPPED_TABLE_NAMES = new Set(
	[...text.matchAll(/DROP TABLE (?:IF EXISTS )?"([a-z_]+)"/g)].map((m) => m[1])
);
const isLiveTable = (name: string) => !DROPPED_TABLE_NAMES.has(name);

const tableBlocks = [...text.matchAll(/CREATE TABLE "([a-z_]+)" \((.*?)\n\);/gs)].filter((m) =>
	isLiveTable(m[1])
);
const tableColumns = new Map<string, string[]>();
const tableChecks = new Map<string, string[]>();
const tableHasPk = new Map<string, boolean>();
const tablePkIndex = new Map<string, string | null>();
const tableInlineUniques = new Map<string, string[]>();
const junctionPkSeen = new Set<string>();
for (const m of tableBlocks) {
	const name = m[1];
	const body = m[2];
	tableColumns.set(
		name,
		[...body.matchAll(/^\t"([a-z_0-9]+)" /gm)].map((x) => x[1])
	);
	const localChecks = [...body.matchAll(/CONSTRAINT "([a-z_0-9]+)" CHECK/g)].map((x) => x[1]);
	tableChecks.set(name, localChecks);
	const cpk = body.match(/CONSTRAINT "([a-z_0-9]+)" PRIMARY KEY/);
	if (cpk) junctionPkSeen.add(cpk[1]);
	const hasPk = body.includes('PRIMARY KEY');
	tableHasPk.set(name, hasPk);
	tablePkIndex.set(name, cpk ? cpk[1] : hasPk ? `${name}_pkey` : null);
	// Two spellings of a table-level unique index: an explicitly named
	// `CONSTRAINT "x" UNIQUE(...)`, or a column-level `"col" type UNIQUE`
	// (drizzle v1 emits the latter for `.unique()` without a name). Postgres
	// names the unnamed form `<table>_<column>_key`, so A4 must expect it too.
	const namedUniques = [...body.matchAll(/CONSTRAINT "([a-z_0-9]+)" UNIQUE/g)].map((x) => x[1]);
	const columnUniques = [...body.matchAll(/^\s*"([a-z_0-9]+)" [^,\n]*\bUNIQUE\b/gm)].map(
		(x) => `${name}_${x[1]}_key`
	);
	tableInlineUniques.set(name, [...namedUniques, ...columnUniques]);
}

// Append migrations add columns with ALTER TABLE rather than rewriting the
// baseline CREATE. A3 compares the live column set against this inventory, so
// apply those statements after the CREATE blocks or a migrated database will
// look like it has extra columns.
for (const m of text.matchAll(
	/ALTER TABLE "([a-z_]+)" ADD COLUMN (?:IF NOT EXISTS )?"([a-z_0-9]+)"/g
)) {
	const columns = tableColumns.get(m[1]);
	if (columns && isLiveTable(m[1]) && !columns.includes(m[2])) columns.push(m[2]);
}
for (const m of text.matchAll(
	/ALTER TABLE "([a-z_]+)" DROP COLUMN (?:IF EXISTS )?"([a-z_0-9]+)"/g
)) {
	const columns = tableColumns.get(m[1]);
	if (columns)
		tableColumns.set(
			m[1],
			columns.filter((column) => column !== m[2])
		);
}

const statements = text
	.split('--> statement-breakpoint')
	.map((s) => s.trim().replace(/;$/, '').trim())
	.filter((s) => s.length > 0);
const indexDefs = statements
	.filter((s) => /^CREATE (UNIQUE )?INDEX/.test(s))
	.map((s) => {
		const m = s.match(/^CREATE (UNIQUE )?INDEX "([^"]+)" ON "([^"]+)"/);
		if (!m) fail(`unparseable index statement: ${s.slice(0, 80)}`);
		return { unique: Boolean(m[1]), name: m[2], table: m[3], full: s };
	})
	// An index on a retired table dies with the table (the DROP takes it).
	.filter((def) => isLiveTable(def.table));
const indexByName = new Map(indexDefs.map((d) => [d.name, d]));

const allChecks: string[] = [...tableChecks.values()].flat();
const fks = [
	...text.matchAll(
		/ALTER TABLE "([a-z_]+)" ADD CONSTRAINT "([a-z_0-9]+)" FOREIGN KEY \("([a-z_0-9]+)"\) REFERENCES (?:"public"\.)?"([a-z_]+)"\("([a-z_0-9]+)"\)(?: ON DELETE ([A-Za-z ]+?))?(?: ON UPDATE ([A-Za-z ]+?))?(?:;|$)/gi
	)
]
	.map((m) => ({
		table: m[1],
		name: m[2],
		column: m[3],
		refTable: m[4],
		refColumn: m[5],
		onDelete: (m[6] ?? 'no action').trim().toLowerCase()
	}))
	// A foreign key leaves with either of its tables.
	.filter((fk) => isLiveTable(fk.table) && isLiveTable(fk.refTable));

const uuidv7Count =
	(text.match(/DEFAULT uuidv7\(\)/g) ?? []).length -
	[...text.matchAll(/CREATE TABLE "([a-z_]+)" \((.*?)\n\);/gs)]
		.filter((m) => !isLiveTable(m[1]))
		.reduce((sum, m) => sum + (m[2].match(/DEFAULT uuidv7\(\)/g) ?? []).length, 0);
const inlineUniques = [...text.matchAll(/CONSTRAINT "([a-z_0-9]+)" UNIQUE/g)].map((m) => m[1]);

// File-level checks (no database required).

async function fileChecks(): Promise<void> {
	sameSets([...tableColumns.keys()], EXPECTED_TABLE_NAMES, 'table set');
	// The append policy (exactly one folder per registered schema addition,
	// baseline name pinned) is asserted HERE, so a stray folder or a renamed
	// baseline fails even on a file-only run - the dbChecks ledger check
	// below only cross-checks the database against these folders.
	expect(
		MIGRATION_FOLDERS.length === EXPECTED_MIGRATION_FOLDERS,
		`expected ${EXPECTED_MIGRATION_FOLDERS} migration folders, got ${MIGRATION_FOLDERS.length}`
	);
	expect(
		BASELINE.name === '20261129014437_baseline',
		`baseline folder ${BASELINE.name} != 20261129014437_baseline`
	);
	// .drizzle/visualizer.json is hand-maintained and has drifted twice;
	// pin its id set to the baseline table set.
	const visualizer = JSON.parse(readFileSync(VISUALIZER_PATH, 'utf8')) as Array<{ id: string }>;
	sameSets(
		visualizer.map((entry) => entry.id),
		EXPECTED_TABLE_NAMES,
		'.drizzle/visualizer.json ids vs baseline table set'
	);
	expect(tableBlocks.length === EXPECTED.tables, `table count = ${tableBlocks.length}`);
	expect(indexDefs.length === EXPECTED.indexes, `index count = ${indexDefs.length}`);
	expect(allChecks.length === EXPECTED.checks, `check count = ${allChecks.length}`);
	expect(fks.length === EXPECTED.fks, `fk count = ${fks.length}`);
	expect(uuidv7Count === EXPECTED.uuidv7, `uuidv7 default count = ${uuidv7Count}`);
	expect(!/CONCURRENTLY/i.test(text), 'baseline contains CONCURRENTLY');
	expect(!/gen_random_uuid/.test(text), 'baseline still uses gen_random_uuid()');

	for (const identifier of [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1])) {
		if (Buffer.byteLength(identifier, 'utf8') > 63)
			fail(`identifier exceeds 63 bytes: ${identifier}`);
	}
	for (const name of RETIRED_TABLE_NAMES) {
		// Drop-aware: a table the baseline creates and a later folder drops is
		// retired too, so the check runs against the live inventory rather
		// than the raw SQL (which must still contain the original CREATE).
		expect(!tableColumns.has(name), `retired table still present: ${name}`);
	}
	for (const name of RETIRED_INDEX_NAMES)
		expect(!indexByName.has(name), `retired index still present: ${name}`);

	// notes v0.3 reshape pins: retired / added columns + NOT NULL.
	const notesBlock = tableBlocks.find((m) => m[1] === 'notes');
	expect(notesBlock !== undefined, 'notes block missing from baseline');
	const notesCols = tableColumns.get('notes') ?? [];
	for (const gone of [
		'text',
		'images',
		'password',
		'is_published',
		'public_at',
		'bookmark',
		'weather'
	])
		expect(!notesCols.includes(gone), `notes.${gone} should be retired`);
	for (const added of [
		'status',
		'tz',
		'weather_code',
		'temperature_c',
		'password_hash',
		'allow_comment',
		'pin_at',
		'published_at'
	])
		expect(notesCols.includes(added), `notes.${added} missing`);
	expect(/"title" text NOT NULL/.test(notesBlock![2]), 'notes.title must be NOT NULL');
	expect(/"slug" text NOT NULL/.test(notesBlock![2]), 'notes.slug must be NOT NULL');

	// projects reshape pins: retired columns and
	// the column count - closes the negative faces (images/text gone; 21 columns total).
	const projectsCols = tableColumns.get('projects') ?? [];
	expect(projectsCols.length === 21, `projects column count = ${projectsCols.length}`);
	for (const gone of ['images', 'text'])
		expect(!projectsCols.includes(gone), `projects.${gone} should be retired`);

	for (const def of indexDefs) {
		if (OFFICIAL_GENERATED_TABLES.has(def.table)) continue;
		if (!def.name.endsWith('_idx') && !def.name.endsWith('_uniq'))
			fail(`index name violates naming contract: ${def.name}`);
		if (def.name.endsWith('_uniq') && !def.unique)
			fail(`index named _uniq is not UNIQUE: ${def.name}`);
	}
	for (const name of allChecks)
		if (!name.endsWith('_check')) fail(`check name violates naming contract: ${name}`);
	for (const fk of fks)
		if (!/(_fk|_fkey)$/.test(fk.name))
			fail(`foreign-key name violates naming contract: ${fk.name}`);
	for (const name of inlineUniques) {
		expect(INLINE_UNIQUE_ALLOWED.has(name), `inline UNIQUE not registered: ${name}`);
	}

	for (const [table, expectedPk] of Object.entries(JUNCTION_PKS)) {
		expect(
			junctionPkSeen.has(expectedPk),
			`junction composite PK missing: ${table} -> ${expectedPk}`
		);
	}
	for (const name of tableColumns.keys()) {
		if (OFFICIAL_GENERATED_TABLES.has(name)) continue;
		expect(tableHasPk.get(name) === true, `hand-written table without PRIMARY KEY: ${name}`);
	}
	for (const name of REQUIRED_CONSTRAINT_NAMES) {
		expect(allChecks.includes(name), `missing required constraint: ${name}`);
	}
	const unqualify = (value: string) => {
		// RegExp.source escapes `.` as \.; normalize before comparing.
		let out = value.split(String.fromCharCode(92) + '.').join('.');
		let idx = out.indexOf('"."');
		while (idx >= 0) {
			const start = out.lastIndexOf('"', idx - 1);
			if (start < 0) break;
			out = out.slice(0, start) + out.slice(idx + 2);
			idx = out.indexOf('"."');
		}
		return out;
	};
	for (const [name, pattern] of PREDICATE_PINS) {
		const def = indexByName.get(name);
		expect(def !== undefined, `pinned index missing: ${name}`);
		const normalized = new RegExp(unqualify(pattern.source), pattern.flags);
		expect(normalized.test(unqualify(def!.full)), `pinned index lost its shape: ${name}`);
	}
	console.log(
		`✓ file checks: sha256=${sha.slice(0, 12)}… tables=${tableBlocks.length} indexes=${indexDefs.length} checks=${allChecks.length} fks=${fks.length} uuidv7=${uuidv7Count}`
	);
}

// Database checks (phase A) + constraint probes (phase B).

async function dbChecks(): Promise<void> {
	if (!DB_URL) {
		console.log('→ no DATABASE_URL: file checks only');
		return;
	}
	const sql = postgres(DB_URL, { max: 1 });
	try {
		const [ident] = await sql`select current_database() as db, current_user as usr`;
		console.log(
			`→ verify-baseline target: db=${ident.db} user=${ident.usr} phase=${WRITE_PROBES ? 'A+B' : 'A'} baseline=${sha.slice(0, 12)}…`
		);

		// A1 - table inventory (exact set).
		const tableRows =
			await sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
		sameSets(
			tableRows.map((r) => r.table_name),
			EXPECTED_TABLE_NAMES,
			'A1 table set'
		);

		// A2 - renames and retirements.
		const [reg] = await sql`select
			to_regclass('public.thoughts') as thoughts,
			to_regclass('public.moments') as moments`;
		expect(
			reg.thoughts !== null && reg.moments !== null,
			'A2 renamed tables missing (thoughts / moments)'
		);
		for (const name of RETIRED_TABLE_NAMES) {
			const [hit] = await sql`select to_regclass(${'public.' + name}) as rel`;
			expect(hit.rel === null, `A2 retired table still exists: ${name}`);
		}

		// A3 - column sets for hand-written tables.
		for (const [table, expected] of tableColumns) {
			if (OFFICIAL_GENERATED_TABLES.has(table)) continue;
			const rows =
				await sql`select attname from pg_attribute where attrelid = ${'public.' + table}::regclass and attnum > 0 and not attisdropped order by attnum`;
			sameSets(
				rows.map((r) => r.attname),
				expected,
				`A3 ${table} columns`
			);
		}

		// A3b - column type pins.
		for (const [table, column, dataType] of COLUMN_TYPE_PINS) {
			const [row] =
				await sql`select data_type from information_schema.columns where table_schema = 'public' and table_name = ${table} and column_name = ${column}`;
			expect(row !== undefined, `A3b ${table}.${column} missing`);
			expect(
				row.data_type === dataType,
				`A3b ${table}.${column} type = ${row.data_type}, expected ${dataType}`
			);
		}

		// A4 - index inventories (names + uniqueness per table).
		const dbIdx =
			await sql`select indexname, tablename, indexdef from pg_indexes where schemaname = 'public'`;
		const expectedByTable = new Map<string, string[]>();
		for (const def of indexDefs) {
			expectedByTable.set(def.table, [...(expectedByTable.get(def.table) ?? []), def.name]);
		}
		for (const table of tableColumns.keys()) {
			const pkIndex = tablePkIndex.get(table);
			const expected = [
				...(expectedByTable.get(table) ?? []),
				...(pkIndex ? [pkIndex] : []),
				...(tableInlineUniques.get(table) ?? [])
			];
			const actual = dbIdx.filter((r) => r.tablename === table).map((r) => r.indexname);
			sameSets(actual, expected, `A4 ${table} indexes`);
		}
		for (const def of indexDefs) {
			const row = dbIdx.find((r) => r.indexname === def.name);
			if (!row) continue;
			const dbUnique = row.indexdef.startsWith('CREATE UNIQUE INDEX');
			expect(dbUnique === def.unique, `A4 ${def.name} uniqueness mismatch (db unique=${dbUnique})`);
		}

		// A5 - CHECK constraint names per hand table.
		for (const [table, expected] of tableChecks) {
			if (OFFICIAL_GENERATED_TABLES.has(table)) continue;
			const rows =
				await sql`select conname from pg_constraint where conrelid = ${'public.' + table}::regclass and contype = 'c'`;
			sameSets(
				rows.map((r) => r.conname),
				expected,
				`A5 ${table} checks`
			);
		}

		// A6 - foreign keys (name / child / referenced / delete action).
		const actionMap: Record<string, string> = {
			a: 'no action',
			r: 'restrict',
			c: 'cascade',
			n: 'set null',
			d: 'set default'
		};
		const dbFks =
			await sql`select c.conname, c.conrelid::regclass::text as child, c.confrelid::regclass::text as ref, c.confdeltype
				from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace`;
		const dbFkTuples = dbFks
			.map(
				(r) =>
					`${r.conname}|${r.child.replace('public.', '').replaceAll('"', '')}|${r.ref.replace('public.', '').replaceAll('"', '')}|${actionMap[r.confdeltype] ?? r.confdeltype}`
			)
			.sort();
		const expectedFkTuples = fks
			.map((f) => `${f.name}|${f.table}|${f.refTable}|${f.onDelete}`)
			.sort();
		sameSets(dbFkTuples, expectedFkTuples, 'A6 foreign keys');

		// A7 - FK leading-index rule (single registered exception: official table).
		const gaps =
			await sql`select c.conrelid::regclass::text || '.' || c.conname as fk from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace and cardinality(c.conkey) = 1 and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])`;
		sameSets(
			gaps.map((r) => r.fk),
			[FK_INDEX_EXCEPTION, ...MIGRATION_FK_INDEX_GAPS],
			'A7 FK leading-index gaps'
		);

		// A8 - migration ledger vs Drizzle v1 migration folders. The v1
		// migrator matches the full folder name (`name`, 14-digit UTC + slug),
		// not a journal timestamp. One ledger row per folder; the newest row's
		// name and sha256(migration.sql) must match the newest folder; every
		// folder hash must be present; the pinned baseline hash stays in the
		// ledger. The append policy (exactly one folder per registered schema
		// addition) is asserted in fileChecks, so a stray folder fails there
		// even without a database; this check cross-checks the ledger.
		const migs = await sql<
			{ hash: string; name: string | null }[]
		>`select hash, name from drizzle.__drizzle_migrations order by id desc`;
		expect(
			migs.length === MIGRATION_FOLDERS.length,
			`A8 drizzle.__drizzle_migrations rows=${migs.length}, folders=${MIGRATION_FOLDERS.length}`
		);
		expect(
			migs[0]?.name === LATEST.name,
			`A8 latest ledger name ${migs[0]?.name} != folder ${LATEST.name}`
		);
		expect(
			migs[0]?.hash === LATEST.hash,
			`A8 latest migration hash ${migs[0]?.hash} != sha256(${LATEST.name}/migration.sql) ${LATEST.hash}`
		);
		const ledgerHashes = new Set(migs.map((row) => row.hash));
		for (const folder of MIGRATION_FOLDERS) {
			expect(ledgerHashes.has(folder.hash), `A8 ledger is missing sha256 for ${folder.name}`);
		}
		expect(
			migs.some((row) => row.hash === sha),
			`A8 baseline hash ${sha} missing from the ledger`
		);

		// Phase B - constraint teeth, one rolled-back transaction.
		if (!WRITE_PROBES) {
			console.log('→ write probes skipped (pass --write-probes on a throwaway database)');
			console.log('✓ verify-baseline phase A passed');
			return;
		}

		await sql.unsafe('begin');
		try {
			// Fixtures.
			const [src] =
				await sql`insert into notes (content_format, title, slug) values ('markdown', 'c1v-src', 'c1v-src') returning id, nid`;
			await sql`insert into notes (content_format, lang, title, slug, translated_from_note_id, nid) values ('markdown', 'ja', 'c1v-src-ja', 'c1v-src-ja', ${src.id}, ${src.nid})`;
			await sql`insert into translations (source_note_id, target_lang, title, origin) values (${src.id}, 'en', 't', 'ai')`;
			const [cat] =
				await sql`insert into categories (name, slug) values ('c1-verify', 'c1-verify') returning id`;
			const [post] =
				await sql`insert into posts (title, slug, category_id) values ('c1-verify', 'c1-verify-post', ${cat.id}) returning id`;
			await sql`insert into translations (source_post_id, target_lang, title, origin) values (${post.id}, 'en', 't', 'ai')`;
			await sql`insert into moments (type) select unnest(array['life', 'tech', 'media', 'other'])`;
			await sql`insert into notes (content_format, lang, title, slug) select 'markdown', x, 'c1v-lang-' || x, 'c1v-lang-' || x from unnest(array['en', 'zh-cn', 'ja']) as x`;
			await sql`insert into translations (source_note_id, target_lang, title, origin) values (${src.id}, 'ja', 't', 'human')`;
			await sql`insert into translations (source_note_id, target_lang, title, origin) values (${src.id}, 'zh-cn', 't', 'machine')`;
			const [tag] = await sql`insert into tags (slug, name) values ('c1v-tag', 'c1v') returning id`;
			const [file] =
				await sql`insert into files (object_key, content_hash, file_name, mime_type, byte_size) values ('c1v/1', 'c1vhash1', 'f.txt', 'text/plain', 1) returning id`;
			const [photo] =
				await sql`insert into photos (file_id, slug, latitude, longitude) values (${file.id}, 'c1v-photo', 12.345678, 123.456789) returning id`;
			await sql`insert into photo_tags (photo_id, tag_id) values (${photo.id}, ${tag.id})`;
			await sql`insert into projects (name, project_url, provider, external_id) values ('c1v-p', 'https://p.example', 'github', 'c1v/g')`;
			await sql`insert into projects (name, project_url, provider) values ('c1v-s', 'https://s.example', 'site')`;
			await sql`insert into links (name, url, host, backlink_url) values ('c1v-ok-link', 'https://ok.example/', 'ok.example', 'https://ok.example/link')`;
			// Positive control: a full 10-element ring is
			// legal - proves links_ring_check is not over-strict. NOTE:
			// postgres.js infers the parameter type from the ::jsonb cast and
			// would JSON-encode a plain string parameter into a jsonb STRING
			// (scalar, failing the check) - sql.json() sends proper json.
			await sql`insert into links (name, url, host, backlink_url, recent_checks) values ('c1v-ring-full', 'https://ring.example/', 'ring.example', 'https://ring.example/link', ${sql.json(Array.from({ length: 10 }, () => ({ at: '2026-01-01T00:00:00.000Z', kind: 'reachability', ok: true })))}::jsonb)`;
			await sql`select set_config('c1.src', ${src.id}, true)`;
			await sql`select set_config('c1.post', ${post.id}, true)`;
			await sql`select set_config('c1.tag', ${tag.id}, true)`;
			await sql`select set_config('c1.file', ${file.id}, true)`;
			await sql`select set_config('c1.photo', ${photo.id}, true)`;

			// Negatives: each must fail with the exact constraint name.
			await sql.unsafe(`
do $$
declare
	c text;
	m text;
	s uuid := current_setting('c1.src')::uuid;
	p uuid := current_setting('c1.post')::uuid;
	tg uuid := current_setting('c1.tag')::uuid;
	fl uuid := current_setting('c1.file')::uuid;
	ph uuid := current_setting('c1.photo')::uuid;
	g uuid;
	s2 uuid;
	fl2 uuid;
	src_nid int;
begin
	begin
		insert into moments (type) values ('x');
		raise exception 'FAIL moments_type_check accepted x';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'moments_type_check' then raise exception 'FAIL moments.type: wrong constraint %', c; end if;
	end;

	begin
		insert into moments (content) values ('x');
		raise exception 'FAIL moments accepted a row without type';
	exception when not_null_violation then
		null;
	end;

	begin
		insert into notes (content_format, lang, title, slug) values ('markdown', 'xx', 'c1v-xx', 'c1v-xx');
		raise exception 'FAIL notes_lang_check accepted xx';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_lang_check' then raise exception 'FAIL notes.lang: wrong constraint %', c; end if;
	end;

	-- Cover URL policy (notes + drafts): a protocol-relative or backslash
	-- cover reads as site-internal but loads a third party, so both are
	-- rejected; NULL, '/i/<key>' and https:// pass.
	begin
		insert into notes (content_format, lang, title, slug, cover_image)
			values ('markdown', 'en', 'c1v-cover-a', 'c1v-cover-a', '//evil.example/x.png');
		raise exception 'FAIL notes_cover_image_check accepted a protocol-relative cover';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_cover_image_check' then raise exception 'FAIL notes.cover_image: wrong constraint %', c; end if;
	end;

	begin
		insert into notes (content_format, lang, title, slug, cover_image)
			values ('markdown', 'en', 'c1v-cover-b', 'c1v-cover-b', concat('/', chr(92), 'evil.png'));
		raise exception 'FAIL notes_cover_image_check accepted a backslash cover';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_cover_image_check' then raise exception 'FAIL notes.cover_image backslash: wrong constraint %', c; end if;
	end;

	begin
		insert into drafts (ref_type, title, cover_image) values ('note', 'c1v-cover', '//evil.example/x.png');
		raise exception 'FAIL drafts_cover_image_check accepted a protocol-relative cover';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'drafts_cover_image_check' then raise exception 'FAIL drafts.cover_image: wrong constraint %', c; end if;
	end;

	begin
		insert into drafts (ref_type, title, cover_image) values ('note', 'c1v-cover', concat('/', chr(92), 'evil.png'));
		raise exception 'FAIL drafts_cover_image_check accepted a backslash cover';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'drafts_cover_image_check' then raise exception 'FAIL drafts.cover_image backslash: wrong constraint %', c; end if;
	end;

	insert into notes (content_format, lang, title, slug, cover_image, cover_alt)
		values ('markdown', 'en', 'c1v-cover-ok', 'c1v-cover-ok', '/i/c1v-cover.png', 'c1v');
	insert into drafts (ref_type, title, cover_image)
		values ('note', 'c1v-cover-ok', 'https://cdn.example/c1v-cover.png');

	begin
		insert into comments (post_id, text, lang) values (p, 'c1v-comment-lang', 'xx');
		raise exception 'FAIL comments_lang_check accepted xx';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'comments_lang_check' then raise exception 'FAIL comments.lang: wrong constraint %', c; end if;
	end;

	-- Positive controls: NULL (= unlabelled, read as any language) and a
	-- whitelisted value both pass; only the whitelist is enforced.
	insert into comments (post_id, text) values (p, 'c1v-comment-null-lang');
	insert into comments (post_id, text, lang) values (p, 'c1v-comment-zh', 'zh-cn');

	begin
		insert into notes (content_format, translation_origin, title, slug) values ('markdown', 'x', 'c1v-origin', 'c1v-origin');
		raise exception 'FAIL notes_translation_origin_check accepted x';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_translation_origin_check' then raise exception 'FAIL notes.origin: wrong constraint %', c; end if;
	end;

	begin
		insert into translations (target_lang, title, origin) values ('en', 't', 'ai');
		raise exception 'FAIL translations_source_arc_check accepted zero sources';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'translations_source_arc_check' then raise exception 'FAIL source arc 0: wrong constraint %', c; end if;
	end;

	begin
		insert into translations (source_post_id, source_note_id, target_lang, title, origin)
			values (p, s, 'en', 't', 'ai');
		raise exception 'FAIL translations_source_arc_check accepted two sources';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'translations_source_arc_check' then raise exception 'FAIL source arc 2: wrong constraint %', c; end if;
	end;

	begin
		insert into translations (source_note_id, target_post_id, target_note_id, target_lang, title, origin)
			values (s, p, s, 'en', 't', 'ai');
		raise exception 'FAIL translations_target_arc_check accepted two targets';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'translations_target_arc_check' then raise exception 'FAIL target arc 2: wrong constraint %', c; end if;
	end;

	begin
		insert into notes (content_format, lang, title, slug) values ('markdown', 'ja', 'c1v-dup', 'c1-dup');
		insert into notes (content_format, lang, title, slug) values ('markdown', 'ja', 'c1v-dup', 'c1-dup');
		raise exception 'FAIL notes_lang_slug_uniq accepted a duplicate (lang, slug)';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_lang_slug_uniq' then raise exception 'FAIL (lang,slug): wrong constraint %', c; end if;
	end;

	begin
		g := 'bbbb2222-0000-0000-0000-000000000001';
		insert into notes (content_format, lang, translation_group, title, slug) values ('markdown', 'zh-cn', g, 'c1v-g2-zh', 'c1v-g2-zh');
		insert into notes (content_format, lang, translation_group, translated_from_note_id, title, slug)
			values ('markdown', 'ja', g, s, 'c1v-g2-ja-a', 'c1v-g2-ja-a');
		insert into notes (content_format, lang, translation_group, translated_from_note_id, title, slug)
			values ('markdown', 'ja', g, s, 'c1v-g2-ja-b', 'c1v-g2-ja-b');
		raise exception 'FAIL notes_translation_group_lang_uniq accepted a duplicate (group, lang)';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_translation_group_lang_uniq' then raise exception 'FAIL (group,lang): wrong constraint %', c; end if;
	end;

	begin
		g := 'bbbb2222-0000-0000-0000-000000000002';
		insert into notes (content_format, lang, translation_group, title, slug) values ('markdown', 'en', g, 'c1v-g3-en', 'c1v-g3-en');
		insert into notes (content_format, lang, translation_group, title, slug) values ('markdown', 'ja', g, 'c1v-g3-ja', 'c1v-g3-ja');
		raise exception 'FAIL notes_group_source_uniq accepted a second source';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_group_source_uniq' then raise exception 'FAIL second source: wrong constraint %', c; end if;
	end;

	begin
		select nid into src_nid from notes where id = s;
		insert into notes (content_format, nid, title, slug) values ('markdown', src_nid, 'c1v-nid-dup', 'c1v-nid-dup');
		raise exception 'FAIL notes_nid_uniq accepted a duplicate source nid';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_nid_uniq' then raise exception 'FAIL nid: wrong constraint %', c; end if;
	end;

	begin
		insert into translations (source_note_id, target_lang, title, origin) values (s, 'en', 't2', 'ai');
		raise exception 'FAIL translations_draft_note_uniq accepted a second draft';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'translations_draft_note_uniq' then raise exception 'FAIL note draft: wrong constraint %', c; end if;
	end;

	begin
		insert into translations (source_post_id, target_lang, title, origin) values (p, 'en', 't2', 'ai');
		raise exception 'FAIL translations_draft_post_uniq accepted a second draft';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'translations_draft_post_uniq' then raise exception 'FAIL post draft: wrong constraint %', c; end if;
	end;

	-- Junction PK: duplicate (photo_id, tag_id) must be rejected.
	begin
		insert into photo_tags (photo_id, tag_id) values (ph, tg);
		raise exception 'FAIL photo_tags accepted a duplicate (photo_id, tag_id)';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'photo_tags_pkey' then raise exception 'FAIL photo_tags pk: wrong constraint %', c; end if;
	end;

	-- Projects uniqueness.
	begin
		insert into projects (name, project_url, provider, external_id) values ('c1v-p2', 'https://p2.example', 'github', 'c1v/g');
		raise exception 'FAIL projects_extid_uniq accepted a duplicate (provider, external_id)';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'projects_extid_uniq' then raise exception 'FAIL projects extid: wrong constraint %', c; end if;
	end;

	begin
		insert into projects (name, project_url, provider) values ('c1v-s2', 'https://s.example', 'site');
		raise exception 'FAIL projects_url_uniq accepted a duplicate (provider, project_url)';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'projects_url_uniq' then raise exception 'FAIL projects url: wrong constraint %', c; end if;
	end;

	begin
		insert into projects (name, project_url, provider) values ('c1v-x', 'https://x.example', 'github');
		raise exception 'FAIL projects_external_id_check accepted github without external_id';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'projects_external_id_check' then raise exception 'FAIL projects extid check: wrong constraint %', c; end if;
	end;

	-- Projects baseline teeth (2026-10-07): the provider / status whitelists,
	-- the site row carrying an external_id (the false->true arm of the
	-- biconditional), plus a cross-provider positive control proving
	-- projects_extid_uniq is not over-broad.
	begin
		insert into projects (name, project_url, provider) values ('c1v-bp', 'https://bp.example', 'gitlabx');
		raise exception 'FAIL projects_provider_check accepted gitlabx';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'projects_provider_check' then raise exception 'FAIL projects provider: wrong constraint %', c; end if;
	end;

	begin
		insert into projects (name, project_url, provider, status) values ('c1v-bs', 'https://bs.example', 'site', 'archived');
		raise exception 'FAIL projects_status_check accepted archived';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'projects_status_check' then raise exception 'FAIL projects status: wrong constraint %', c; end if;
	end;

	begin
		insert into projects (name, project_url, provider, external_id) values ('c1v-bsx', 'https://bsx.example', 'site', 'c1v/site-x');
		raise exception 'FAIL projects_external_id_check accepted a site row with external_id';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'projects_external_id_check' then raise exception 'FAIL projects extid site: wrong constraint %', c; end if;
	end;

	-- Positive control: the same external_id under a different provider must
	-- pass - projects_extid_uniq is keyed on (provider, external_id).
	insert into projects (name, project_url, provider, external_id) values ('c1v-p3', 'https://p3.example', 'gitlab', 'c1v/g');

	-- Subscriptions state machine: pending must not carry verified_at;
	-- unsubscribed must carry unsubscribed_at; verified history is retained.
	begin
		insert into subscriptions (email, token_nonce, token_hash, status, verified_at) values ('c1v-1@example.com', repeat('a', 43), repeat('f', 64), 'pending', now());
		raise exception 'FAIL subscriptions_verified_at_check accepted pending with verified_at';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'subscriptions_verified_at_check' then raise exception 'FAIL subscriptions verified: wrong constraint %', c; end if;
	end;

	begin
		insert into subscriptions (email, token_nonce, token_hash, status, verified_at) values ('c1v-2@example.com', repeat('b', 43), repeat('e', 64), 'unsubscribed', now());
		raise exception 'FAIL subscriptions_unsubscribed_at_check accepted unsubscribed without unsubscribed_at';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'subscriptions_unsubscribed_at_check' then raise exception 'FAIL subscriptions unsub: wrong constraint %', c; end if;
	end;

	insert into subscriptions (email, token_nonce, token_hash, status, verified_at, unsubscribed_at)
		values ('c1v-3@example.com', repeat('c', 43), repeat('d', 64), 'unsubscribed', now(), now());

	-- The nonce is unique (a replayed nonce would let two rows
	-- derive the same link) and the shape CHECK rejects a short nonce.
	begin
		insert into subscriptions (email, token_nonce, token_hash, status)
			values ('c1v-4@example.com', repeat('c', 43), repeat('9', 64), 'pending');
		raise exception 'FAIL subscriptions_token_nonce_uniq accepted a duplicate nonce';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'subscriptions_token_nonce_uniq' then raise exception 'FAIL nonce: wrong constraint %', c; end if;
	end;

	begin
		insert into subscriptions (email, token_nonce, token_hash, status) values ('c1v-5@example.com', 'short', repeat('8', 64), 'pending');
		raise exception 'FAIL subscriptions_token_nonce_len_check accepted a short nonce';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'subscriptions_token_nonce_len_check' then raise exception 'FAIL nonce length: wrong constraint %', c; end if;
	end;

	-- key_version is a positive integer.
	begin
		insert into email_suppressions (email_hash, reason, source, key_version) values (repeat('7', 64), 'unsubscribed', 'c1v', 0);
		raise exception 'FAIL email_suppressions_key_version_check accepted 0';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'email_suppressions_key_version_check' then raise exception 'FAIL key_version: wrong constraint %', c; end if;
	end;

	-- Photos coordinate range.
	begin
		insert into photos (file_id, slug, latitude) values (fl, 'c1v-bad', 91);
		raise exception 'FAIL photos_coords_check accepted latitude=91';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'photos_coords_check' then raise exception 'FAIL photos coords: wrong constraint %', c; end if;
	end;

	-- FK teeth (single-baseline regen, 2026-10-09): file_references is
	-- NO ACTION - deleting a referenced file must fail loudly (never silently
	-- cascade the reference away), and must succeed once the ref is gone.
	insert into files (object_key, content_hash, file_name, mime_type, byte_size)
		values ('c1v/2', 'c1vhash2', 'f2.txt', 'text/plain', 1) returning id into fl2;
	begin
		insert into file_references (file_id, ref_type, ref_id) values (fl2, 'post', p);
		delete from files where id = fl2;
		raise exception 'FAIL deleting a referenced file was allowed (file_references FK must be NO ACTION)';
	exception when foreign_key_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'file_references_file_id_files_id_fkey' then raise exception 'FAIL file_references FK: wrong constraint %', c; end if;
	end;
	begin
		delete from file_references where file_id = fl2;
		delete from files where id = fl2;
	exception when others then
		raise exception 'FAIL unreferenced file delete failed: %', sqlerrm;
	end;

	-- Links evidence ring: non-array jsonb must be rejected by the CHECK.
	begin
		insert into links (name, url, host, backlink_url, recent_checks) values ('c1v-link', 'https://l.example/', 'l.example', 'https://l.example/link', '{"o":1}'::jsonb);
		raise exception 'FAIL links_ring_check accepted an object ring';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'links_ring_check' then raise exception 'FAIL links ring: wrong constraint %', c; end if;
	end;

	-- Acceptance teeth: the remaining seven
	-- negatives - banned without reason, lost_since both directions, plain
	-- http, approved without backlink, an 11-element ring, duplicate url.
	begin
		insert into links (name, url, host, backlink_url, status) values ('c1v-l1', 'https://l1.example/', 'l1.example', 'https://l1.example/', 'banned');
		raise exception 'FAIL links_banned_reason_check accepted banned without a reason';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'links_banned_reason_check' then raise exception 'FAIL links banned: wrong constraint %', c; end if;
	end;

	begin
		insert into links (name, url, host, backlink_url, status, lost_since) values ('c1v-l2', 'https://l2.example/', 'l2.example', 'https://l2.example/', 'approved', now());
		raise exception 'FAIL links_lost_since_check accepted approved with lost_since';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'links_lost_since_check' then raise exception 'FAIL links lost approved: wrong constraint %', c; end if;
	end;

	begin
		insert into links (name, url, host, backlink_url, status) values ('c1v-l3', 'https://l3.example/', 'l3.example', 'https://l3.example/', 'outdated');
		raise exception 'FAIL links_lost_since_check accepted outdated without lost_since';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'links_lost_since_check' then raise exception 'FAIL links lost outdated: wrong constraint %', c; end if;
	end;

	begin
		insert into links (name, url, host, backlink_url) values ('c1v-l4', 'http://l4.example/', 'l4.example', 'https://l4.example/');
		raise exception 'FAIL links_https_check accepted a plain-http url';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'links_https_check' then raise exception 'FAIL links https: wrong constraint %', c; end if;
	end;

	begin
		insert into links (name, url, host, status) values ('c1v-l5', 'https://l5.example/', 'l5.example', 'approved');
		raise exception 'FAIL links_backlink_required_check accepted approved without backlink_url';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'links_backlink_required_check' then raise exception 'FAIL links backlink: wrong constraint %', c; end if;
	end;

	begin
		insert into links (name, url, host, backlink_url, recent_checks) values ('c1v-l6', 'https://l6.example/', 'l6.example', 'https://l6.example/', '[1,2,3,4,5,6,7,8,9,10,11]'::jsonb);
		raise exception 'FAIL links_ring_check accepted an 11-element ring';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'links_ring_check' then raise exception 'FAIL links ring 11: wrong constraint %', c; end if;
	end;

	begin
		insert into links (name, url, host, backlink_url) values ('c1v-l7', 'https://ok.example/', 'ok.example', 'https://ok.example/');
		raise exception 'FAIL links_url_uniq accepted a duplicate url';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'links_url_uniq' then raise exception 'FAIL links url uniq: wrong constraint %', c; end if;
	end;

	-- link_prechecks: status/trigger pairing, the single-flight
	-- index, the finished/ok pairing, and the parent cascade are the contract.
	begin
		insert into link_prechecks (link_id, trigger, status) values (
			(select id from links where name = 'c1v-ok-link'), 'application', 'running');

		begin
			insert into link_prechecks (link_id, trigger, status) values (
				(select id from links where name = 'c1v-ok-link'), 'admin', 'running');
			raise exception 'FAIL link_prechecks_running_uniq accepted a second running row';
		exception when unique_violation then
			get stacked diagnostics c = constraint_name;
			if c <> 'link_prechecks_running_uniq' then raise exception 'FAIL precheck single-flight: wrong constraint %', c; end if;
		end;

		begin
			insert into link_prechecks (link_id, trigger, status) values (
				(select id from links where name = 'c1v-ok-link'), 'cron', 'running');
			raise exception 'FAIL link_prechecks_trigger_check accepted cron';
		exception when check_violation then
			get stacked diagnostics c = constraint_name;
			if c <> 'link_prechecks_trigger_check' then raise exception 'FAIL precheck trigger: wrong constraint %', c; end if;
		end;

		begin
			insert into link_prechecks (link_id, trigger, status, finished_at) values (
				(select id from links where name = 'c1v-ok-link'), 'application', 'completed', now());
			raise exception 'FAIL link_prechecks_ok_check accepted completed without ok';
		exception when check_violation then
			get stacked diagnostics c = constraint_name;
			if c <> 'link_prechecks_ok_check' then raise exception 'FAIL precheck ok: wrong constraint %', c; end if;
		end;

		begin
			insert into link_prechecks (link_id, trigger, status, finished_at) values (
				(select id from links where name = 'c1v-ok-link'), 'application', 'running', now());
			raise exception 'FAIL link_prechecks_finished_check accepted running with finished_at';
		exception when check_violation then
			get stacked diagnostics c = constraint_name;
			if c <> 'link_prechecks_finished_check' then raise exception 'FAIL precheck finished: wrong constraint %', c; end if;
		end;
	end;

	-- Cascade: deleting the parent link takes its runs with it.
	begin
		insert into links (name, url, host, backlink_url) values ('c1v-precheck-parent', 'https://pp.example/', 'pp.example', 'https://pp.example/');
		insert into link_prechecks (link_id, trigger, status, ok, finished_at) values (
			(select id from links where name = 'c1v-precheck-parent'), 'admin', 'completed', true, now());
		delete from links where name = 'c1v-precheck-parent';
		if exists (
			select 1 from link_prechecks
			where link_id not in (select id from links)
		) then
			raise exception 'FAIL link_prechecks cascade left orphan runs';
		end if;
	end;

	-- notes v0.3 reshape teeth
	begin
		insert into notes (content_format, lang, title, slug, status)
			values ('markdown', 'en', 'c1v-st', 'c1v-st', 'x');
		raise exception 'FAIL notes_status_check accepted x';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_status_check' then raise exception 'FAIL status: wrong constraint %', c; end if;
	end;

	begin
		insert into notes (content_format, lang, title, slug) values ('x', 'en', 'c1v-cf', 'c1v-cf');
		raise exception 'FAIL notes_content_format_check accepted x';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_content_format_check' then raise exception 'FAIL content_format: wrong constraint %', c; end if;
	end;

	begin
		insert into notes (content_format, lang, title, slug, mood) values ('markdown', 'en', 'c1v-md', 'c1v-md', 'x');
		raise exception 'FAIL notes_mood_check accepted x';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_mood_check' then raise exception 'FAIL mood: wrong constraint %', c; end if;
	end;

	begin
		insert into notes (content_format, lang, title, slug, weather_code) values ('markdown', 'en', 'c1v-wc', 'c1v-wc', 100);
		raise exception 'FAIL notes_weather_code_check accepted 100';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_weather_code_check' then raise exception 'FAIL weather_code: wrong constraint %', c; end if;
	end;

	begin
		insert into notes (content_format, lang, title, slug, temperature_c) values ('markdown', 'en', 'c1v-tc', 'c1v-tc', 100);
		raise exception 'FAIL notes_temperature_c_check accepted 100';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_temperature_c_check' then raise exception 'FAIL temperature: wrong constraint %', c; end if;
	end;

	begin
		insert into notes (content_format, lang, title, slug, coordinates)
			values ('markdown', 'en', 'c1v-co', 'c1v-co', '{"latitude": 91, "longitude": 0}'::jsonb);
		raise exception 'FAIL notes_coordinates_check accepted latitude 91';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_coordinates_check' then raise exception 'FAIL coords range: wrong constraint %', c; end if;
	end;

	begin
		insert into notes (content_format, lang, title, slug, coordinates)
			values ('markdown', 'en', 'c1v-co2', 'c1v-co2', '"oops"'::jsonb);
		raise exception 'FAIL notes_coordinates_check accepted a non-object';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_coordinates_check' then raise exception 'FAIL coords shape: wrong constraint %', c; end if;
	end;

	begin
		insert into notes (content_format, lang, slug) values ('markdown', 'en', 'c1v-nt');
		raise exception 'FAIL notes accepted a row without title';
	exception when not_null_violation then
		get stacked diagnostics c = constraint_name;
		get stacked diagnostics m = message_text;
		if (c <> '' and c not like '%not_null') or m not like '%title%' then
			raise exception 'FAIL title not-null: constraint=%, message=%', c, m;
		end if;
	end;

	begin
		insert into drafts (ref_type, title) values ('x', 'c1v');
		raise exception 'FAIL drafts_ref_type_check accepted x';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'drafts_ref_type_check' then raise exception 'FAIL drafts ref_type: wrong constraint %', c; end if;
	end;

	begin
		insert into slug_trackers (slug, type, target_id)
			values ('c1v-old', 'x', '00000000-0000-0000-0000-000000000000');
		raise exception 'FAIL slug_trackers_type_check accepted x';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'slug_trackers_type_check' then raise exception 'FAIL tracker type: wrong constraint %', c; end if;
	end;

	-- Source-deletion trap: with >=2 translated rows in the group
	-- the DB refuses deleting the source (SET NULL would collide with
	-- notes_group_source_uniq). With exactly one translated row the delete
	-- currently succeeds and that row silently becomes the group source -
	-- registered behaviour, application-level group flow handles it first.
	begin
		g := 'bbbb2222-0000-0000-0000-000000000003';
		insert into notes (content_format, lang, translation_group, title, slug) values ('markdown', 'en', g, 'c1v-del-en', 'c1v-del-en') returning id into s2;
		insert into notes (content_format, lang, translation_group, translated_from_note_id, title, slug)
			values ('markdown', 'ja', g, s2, 'c1v-del-ja', 'c1v-del-ja'), ('markdown', 'zh-cn', g, s2, 'c1v-del-zh', 'c1v-del-zh');
		delete from notes where id = s2;
		raise exception 'FAIL deleting a source with translations was allowed';
	exception when unique_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'notes_group_source_uniq' then raise exception 'FAIL delete-source: wrong constraint %', c; end if;
	end;
	-- Taxonomy i18n teeth: the source locale must never appear in
	-- name_i18n, and tag names/slugs are ASCII/URL-safe only.
	begin
		insert into categories (name, slug, source_lang, name_i18n) values ('c1v-tax', 'c1v-tax', 'zh-cn', '{"zh-cn":"c1v"}');
		raise exception 'FAIL categories_name_i18n_no_source_check accepted the source key';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'categories_name_i18n_no_source_check' then raise exception 'FAIL taxonomy source key: wrong constraint %', c; end if;
	end;

	begin
		insert into tags (name, slug) values ('c1v 标签', 'c1v-tag');
		raise exception 'FAIL tags_name_ascii_check accepted a CJK name';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'tags_name_ascii_check' then raise exception 'FAIL tag ascii: wrong constraint %', c; end if;
	end;

	begin
		insert into tags (name, slug) values ('c1v tag', '.c1v');
		raise exception 'FAIL tags_slug_shape_check accepted a leading dot';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'tags_slug_shape_check' then raise exception 'FAIL tag slug: wrong constraint %', c; end if;
	end;

	begin
		insert into topics (name, slug, description_i18n) values ('c1v topic', 'c1v-topic', '{"en":"   "}');
		raise exception 'FAIL topics_description_i18n_nonblank_check accepted blanks';
	exception when check_violation then
		get stacked diagnostics c = constraint_name;
		if c <> 'topics_description_i18n_nonblank_check' then raise exception 'FAIL topic description blank: wrong constraint %', c; end if;
	end;
end $$;`);

			await sql.unsafe('rollback');
			console.log('✓ write probes passed (all constraint teeth fired, transaction rolled back)');
		} catch (error) {
			await sql.unsafe('rollback').catch(() => undefined);
			throw error;
		}
		console.log('✓ verify-baseline phase A+B passed');
	} finally {
		await sql.end({ timeout: 5 });
	}
}

async function main(): Promise<void> {
	await fileChecks();
	await dbChecks();
	console.log(
		`✓ verified baseline: sha256=${sha} tables=${EXPECTED.tables} indexes=${EXPECTED.indexes} checks=${EXPECTED.checks} fks=${EXPECTED.fks} uuidv7=${EXPECTED.uuidv7}`
	);
}

/**
 * A refused postgres connect surfaces as an `AggregateError` whose `message`
 * is EMPTY, which printed as bare `✗ verify-baseline failed:` with no clue.
 * Unwrap the per-address causes so the failure names the real problem.
 */
function describeError(error: unknown): string {
	if (error instanceof AggregateError) {
		const inner = error.errors
			.map((cause) => (cause instanceof Error ? cause.message || String(cause) : String(cause)))
			.filter(Boolean);
		return inner.length > 0
			? `${error.message || 'AggregateError'}: ${inner.join('; ')}`
			: error.message || 'AggregateError';
	}
	if (error instanceof Error) return error.message || error.name || String(error);
	return String(error);
}

main().catch((error) => {
	console.error('✗ verify-baseline failed:', describeError(error));
	process.exitCode = 1;
});

// scripts/verify-install.ts
//
// Install self-check. One document (`install-verify/v1`) answers "did this
// installation actually work": ten probes over the running app, its database,
// object storage, mail path, cache, scheduler and data volume.
//
// The document is the interface, the console is a courtesy:
//   node bin/lair install verify            human-readable lines, exit 0/1
//   node bin/lair install verify --json     the frozen document on stdout
//
// Exit codes: 0 every required check passed; 1 verification completed but a
// required check did not pass; 2 the verifier itself could not run (usage,
// unreadable image metadata, internal error). The installer maps 1 to "probe
// failed" and 2 to "configuration/execution error" - they are different
// operator actions, so they must never collapse into one code.
//
// Runs inside the app container (`docker compose exec app ...`), so the base
// URL defaults to loopback on `PORT`. Credentials come from the environment of
// the process; the JWT-style bearer for `/api/ready` is read from `READY_TOKEN`
// and never appears on a command line or in the output.
//
// `probes` is an injection seam, not a test hook bolted on afterwards: the
// aggregation (`ok`, exit code, `required` derivation, status mapping) is the
// contract this module owns, and the unit tests drive it with pure functions so
// they never need a database, a bucket or a mail server.

import { randomUUID } from 'node:crypto';
import { rm, statfs, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Sql } from 'postgres';
import {
	storageConfigForProvider,
	type S3StorageConfig
} from '../src/lib/server/storage/config.ts';
import {
	DEFAULT_STORAGE_ACTIVE,
	storageActiveSchema,
	type StorageProviderConfig
} from '../src/lib/server/storage/provider.ts';
import {
	EMPTY_PAYLOAD_SHA256,
	sha256Hex,
	signRequest,
	uriEncode,
	type SigV4Credentials
} from '../src/lib/server/storage/signature.ts';

/** The frozen document id. A breaking change to the fields below is `v2`. */
export const VERIFY_SCHEMA = 'install-verify/v1' as const;

/** Stable ids, in report order. Consumers ignore unknown ids, never reorder these. */
export const CHECK_IDS = [
	'app',
	'config',
	'db',
	'migrations',
	'valkey',
	'storage',
	'mail',
	'ready',
	'drain',
	'disk'
] as const;

export type CheckId = (typeof CHECK_IDS)[number];

export type CheckStatus = 'pass' | 'fail' | 'skip' | 'error' | 'timeout';

/** What a probe may report. `error`/`timeout` are produced by the runner, not by probes. */
export interface CheckOutcome {
	status: 'pass' | 'fail' | 'skip';
	/** Required for `skip`: a stable short code, not a sentence. */
	reason?: string;
	/** Stable failure code (`db_behind`, `s3_put_failed`, ...). */
	code?: string;
	/** Operator-facing context, at most 500 characters, never a secret value. */
	detail?: string;
}

export interface CheckResult {
	id: CheckId;
	required: boolean;
	status: CheckStatus;
	reason?: string;
	code?: string;
	detail?: string;
	durationMs: number;
}

/** Reconciliation fields. Empty string means "this build does not publish it". */
export interface AppInfo {
	version: string;
	commit: string;
	contractVersion: string;
}

export interface InstallVerifyReport {
	schema: typeof VERIFY_SCHEMA;
	ok: boolean;
	startedAt: string;
	finishedAt: string;
	app: AppInfo;
	checks: CheckResult[];
}

export type Env = Record<string, string | undefined>;

export interface ProbeContext {
	readonly env: Env;
}

export type Probe = (context: ProbeContext) => CheckOutcome | Promise<CheckOutcome>;

export type Probes = Record<CheckId, Probe>;

/** Longest `detail` the schema promises; anything longer is cut, not dropped. */
const DETAIL_LIMIT = 500;

/** Per-check ceiling. A probe that hangs must turn into `timeout`, not a stuck install. */
export const DEFAULT_TIMEOUT_MS = 10_000;

/** `job_runs` older than this means the drainer stopped picking work up. */
const DRAIN_STALE_MS = 10 * 60 * 1000;

/** `disk` refuses an install below this much free space. */
const DISK_MIN_FREE_BYTES = 1024 ** 3;

/**
 * Variables the application container must carry, derived from the install
 * contract rather than from this file's own history.
 *
 * The rule (see `requiredEnvNamesFromContract`) is: `deploy/contract.json`
 * entries in the `app` layer with `required: true` and a real enforcement
 * point (`enforcedBy: installer` or `boot`). The `compose` layer is out of
 * scope here - those variables live on the host and reach this container only
 * through their `derivedTo` names (`DATABASE_URL`, ...). `feature` and
 * `optional` entries may be absent; the probe that owns them reports the
 * consequence (`valkey` and `mail` skip as optional, `ready` skips without a
 * token).
 *
 * The verifier is shipped inside the image, and the image does not carry
 * `deploy/` (the Dockerfile copies `src`, `scripts`, `drizzle` and `build`).
 * The list is therefore a compiled mirror of the contract; the contract test
 * in `src/lib/server/contract/verify-install.test.ts` derives the set again
 * from `deploy/contract.json` and fails on drift in either direction, so the
 * mirror cannot quietly diverge from the contract it promises to enforce.
 *
 * A legacy `SECRETS_KEY` is deliberately NOT accepted in place of
 * `SECRETS_KEYS`: the keyring still reads it (secrets/keyring.ts), but the
 * install contract marks it `required: false` and the current keyring
 * (`SECRETS_KEYS` + `SECRETS_KEY_ACTIVE`) required. An install that has not
 * rotated reports the gap instead of silently passing.
 */
export const CONTRACT_REQUIRED_ENV = [
	'DATABASE_URL',
	'ORIGIN',
	'BETTER_AUTH_SECRET',
	'ADMIN_SETUP_TOKEN',
	'READY_TOKEN',
	'SECRETS_KEYS',
	'SECRETS_KEY_ACTIVE',
	'SUBSCRIBE_HMAC_KEY',
	'SUBSCRIBE_TOKEN_SECRET',
	'SUPPRESSION_HMAC_KEY',
	'MAIL_EVENTS_HMAC_KEY',
	'SENTINEL_TOKEN'
] as const;

/** Enforcement points that mean "the installation cannot be complete without it". */
const CONTRACT_ENFORCERS = new Set(['installer', 'boot']);

/**
 * Variables whose value must never survive into a `detail`, derived from the
 * contract's `sensitive` flags rather than from a guess about how a secret is
 * spelled.
 *
 * The previous rule matched the name (`SECRET|TOKEN|PASSWORD|_KEY`), which left
 * three kinds of credential in the report: `MAIL_SMTP_PASS` (a password that is
 * not spelled PASSWORD), `BARK_URL` (a capability URL that carries the device
 * key) and `HC_*_URL` (same, one per healthchecks.io check). The contract
 * already answers the question - `sensitive` means "a credential or capability
 * URL and must not reach logs or receipts" - so the list is data, not a
 * heuristic.
 *
 * Compiled mirror for the same reason `CONTRACT_REQUIRED_ENV` is one: the
 * verifier ships inside the image, which does not carry `deploy/`.
 * `verify-install.test.ts` derives the set again from `deploy/contract.json`
 * and fails on drift in either direction.
 */
export const CONTRACT_SENSITIVE_ENV = [
	// compose layer: values the host owns and the app only receives derived.
	'POSTGRES_PASSWORD',
	'OWNER_PASSWORD',
	'RUSTFS_ACCESS_KEY',
	'RUSTFS_SECRET_KEY',
	'DEADMAN_PING_URL',
	'ALERT_WEBHOOK_URL',
	'BARK_URL',
	'DRAIN_HEARTBEAT_TOKEN',
	'HC_DEADMAN_URL',
	'HC_BACKUP_URL',
	// app layer.
	'DATABASE_URL',
	'BETTER_AUTH_SECRET',
	'BETTER_AUTH_SECRETS',
	'ADMIN_SETUP_TOKEN',
	'READY_TOKEN',
	'SECRETS_KEYS',
	'SECRETS_KEY',
	'JOBS_HEARTBEAT_URL',
	'HEALTHCHECKS_RESOURCES_URL',
	'HEALTHCHECKS_MAIL_URL',
	'GITHUB_CLIENT_SECRET',
	'GITHUB_TOKEN',
	'GOOGLE_CLIENT_SECRET',
	'STORAGE_S3_ACCESS_KEY',
	'STORAGE_S3_SECRET_KEY',
	'PROJECTS_GITHUB_TOKEN',
	'PROJECTS_GITLAB_TOKEN',
	'PROJECTS_GITEE_TOKEN',
	'PROJECTS_BITBUCKET_TOKEN',
	'MAIL_SMTP_PASS',
	'MAIL_DKIM_PRIVATE_KEY',
	'SUBSCRIBE_HMAC_KEY',
	'SUBSCRIBE_TOKEN_SECRET',
	'SUPPRESSION_HMAC_KEY',
	'MAIL_EVENTS_HMAC_KEY',
	'BARK_DEVICE_KEY',
	'SENTINEL_TOKEN'
] as const;

/** Membership test for `scrub`: the list is consulted once per env entry. */
const CONTRACT_SENSITIVE = new Set<string>(CONTRACT_SENSITIVE_ENV);

/**
 * Shortest value worth replacing. A sensitive variable can still hold something
 * a substring match would find in ordinary prose (`1`, `on`, `dev`), and
 * replacing those would garble the detail instead of hiding a credential.
 * Every real secret - a password, a token, a capability URL - is longer.
 */
const SCRUB_MIN_LENGTH = 4;

/** The subset of a `deploy/contract.json` env entry this derivation reads. */
export interface ContractEnvEntry {
	name: string;
	layer: string;
	required: boolean;
	sensitive: boolean;
	enforcedBy: string;
}

/**
 * The one derivation rule, shared with the contract test so the test pins the
 * data (the mirror above) and not a second copy of the rule.
 */
export function requiredEnvNamesFromContract(entries: readonly ContractEnvEntry[]): string[] {
	return entries
		.filter(
			(entry) => entry.layer === 'app' && entry.required && CONTRACT_ENFORCERS.has(entry.enforcedBy)
		)
		.map((entry) => entry.name);
}

/** The contract's own answer to "is this value a credential?". */
export function sensitiveEnvNamesFromContract(entries: readonly ContractEnvEntry[]): string[] {
	return entries.filter((entry) => entry.sensitive).map((entry) => entry.name);
}

function missingEnvNames(env: Env): string[] {
	return CONTRACT_REQUIRED_ENV.filter((name) => !text(env, name));
}

function text(env: Env, name: string): string | undefined {
	const value = env[name]?.trim();
	return value ? value : undefined;
}

function messageOf(error: unknown): string {
	if (error instanceof Error) {
		// `fetch failed` hides the useful part (ECONNREFUSED, ENOTFOUND) in the
		// cause; the operator needs both halves to locate the failing hop.
		const cause = (error as { cause?: unknown }).cause;
		const causeMessage = cause instanceof Error ? cause.message : undefined;
		if (causeMessage && !error.message.includes(causeMessage))
			return `${error.message}: ${causeMessage}`;
		return error.message;
	}
	return String(error);
}

/**
 * Remove anything credential-shaped from a detail string. Probes build their
 * own messages and never pass values, but driver errors (postgres, fetch, SMTP)
 * can echo an URL or a password - the report is logged and shipped, so it is
 * scrubbed anyway.
 *
 * Two rules, in order: the URL userinfo form (`scheme://user:secret@host`),
 * which catches a DSN the process built rather than read from `env`; then every
 * value the contract marks `sensitive`. The second rule replaces the
 * `SECRET|TOKEN|PASSWORD|_KEY` name guess, which missed `MAIL_SMTP_PASS` and
 * every capability URL (`BARK_URL`, `HC_*_URL`).
 *
 * Exported for the contract test: the behaviour is a promise about the shipped
 * document, and a regex is exactly the kind of thing that regresses silently.
 */
export function scrub(detail: string, env: Env): string {
	let out = detail.replace(/(\/\/[^/@\s]+):[^/@\s]+@/g, '$1:***@');
	for (const [name, raw] of Object.entries(env)) {
		if (!raw || raw.length < SCRUB_MIN_LENGTH) continue;
		if (!CONTRACT_SENSITIVE.has(name)) continue;
		out = out.split(raw).join('***');
	}
	return out.length > DETAIL_LIMIT ? `${out.slice(0, DETAIL_LIMIT - 3)}...` : out;
}

function formatBytes(bytes: number): string {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)}GiB`;
	if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)}MiB`;
	return `${Math.round(bytes / 1024)}KiB`;
}

/** Loopback by default: the verifier is meant to run inside the app container. */
function appBaseUrl(env: Env): string {
	const explicit = text(env, 'APP_BASE_URL');
	if (explicit) return explicit.replace(/\/+$/, '');
	return `http://127.0.0.1:${text(env, 'PORT') ?? '3000'}`;
}

async function fetchJson(
	url: string,
	init: RequestInit,
	timeoutMs: number
): Promise<{ status: number; body: Record<string, unknown> | null; raw: string }> {
	const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
	const raw = await response.text();
	let body: Record<string, unknown> | null = null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
			body = parsed as Record<string, unknown>;
	} catch {
		body = null;
	}
	return { status: response.status, body, raw };
}

// --- required derivation ----------------------------------------------------

/**
 * `required` is configuration-derived from the contract: an optional dependency that is
 * not configured is a skip, and a skip of a required check fails the install.
 *
 * `ready` is deliberately the one derived check that stays optional: the route
 * fails closed (404) without `READY_TOKEN`, so there is nothing to probe and a
 * skip is the honest answer. The variable's own requirement is not lost - it
 * is in `CONTRACT_REQUIRED_ENV`, so `config` fails on it. One missing token is
 * reported once, by the check that owns the contract, instead of twice.
 */
export function isRequired(id: CheckId, env: Env): boolean {
	switch (id) {
		case 'valkey':
			return Boolean(text(env, 'VALKEY_URL'));
		case 'mail':
			return text(env, 'MAIL_ENABLED') === 'true';
		case 'ready':
			return Boolean(text(env, 'READY_TOKEN'));
		default:
			return true;
	}
}

// --- live probes ------------------------------------------------------------

async function withSql<T>(env: Env, run: (sql: Sql) => Promise<T>): Promise<T> {
	const url = text(env, 'DATABASE_URL');
	if (!url) throw new Error('DATABASE_URL is not set');
	const { default: postgres } = await import('postgres');
	const sql = postgres(url, { max: 1, connect_timeout: 5, idle_timeout: 5 });
	try {
		return await run(sql);
	} finally {
		await sql.end({ timeout: 5 });
	}
}

const probeApp: Probe = async ({ env }) => {
	const url = `${appBaseUrl(env)}/api/health`;
	let response: Awaited<ReturnType<typeof fetchJson>>;
	try {
		response = await fetchJson(url, {}, DEFAULT_TIMEOUT_MS);
	} catch (error) {
		return { status: 'fail', code: 'app_unreachable', detail: scrub(messageOf(error), env) };
	}
	if (response.status !== 200)
		return { status: 'fail', code: 'app_unreachable', detail: `health status=${response.status}` };
	if (response.body?.status !== 'ok')
		return {
			status: 'fail',
			code: 'app_unreachable',
			detail: `health body=${response.raw.slice(0, 120)}`
		};
	const uptime = typeof response.body.uptime === 'number' ? `${response.body.uptime}s` : 'unknown';
	return { status: 'pass', detail: `health=200 uptime=${uptime}` };
};

const probeConfig: Probe = ({ env }) => {
	const missing = missingEnvNames(env);
	if (missing.length > 0)
		return { status: 'fail', code: 'config_missing', detail: `missing=${missing.join(',')}` };
	return { status: 'pass', detail: `present=${CONTRACT_REQUIRED_ENV.length} required` };
};

const probeDb: Probe = async ({ env }) => {
	try {
		await withSql(env, async (sql) => {
			await sql.unsafe('select 1');
		});
	} catch (error) {
		return { status: 'fail', code: 'db_unreachable', detail: scrub(messageOf(error), env) };
	}
	return { status: 'pass', detail: 'select 1' };
};

const JOURNAL_PATH = fileURLToPath(new URL('../drizzle/meta/_journal.json', import.meta.url));

/** One migration file this image ships: its journal tag and the hash of its SQL. */
export interface MigrationFile {
	tag: string;
	hash: string;
	/** Journal `when` (epoch ms): when drizzle-kit generated this migration. */
	when: number | null;
}

/** The newest ledger row: what ran, and when the database recorded it. */
export interface AppliedMigration {
	hash: string;
	/** Ledger `created_at` in epoch ms, or null when the column is unusable. */
	createdAt: number | null;
}

/**
 * Read the image's journal and hash every file it names. The journal lives in
 * `drizzle/meta/`, so the SQL files sit one directory above it. Throws when the
 * journal is missing or malformed; the probe turns that into a skip.
 */
export function readMigrationFiles(journalPath: string = JOURNAL_PATH): MigrationFile[] {
	const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
		entries?: { tag?: unknown; when?: unknown }[];
	};
	if (!Array.isArray(journal.entries)) throw new Error('journal.entries is not an array');
	const sqlDir = path.resolve(path.dirname(journalPath), '..');
	return journal.entries.map((entry, index) => {
		if (typeof entry.tag !== 'string' || entry.tag === '')
			throw new Error(`journal entry ${index} has no tag`);
		return {
			tag: entry.tag,
			hash: sha256Hex(readFileSync(path.join(sqlDir, `${entry.tag}.sql`))),
			when: typeof entry.when === 'number' && Number.isFinite(entry.when) ? entry.when : null
		};
	});
}

/**
 * Compare the newest ledger row against this image's journal.
 *
 * The ledger records what ran, the journal records what this image contains.
 * Aligning them by *hash* rather than by row count is what keeps the check
 * honest across a squash: a release that folds many migrations into one
 * baseline re-stamps the database with a single row whose hash is the baseline
 * file's hash, and that database is up to date even though no 0001..0008 rows
 * exist.
 *
 * An unknown hash has two meanings, and the timestamps tell them apart. The
 * ledger row records `created_at`, the journal entry records `when` (when
 * drizzle-kit generated the file). A row applied *after* this image's newest
 * migration was generated was written by a newer build - the database is
 * ahead, and the operator's action is to deploy the newer image (`db_ahead`).
 * Anything else means the two histories share no hash and no ordering, where
 * neither "behind" nor "ahead" is knowable (`schema_mismatch`); a count of
 * missing files would be a lie in both cases.
 */
export function classifyMigrations(
	files: MigrationFile[],
	applied: AppliedMigration | null
): CheckOutcome {
	const latest = files.at(-1);
	if (!latest)
		return {
			status: 'skip',
			reason: 'migrations_unavailable',
			detail: 'image journal has no entries'
		};
	if (!applied)
		return { status: 'fail', code: 'db_behind', detail: `applied=none expected=${latest.tag}` };
	if (applied.hash === latest.hash)
		return { status: 'pass', detail: `applied=${latest.tag} entries=${files.length}` };
	const known = files.find((file) => file.hash === applied.hash);
	if (known)
		return {
			status: 'fail',
			code: 'db_behind',
			detail: `applied=${known.tag} expected=${latest.tag}`
		};
	if (applied.createdAt !== null && latest.when !== null && applied.createdAt > latest.when)
		return {
			status: 'fail',
			code: 'db_ahead',
			detail: `applied=${applied.hash.slice(0, 12)} created=${new Date(applied.createdAt).toISOString()} image_newest=${latest.tag} when=${new Date(latest.when).toISOString()}`
		};
	return {
		status: 'fail',
		code: 'schema_mismatch',
		detail: `applied=${applied.hash.slice(0, 12)} expected=${latest.tag} ledger hash is not a file in this image`
	};
}

/**
 * Ledger `created_at` in epoch milliseconds. Drizzle's pg ledger stores a
 * bigint of `Date.now()`; an older ledger stores a `timestamp`. A
 * seconds-resolution value (anything that reads as pre-1973 in ms) is
 * promoted, so the comparison against the journal's `when` never mixes units.
 */
export function toEpochMs(value: unknown): number | null {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
	const numeric =
		typeof value === 'bigint'
			? Number(value)
			: typeof value === 'number'
				? value
				: Number(String(value).trim());
	if (!Number.isFinite(numeric)) return null;
	return numeric < 1e11 ? numeric * 1000 : numeric;
}

/** Newest ledger row: the migration last recorded as applied, by `created_at`. */
async function readLatestApplied(env: Env): Promise<AppliedMigration | null> {
	const rows = await withSql(env, (sql) =>
		sql.unsafe<{ hash: string; created_at: unknown }[]>(
			'select hash, created_at from drizzle.__drizzle_migrations order by created_at desc, id desc limit 1'
		)
	);
	const row = rows[0];
	return row ? { hash: row.hash, createdAt: toEpochMs(row.created_at) } : null;
}

export interface MigrationsProbeOptions {
	/** Journal to compare against; defaults to the one shipped in this image. */
	journalPath?: string;
	/** Newest ledger row; defaults to a query against `DATABASE_URL`. */
	readApplied?: (env: Env) => Promise<AppliedMigration | null>;
}

/**
 * The migrations probe. Its two inputs are seams so the unit tests can drive a
 * single-baseline image, a legacy multi-file image, an older ledger and an
 * unreadable one without a database; production wires it to the image and to
 * `postgres`.
 */
export function createMigrationsProbe(options: MigrationsProbeOptions = {}): Probe {
	const readLedger = options.readApplied ?? readLatestApplied;
	return async ({ env }) => {
		let files: MigrationFile[];
		try {
			files = readMigrationFiles(options.journalPath);
		} catch (error) {
			return {
				status: 'skip',
				reason: 'migrations_unavailable',
				detail: `journal unreadable: ${scrub(messageOf(error), env)}`
			};
		}
		let applied: AppliedMigration | null;
		try {
			applied = await readLedger(env);
		} catch (error) {
			return {
				status: 'skip',
				reason: 'migrations_unavailable',
				detail: `ledger unreadable: ${scrub(messageOf(error), env)}`
			};
		}
		return classifyMigrations(files, applied);
	};
}

const probeMigrations = createMigrationsProbe();

const probeValkey: Probe = async ({ env }) => {
	const url = text(env, 'VALKEY_URL');
	if (!url) return { status: 'skip', reason: 'not_configured' };
	const { default: Valkey } = await import('iovalkey');
	const client = new Valkey(url, {
		lazyConnect: true,
		enableOfflineQueue: false,
		maxRetriesPerRequest: 1,
		retryStrategy: () => null
	});
	client.on('error', () => undefined);
	try {
		await client.connect();
		const pong = await client.ping();
		if (pong !== 'PONG')
			return { status: 'fail', code: 'valkey_unreachable', detail: `ping=${pong}` };
		return { status: 'pass', detail: 'PING/PONG' };
	} catch (error) {
		return { status: 'fail', code: 'valkey_unreachable', detail: scrub(messageOf(error), env) };
	} finally {
		client.disconnect();
	}
};

/**
 * The target the storage probe writes to: the application's ACTIVE provider,
 * resolved the way the app resolves it, not a fixed `RUSTFS_*` assumption.
 * `driver` is reported in `detail` so a failed line says which bucket was
 * probed.
 */
export interface StorageTarget {
	driver: 'rustfs' | 's3';
	config: S3StorageConfig;
}

/** A provider that cannot be read is reported by the probe, never thrown. */
class StorageTargetError extends Error {}

/**
 * The live `storage.active` config, with `active.ts`'s strictness: no row is
 * the bootstrap default (bundled RustFS), a present-but-invalid row is a
 * failure rather than a silent switch to a different bucket.
 */
async function readActiveProviderConfig(env: Env): Promise<StorageProviderConfig> {
	const rows = await withSql(env, (sql) =>
		sql.unsafe<{ value: unknown }[]>(
			"select value from options where name = 'storage.active' limit 1"
		)
	);
	if (rows.length === 0) return structuredClone(DEFAULT_STORAGE_ACTIVE).config;
	const parsed = storageActiveSchema.safeParse(rows[0]?.value);
	if (!parsed.success)
		throw new StorageTargetError('storage.active row failed validation; storage is unavailable');
	return parsed.data.config;
}

/**
 * External credentials with the app's read order (`storage_secrets` row first,
 * `STORAGE_S3_*` second, `storage-credentials.ts`): an operator who saved the
 * pair in the settings UI must not see the verifier report a missing key. The
 * imports are lazy so a `driver=local` install (and every unit test) never
 * loads drizzle or the secrets module.
 */
async function readStorageCredentials(env: Env): Promise<SigV4Credentials | null> {
	const url = text(env, 'DATABASE_URL');
	if (!url) throw new StorageTargetError('DATABASE_URL is not set');
	const [{ default: postgres }, { drizzle }, { resolveStorageCredentials }] = await Promise.all([
		import('postgres'),
		import('drizzle-orm/postgres-js'),
		import('../src/lib/server/secrets/storage-credentials.ts')
	]);
	const sql = postgres(url, { max: 1, connect_timeout: 5, idle_timeout: 5 });
	try {
		return await resolveStorageCredentials(drizzle(sql) as never, {
			getEnv: (name) => env[name]
		});
	} finally {
		await sql.end({ timeout: 5 });
	}
}

/** Provider row -> adapter config. Throws when the shape cannot be signed. */
async function resolveStorageTarget(env: Env): Promise<StorageTarget> {
	const provider = await readActiveProviderConfig(env);
	const credentials = provider.driver === 'local' ? null : await readStorageCredentials(env);
	return {
		driver: provider.driver === 'local' ? 'rustfs' : 's3',
		config: storageConfigForProvider(provider, { source: env, credentials })
	};
}

/**
 * The signed URL and canonical URI for one key. `forcePathStyle` is the only
 * addressing switch (see storage/config.ts): `true` is `endpoint/bucket/key`
 * (RustFS, MinIO), `false` is `bucket.endpoint/key` (AWS S3 and friends).
 */
function requestTarget(
	config: S3StorageConfig,
	key: string
): { url: string; canonicalUri: string } {
	if (config.forcePathStyle) {
		const canonicalUri = `/${uriEncode(config.bucket, true)}/${uriEncode(key, false)}`;
		return { url: `${config.endpoint}${canonicalUri}`, canonicalUri };
	}
	const canonicalUri = `/${uriEncode(key, false)}`;
	const url = new URL(config.endpoint);
	url.host = `${config.bucket}.${url.host}`;
	url.pathname = canonicalUri;
	return { url: url.toString(), canonicalUri };
}

async function s3Call(
	config: S3StorageConfig,
	method: 'PUT' | 'GET' | 'HEAD' | 'DELETE',
	key: string,
	options: { body?: string; fetchImpl?: typeof fetch } = {}
): Promise<{ status: number; body: string }> {
	const { url, canonicalUri } = requestTarget(config, key);
	const payloadHash = options.body === undefined ? EMPTY_PAYLOAD_SHA256 : sha256Hex(options.body);
	const signed = signRequest(
		{
			method,
			canonicalUri,
			headers: [
				['host', new URL(url).host],
				['x-amz-content-sha256', payloadHash]
			],
			payloadHash,
			region: config.region,
			service: 's3',
			date: new Date()
		},
		config.credentials
	);
	const response = await (options.fetchImpl ?? fetch)(url, {
		method,
		headers: Object.fromEntries(signed.headers),
		body: options.body,
		signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
	});
	return { status: response.status, body: method === 'HEAD' ? '' : await response.text() };
}

export interface StorageProbeOptions {
	/** Network seam: the unit tests answer without a bucket. */
	fetch?: typeof fetch;
	/** Target seam: the unit tests supply a provider without a database. */
	readTarget?: (env: Env) => Promise<StorageTarget>;
}

/**
 * The storage probe: PUT/GET/HEAD/DELETE one throwaway object on the bucket the
 * application is actually using. Both drivers go through the same four calls -
 * the app's own config builder decides the endpoint, the bucket and the
 * addressing, so a cutover to an external provider is verified instead of
 * being masked by a hard-coded RustFS check.
 */
export function createStorageProbe(options: StorageProbeOptions = {}): Probe {
	const targetOf = options.readTarget ?? resolveStorageTarget;
	const fetchImpl = options.fetch ?? fetch;
	return async ({ env }) => {
		let target: StorageTarget;
		try {
			target = await targetOf(env);
		} catch (error) {
			return { status: 'fail', code: 's3_config_missing', detail: scrub(messageOf(error), env) };
		}
		const { driver, config } = target;
		const key = `install-verify/${randomUUID()}.txt`;
		const payload = 'install-verify';
		let stage: 'put' | 'get' | 'head' | 'delete' = 'put';
		const call = (method: 'PUT' | 'GET' | 'HEAD' | 'DELETE', body?: string) =>
			s3Call(config, method, key, { body, fetchImpl });
		try {
			const put = await call('PUT', payload);
			if (put.status !== 200 && put.status !== 201)
				return {
					status: 'fail',
					code: 's3_put_failed',
					detail: `driver=${driver} PUT status=${put.status}`
				};
			stage = 'get';
			const get = await call('GET');
			if (get.status !== 200)
				return {
					status: 'fail',
					code: 's3_get_failed',
					detail: `driver=${driver} GET status=${get.status}`
				};
			if (get.body !== payload)
				return {
					status: 'fail',
					code: 's3_get_failed',
					detail: `driver=${driver} GET body mismatch`
				};
			stage = 'head';
			const head = await call('HEAD');
			if (head.status !== 200)
				return {
					status: 'fail',
					code: 's3_head_failed',
					detail: `driver=${driver} HEAD status=${head.status}`
				};
			stage = 'delete';
			const remove = await call('DELETE');
			if (remove.status !== 204 && remove.status !== 200)
				return {
					status: 'fail',
					code: 's3_delete_failed',
					detail: `driver=${driver} DELETE status=${remove.status}`
				};
		} catch (error) {
			return {
				status: 'fail',
				code: `s3_${stage}_failed`,
				detail: `driver=${driver} ${scrub(messageOf(error), env)}`
			};
		}
		return { status: 'pass', detail: `driver=${driver} PUT/GET/HEAD/DELETE` };
	};
}

const probeStorage = createStorageProbe();

interface SmtpReply {
	code: number;
	text: string;
}

/** Accumulates SMTP replies: a reply ends at the first `NNN ` line (not `NNN-`). */
function replyReader(socket: Socket): (deadline: number) => Promise<SmtpReply> {
	let buffer = '';
	let failure: Error | null = null;
	const waiters: (() => void)[] = [];
	const wake = () => {
		for (const waiter of waiters.splice(0)) waiter();
	};
	socket.setEncoding('utf8');
	socket.on('data', (chunk: string) => {
		buffer += chunk;
		wake();
	});
	socket.on('error', (error: Error) => {
		failure = error;
		wake();
	});
	socket.on('close', () => {
		failure ??= new Error('connection closed');
		wake();
	});

	return async (deadline: number): Promise<SmtpReply> => {
		for (;;) {
			const lines = buffer.split('\r\n');
			for (let i = 0; i < lines.length - 1; i++) {
				const match = /^(\d{3}) /.exec(lines[i]);
				if (!match) continue;
				const text = lines.slice(0, i + 1).join('\n');
				buffer = lines.slice(i + 1).join('\r\n');
				return { code: Number(match[1]), text };
			}
			if (failure) throw failure;
			if (Date.now() > deadline) throw new Error('SMTP reply timeout');
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, Math.max(1, deadline - Date.now()));
				waiters.push(() => {
					clearTimeout(timer);
					resolve();
				});
			});
		}
	};
}

function connectSmtp(host: string, port: number, secure: boolean): Promise<Socket> {
	return new Promise((resolve, reject) => {
		const socket = secure
			? tlsConnect({ host, port, servername: host })
			: netConnect({ host, port });
		const event = secure ? 'secureConnect' : 'connect';
		const timer = setTimeout(() => {
			socket.destroy();
			reject(new Error(`connect timeout ${host}:${port}`));
		}, DEFAULT_TIMEOUT_MS);
		socket.once(event, () => {
			clearTimeout(timer);
			resolve(socket);
		});
		socket.once('error', (error) => {
			clearTimeout(timer);
			reject(error);
		});
	});
}

async function smtpConversation(env: Env, host: string, port: number, secure: boolean) {
	const deadline = Date.now() + DEFAULT_TIMEOUT_MS;
	let socket = await connectSmtp(host, port, secure);
	try {
		let read = replyReader(socket);
		const banner = await read(deadline);
		if (banner.code !== 220) return { ok: false, code: 'smtp_connect_failed', text: banner.text };

		socket.write(`EHLO install-verify\r\n`);
		let ehlo = await read(deadline);
		if (ehlo.code !== 250) return { ok: false, code: 'smtp_ehlo_failed', text: ehlo.text };

		if (!secure) {
			if (!/STARTTLS/i.test(ehlo.text))
				return {
					ok: false,
					code: 'smtp_starttls_failed',
					text: 'server does not advertise STARTTLS'
				};
			socket.write('STARTTLS\r\n');
			const starttls = await read(deadline);
			if (starttls.code !== 220)
				return { ok: false, code: 'smtp_starttls_failed', text: starttls.text };
			const upgraded = tlsConnect({ socket, servername: host });
			await new Promise<void>((resolve, reject) => {
				upgraded.once('secureConnect', resolve);
				upgraded.once('error', reject);
			});
			socket = upgraded;
			read = replyReader(socket);
			socket.write(`EHLO install-verify\r\n`);
			ehlo = await read(deadline);
			if (ehlo.code !== 250)
				return { ok: false, code: 'smtp_ehlo_failed', text: `post-STARTTLS ${ehlo.text}` };
		}

		socket.write('QUIT\r\n');
		return { ok: true, code: '', text: secure ? 'implicit' : 'starttls' };
	} finally {
		socket.destroy();
	}
}

const probeMail: Probe = async ({ env }) => {
	if (text(env, 'MAIL_ENABLED') !== 'true') return { status: 'skip', reason: 'mail_disabled' };
	const host = text(env, 'MAIL_SMTP_HOST');
	if (!host)
		return { status: 'fail', code: 'smtp_connect_failed', detail: 'MAIL_SMTP_HOST is not set' };
	const port = Number(text(env, 'MAIL_SMTP_PORT') ?? '587');
	if (!Number.isInteger(port) || port <= 0 || port > 65535)
		return { status: 'fail', code: 'smtp_connect_failed', detail: `MAIL_SMTP_PORT invalid` };
	const secure = text(env, 'MAIL_SMTP_SECURE') === 'true' || port === 465;
	try {
		const result = await smtpConversation(env, host, port, secure);
		if (!result.ok)
			return { status: 'fail', code: result.code, detail: scrub(result.text.slice(0, 200), env) };
		return { status: 'pass', detail: `ehlo=ok starttls=${result.text}` };
	} catch (error) {
		return { status: 'fail', code: 'smtp_connect_failed', detail: scrub(messageOf(error), env) };
	}
};

const probeReady: Probe = async ({ env }) => {
	const token = text(env, 'READY_TOKEN');
	if (!token) return { status: 'skip', reason: 'ready_token_missing' };
	let response: Awaited<ReturnType<typeof fetchJson>>;
	try {
		response = await fetchJson(
			`${appBaseUrl(env)}/api/ready`,
			{ headers: { authorization: `Bearer ${token}` } },
			DEFAULT_TIMEOUT_MS
		);
	} catch (error) {
		return { status: 'fail', code: 'ready_not_ready', detail: scrub(messageOf(error), env) };
	}
	const status = typeof response.body?.status === 'string' ? response.body.status : 'unknown';
	if (response.status !== 200 || status !== 'ready')
		return {
			status: 'fail',
			code: 'ready_not_ready',
			detail: `status=${response.status} body=${status}`
		};
	return { status: 'pass', detail: 'status=ready' };
};

const probeDrain: Probe = async ({ env }) => {
	type Row = { schedules: number; last_run: string | Date | null };
	let row: Row;
	try {
		const rows = await withSql(env, (sql) =>
			sql.unsafe<Row[]>(
				`select (select count(*) from job_schedules where is_enabled)::int as schedules,
					(select max(started_at) from job_runs) as last_run`
			)
		);
		row = rows[0] as Row;
	} catch (error) {
		return { status: 'fail', code: 'drain_stale', detail: scrub(messageOf(error), env) };
	}
	const schedules = Number(row.schedules ?? 0);
	if (schedules < 1) return { status: 'fail', code: 'schedule_missing', detail: 'schedules=0' };
	if (!row.last_run) return { status: 'pass', detail: `schedules=${schedules} last_run=none` };
	const last = row.last_run instanceof Date ? row.last_run : new Date(row.last_run);
	const age = Date.now() - last.getTime();
	if (!Number.isFinite(age) || age > DRAIN_STALE_MS)
		return {
			status: 'fail',
			code: 'drain_stale',
			detail: `last_run=${last.toISOString()} age=${Math.round(age / 60000)}min`
		};
	return { status: 'pass', detail: `schedules=${schedules} last_run=${last.toISOString()}` };
};

export interface DiskCandidate {
	path: string;
	/** Why this path is in the chain (`DATA_DIR`, `/data`, `cwd`). */
	source: string;
}

export interface DiskProbeOptions {
	/** Candidate directories, first writable one wins. */
	candidates?: (env: Env) => DiskCandidate[];
	minFreeBytes?: number;
}

/**
 * Where the data volume may be. `DATA_DIR` is the contract's answer; the
 * container image also mounts `/data`, and the last resort is the working
 * directory the verifier was started from. Duplicates are dropped so a
 * `DATA_DIR=/data` install probes that path once.
 */
export function defaultDiskCandidates(env: Env): DiskCandidate[] {
	const candidates: DiskCandidate[] = [];
	const dataDir = text(env, 'DATA_DIR');
	if (dataDir) candidates.push({ path: dataDir, source: 'DATA_DIR' });
	if (existsSync('/data')) candidates.push({ path: '/data', source: '/data' });
	candidates.push({ path: process.cwd(), source: 'cwd' });
	const seen = new Set<string>();
	return candidates.filter((candidate) => {
		const resolved = path.resolve(candidate.path);
		if (seen.has(resolved)) return false;
		seen.add(resolved);
		return true;
	});
}

function writeFailure(error: unknown): string {
	const code = (error as NodeJS.ErrnoException).code;
	return code ?? messageOf(error);
}

/**
 * The disk probe: the first writable candidate must also have room. A chain
 * that cannot find a writable directory is a `fail`, never a `skip` - a
 * verifier that quietly declines to check the volume would report `ok` for an
 * install that cannot store a file. `detail` names every path it tried, which
 * is the only way an operator can tell "DATA_DIR points at a dead NFS mount"
 * from "the image lost its /data mount".
 */
export function createDiskProbe(options: DiskProbeOptions = {}): Probe {
	const candidatesOf = options.candidates ?? defaultDiskCandidates;
	const minFreeBytes = options.minFreeBytes ?? DISK_MIN_FREE_BYTES;
	return async ({ env }) => {
		const tried: string[] = [];
		for (const candidate of candidatesOf(env)) {
			const handle = path.join(candidate.path, `.install-verify-${randomUUID()}`);
			try {
				await writeFile(handle, 'ok', { mode: 0o600 });
			} catch (error) {
				tried.push(`${candidate.path} (${writeFailure(error)})`);
				continue;
			}
			await rm(handle, { force: true }).catch(() => undefined);
			let free: number;
			try {
				const stats = await statfs(candidate.path);
				free = Number(stats.bavail) * Number(stats.bsize);
			} catch (error) {
				tried.push(`${candidate.path} (statfs: ${writeFailure(error)})`);
				continue;
			}
			if (free < minFreeBytes)
				return {
					status: 'fail',
					code: 'disk_low',
					detail: `path=${candidate.path} source=${candidate.source} free=${formatBytes(free)}`
				};
			const skipped = tried.length > 0 ? ` skipped=${tried.join(';')}` : '';
			return {
				status: 'pass',
				detail: `path=${candidate.path} source=${candidate.source} free=${formatBytes(free)} writable=true${skipped}`
			};
		}
		return {
			status: 'fail',
			code: 'disk_unwritable',
			detail: scrub(`tried ${tried.join('; ') || 'no candidates'}`, env)
		};
	};
}

const probeDisk = createDiskProbe();

export const LIVE_PROBES: Probes = {
	app: probeApp,
	config: probeConfig,
	db: probeDb,
	migrations: probeMigrations,
	valkey: probeValkey,
	storage: probeStorage,
	mail: probeMail,
	ready: probeReady,
	drain: probeDrain,
	disk: probeDisk
};

// --- runner -----------------------------------------------------------------

class VerifyTimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new VerifyTimeoutError(`exceeded ${ms}ms`)), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				reject(error);
			}
		);
	});
}

export interface RunVerifyOptions {
	env?: Env;
	/** Replace any subset of the live probes; the rest stay live. */
	probes?: Partial<Probes>;
	now?: () => Date;
	timeoutMs?: number;
	app?: Partial<AppInfo>;
}

function readAppInfo(env: Env, override: Partial<AppInfo> | undefined): AppInfo {
	let version = text(env, 'APP_VERSION') ?? '';
	if (!version) {
		try {
			const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
				version?: string;
			};
			version = pkg.version ?? '';
		} catch {
			version = '';
		}
	}
	return {
		version,
		commit: text(env, 'APP_COMMIT') ?? text(env, 'GIT_COMMIT') ?? '',
		contractVersion: text(env, 'CONTRACT_VERSION') ?? '',
		...override
	};
}

async function runCheck(
	id: CheckId,
	probe: Probe,
	env: Env,
	timeoutMs: number
): Promise<CheckResult> {
	const required = isRequired(id, env);
	const started = Date.now();
	let status: CheckStatus;
	let reason: string | undefined;
	let code: string | undefined;
	let detail: string | undefined;
	try {
		const outcome = await withTimeout(
			Promise.resolve().then(() => probe({ env })),
			timeoutMs
		);
		status = outcome.status;
		reason = outcome.reason;
		code = outcome.code;
		detail = outcome.detail;
		if (status === 'skip' && !reason) reason = 'unspecified';
		if (detail) detail = scrub(detail, env);
	} catch (error) {
		if (error instanceof VerifyTimeoutError) {
			status = 'timeout';
			code = `${id}_timeout`;
			detail = error.message;
		} else {
			status = 'error';
			code = `${id}_error`;
			detail = scrub(messageOf(error), env);
		}
	}
	return {
		id,
		required,
		status,
		...(reason ? { reason } : {}),
		...(code ? { code } : {}),
		...(detail ? { detail } : {}),
		durationMs: Math.max(0, Date.now() - started)
	};
}

/**
 * Run every check and aggregate. `ok` is exactly "every required check is
 * `pass`": a required skip/error/timeout is a failure of the installation, an
 * optional skip is not.
 */
export async function runVerify(options: RunVerifyOptions = {}): Promise<InstallVerifyReport> {
	const env = options.env ?? process.env;
	const now = options.now ?? (() => new Date());
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const probes: Probes = { ...LIVE_PROBES, ...options.probes };
	const startedAt = now().toISOString();
	const checks: CheckResult[] = [];
	for (const id of CHECK_IDS) checks.push(await runCheck(id, probes[id], env, timeoutMs));
	const finishedAt = now().toISOString();
	return {
		schema: VERIFY_SCHEMA,
		ok: checks.every((check) => !check.required || check.status === 'pass'),
		startedAt,
		finishedAt,
		app: readAppInfo(env, options.app),
		checks
	};
}

/** 0 = all required passed, 1 = completed with a required failure. */
export function exitCodeFor(report: InstallVerifyReport): 0 | 1 {
	return report.ok ? 0 : 1;
}

// --- CLI --------------------------------------------------------------------

export interface CliWriters {
	stdout(line: string): void;
	stderr(line: string): void;
}

const DEFAULT_WRITERS: CliWriters = {
	stdout: (line) => console.log(line),
	stderr: (line) => console.error(line)
};

export interface CliDependencies {
	env?: Env;
	probes?: Partial<Probes>;
	now?: () => Date;
	timeoutMs?: number;
	app?: Partial<AppInfo>;
}

const USAGE = `install verify — check that this installation works

usage:
  node bin/lair install verify [--json] [--help]

  --json   print the install-verify/v1 document on stdout (nothing else)
  --help   this text

checks (id, default required):
  app         true   GET /api/health answers 200 with status=ok
  config      true   every required variable in deploy/contract.json is present
  db          true   connection + select 1
  migrations  true   drizzle ledger vs this image's journal (hash, then time)
  valkey      VR     PING; required only when VALKEY_URL is set
  storage     true   PUT/GET/HEAD/DELETE on the active bucket (rustfs or s3)
  mail        ME     SMTP EHLO + STARTTLS; required only when MAIL_ENABLED=true
  ready       RT     GET /api/ready with the bearer; required only with READY_TOKEN
  drain       true   job_schedules >= 1 and the newest job_runs row is fresh
  disk        true   DATA_DIR, else /data, else cwd: writable with 1 GiB free

  VR = VALKEY_URL   ME = MAIL_ENABLED   RT = READY_TOKEN

environment:
  APP_BASE_URL   base URL to probe (default http://127.0.0.1:\${PORT:-3000})
  APP_VERSION / APP_COMMIT / CONTRACT_VERSION   reported in app.*
  INSTALL_VERIFY_TIMEOUT_MS   per-check ceiling (default ${DEFAULT_TIMEOUT_MS})

exit: 0 all required checks passed; 1 a required check did not pass;
      2 the verifier could not run (usage or internal error)`;

function printHuman(report: InstallVerifyReport, writers: CliWriters): void {
	const { app } = report;
	const appLine = [
		app.version ? `version=${app.version}` : 'version=?',
		app.commit ? `commit=${app.commit}` : 'commit=?',
		app.contractVersion ? `contract=${app.contractVersion}` : 'contract=?'
	].join(' ');
	writers.stdout(`${report.schema}`);
	writers.stdout(`app ${appLine}`);
	for (const check of report.checks) {
		const label = check.status.toUpperCase().padEnd(5);
		const required = check.required ? '' : ' (optional)';
		const reason = check.reason ? ` ${check.reason}` : '';
		const code = check.code ? ` ${check.code}:` : '';
		const detail = check.detail ? ` ${check.detail}` : '';
		writers.stdout(
			`  ${label} ${check.id.padEnd(12)}${reason}${code}${detail}  ${check.durationMs}ms${required}`
		);
	}
	const required = report.checks.filter((check) => check.required);
	const passed = required.filter((check) => check.status === 'pass').length;
	const failed = required.filter((check) => check.status !== 'pass').length;
	const skipped = report.checks.filter((check) => check.status === 'skip').length;
	writers.stdout(
		`${report.ok ? 'OK' : 'FAILED'} — required ${passed}/${required.length} passed, ${failed} failed; ${skipped} skipped`
	);
}

/**
 * CLI entry. Returns the exit code instead of calling `process.exit` so the
 * three-state mapping is a unit-testable function rather than process state.
 */
export async function main(
	argv: string[],
	writers: CliWriters = DEFAULT_WRITERS,
	deps: CliDependencies = {}
): Promise<number> {
	let json = false;
	for (const argument of argv) {
		if (argument === '--json') {
			json = true;
		} else if (argument === '--help' || argument === '-h') {
			writers.stdout(USAGE);
			return 0;
		} else {
			writers.stderr(`install verify: unknown argument: ${argument}`);
			writers.stderr(USAGE);
			return 2;
		}
	}

	let report: InstallVerifyReport;
	try {
		const timeoutMs = text(deps.env ?? process.env, 'INSTALL_VERIFY_TIMEOUT_MS');
		report = await runVerify({
			...deps,
			timeoutMs: deps.timeoutMs ?? (timeoutMs ? Number(timeoutMs) : undefined)
		});
	} catch (error) {
		writers.stderr(`install verify: could not complete: ${messageOf(error)}`);
		return 2;
	}

	if (json) writers.stdout(JSON.stringify(report, null, 2));
	else printHuman(report, writers);
	return exitCodeFor(report);
}

/** True when this module is the process entry point (`node scripts/verify-install.ts`). */
function invokedDirectly(): boolean {
	const entry = process.argv[1];
	if (!entry) return false;
	return pathToFileURL(path.resolve(entry)).href === import.meta.url;
}

if (invokedDirectly()) {
	main(process.argv.slice(2)).then(
		(code) => {
			process.exitCode = code;
		},
		(error: unknown) => {
			console.error(`install verify: could not complete: ${messageOf(error)}`);
			process.exitCode = 2;
		}
	);
}

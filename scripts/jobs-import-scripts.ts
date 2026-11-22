// scripts/jobs-import-scripts.ts
//
// One-way backfill from the filesystem user layer (`$DATA_DIR/jobs`) into
// `job_scripts`, the database source of truth. The filesystem layout is the
// pre-DB one: `<name>.ts` plus an optional `.meta/<name>.json` sidecar.
//
// Semantics:
//   - every `*.ts` that maps to a job name is read; `_sdk.*`, `package.json`,
//     `new.ts` and malformed names are ignored exactly like the user layer;
//   - sha256 of the source (UTF-8, the same encoding the loader verifies) is
//     compared with the existing `content_hash`;
//   - a row that does not exist is inserted;
//   - a row with the same hash is unchanged (idempotent re-runs report 0
//     changes; metadata is not rewritten);
//   - a row with a different hash is a conflict: the whole import aborts
//     before writing anything and reports every conflict, unless --force
//     replaces the row;
//   - dry-run is the default; --apply is required to write.
//
// The script never prints script code: the source can be sensitive (see the
// job-scripts threat model), so reports carry names and hashes only.
//
// Pure Node: no `$lib` alias, no extensionless relative imports. The database
// is reached through the injectable `ScriptStore`, so tests exercise the whole
// flow against an in-memory store.
//
//   pnpm ops jobs import-scripts [--dir PATH] [--apply] [--force]

import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { jobsDir, resolveDataDir } from '../src/lib/server/jobs/data-dir.ts';
import {
	isCanonicalJobName,
	jobNameForUserFile,
	readUserJobMeta
} from '../src/lib/server/jobs/user-layer.ts';
import type { UserJobMeta } from '../src/lib/server/jobs/user-layer.ts';

/** Mirrors `job_scripts_code_size_check` (256 KiB of UTF-8 source). */
export const MAX_SCRIPT_BYTES = 262_144;

const HASH_RE = /^[0-9a-f]{64}$/;

/** Metadata shared by an imported file and a stored row. */
export interface ScriptMeta {
	name: string;
	/** Lowercase sha256 hex of `code` (UTF-8). */
	contentHash: string;
	builtinHash: string | null;
	/** ISO-8601 timestamp, or null when the script was not forked. */
	forkedAt: string | null;
	dismissedHashes: string[];
	timeoutMs: number | null;
}

/** A full row, including source (only the exporter needs the code). */
export interface StoredScript extends ScriptMeta {
	code: string;
}

/**
 * The database surface this tool needs. Implemented for postgres.js below;
 * tests pass an in-memory implementation. `listMeta` deliberately omits
 * `code` so an import never pulls every script's source into memory.
 */
export interface ScriptStore {
	listMeta(): Promise<ScriptMeta[]>;
	listAll(): Promise<StoredScript[]>;
	insert(row: StoredScript): Promise<void>;
	/** Upsert: overwrite the row's source and metadata (--force path). */
	replace(row: StoredScript): Promise<void>;
}

export interface ImportConflict {
	name: string;
	dbHash: string;
	fileHash: string;
}

export interface ImportReport {
	ok: boolean;
	/** True only when rows were actually written. */
	applied: boolean;
	scanned: number;
	inserts: string[];
	replaces: string[];
	unchanged: string[];
	conflicts: ImportConflict[];
	errors: string[];
}

export interface ImportOptions {
	/** The jobs directory (holds `*.ts` and `.meta/`), not the data dir. */
	dir: string;
	apply: boolean;
	force: boolean;
	store: ScriptStore;
	/** Defaults to console.log; tests pass a sink. */
	log?: (line: string) => void;
}

/** sha256 of the UTF-8 source - the exact contract of `job_scripts.content_hash`. */
export function scriptContentHash(code: string): string {
	return createHash('sha256').update(code, 'utf8').digest('hex');
}

function shortHash(hash: string): string {
	return hash.slice(0, 12);
}

function normalizeDismissed(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === 'string')
		: [];
}

function normalizeDate(value: Date | string | null): string | null {
	if (value === null) return null;
	const date = value instanceof Date ? value : new Date(value);
	return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

interface DbMetaRow {
	name: string;
	code?: string;
	contentHash: string;
	builtinHash: string | null;
	forkedAt: Date | string | null;
	dismissedHashes: unknown;
	timeoutMs: number | null;
}

type ScriptSql = ReturnType<typeof postgres>;

function toMeta(row: DbMetaRow): ScriptMeta {
	return {
		name: row.name,
		contentHash: row.contentHash,
		builtinHash: row.builtinHash,
		forkedAt: normalizeDate(row.forkedAt),
		dismissedHashes: normalizeDismissed(row.dismissedHashes),
		timeoutMs: row.timeoutMs
	};
}

function toStored(row: DbMetaRow): StoredScript {
	return { ...toMeta(row), code: row.code ?? '' };
}

/**
 * One SQL statement shared by insert and forced replace. `insert` refuses to
 * touch an existing row so a row created after planning cannot be overwritten
 * silently; `replace` upserts because --force is an explicit overwrite.
 *
 * `dismissed_hashes` is handed over as the raw array: postgres.js serializes a
 * jsonb parameter itself, so pre-stringifying it sent a JSON *string* and the
 * insert tripped `job_scripts_dismissed_shape_check` (stop-write drill finding).
 */
async function writeRow(sql: ScriptSql, row: StoredScript, overwrite: boolean): Promise<void> {
	if (overwrite) {
		await sql`
			insert into job_scripts
				(name, code, content_hash, builtin_hash, forked_at, dismissed_hashes, timeout_ms)
			values (
				${row.name}, ${row.code}, ${row.contentHash}, ${row.builtinHash},
				${row.forkedAt}::timestamptz, ${row.dismissedHashes}::jsonb,
				${row.timeoutMs}
			)
			on conflict (name) do update set
				code = excluded.code,
				content_hash = excluded.content_hash,
				builtin_hash = excluded.builtin_hash,
				forked_at = excluded.forked_at,
				dismissed_hashes = excluded.dismissed_hashes,
				timeout_ms = excluded.timeout_ms,
				updated_at = now()
		`;
		return;
	}
	const inserted = await sql`
		insert into job_scripts
			(name, code, content_hash, builtin_hash, forked_at, dismissed_hashes, timeout_ms)
		values (
			${row.name}, ${row.code}, ${row.contentHash}, ${row.builtinHash},
			${row.forkedAt}::timestamptz, ${row.dismissedHashes}::jsonb,
			${row.timeoutMs}
		)
		on conflict (name) do nothing
		returning name
	`;
	if (inserted.length === 0) {
		throw new Error(
			`a job_scripts row for "${row.name}" appeared while importing; re-run the import`
		);
	}
}

/** postgres.js-backed store used by the CLI. */
export function createPostgresScriptStore(sql: ScriptSql): ScriptStore {
	return {
		async listMeta() {
			const rows = await sql<DbMetaRow[]>`
				select name, content_hash as "contentHash", builtin_hash as "builtinHash",
				       forked_at as "forkedAt", dismissed_hashes as "dismissedHashes",
				       timeout_ms as "timeoutMs"
				from job_scripts
				order by name
			`;
			return rows.map(toMeta);
		},
		async listAll() {
			const rows = await sql<DbMetaRow[]>`
				select name, code, content_hash as "contentHash", builtin_hash as "builtinHash",
				       forked_at as "forkedAt", dismissed_hashes as "dismissedHashes",
				       timeout_ms as "timeoutMs"
				from job_scripts
				order by name
			`;
			return rows.map(toStored);
		},
		async insert(row) {
			await writeRow(sql, row, false);
		},
		async replace(row) {
			await writeRow(sql, row, true);
		}
	};
}

/** One `*.ts` file plus its sidecar, validated enough for the DB CHECKs. */
interface FileScript {
	name: string;
	file: string;
	code: string;
	contentHash: string;
	meta: UserJobMeta;
}

/**
 * Read and validate the directory. Unreadable/oversized files and the sidecar
 * fields the database would reject outright (a malformed builtin hash or
 * timestamp) are hard errors: importing a partial view of a fork would be
 * worse than failing. Fields the user layer already normalizes (out-of-range
 * timeouts, non-array dismissal lists) keep that normalization.
 */
export async function readScriptFiles(dir: string): Promise<{
	scripts: FileScript[];
	errors: string[];
}> {
	const scripts: FileScript[] = [];
	const errors: string[] = [];
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch (error) {
		const code = (error as { code?: string }).code;
		if (code === 'ENOENT' || code === 'ENOTDIR') {
			return { scripts: [], errors: [`${dir} is not a readable jobs directory`] };
		}
		throw error;
	}
	for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.isFile()) continue;
		const name = jobNameForUserFile(entry.name);
		if (name === null || !isCanonicalJobName(name)) continue;
		const file = join(dir, entry.name);
		let code: string;
		try {
			code = (await readFile(file)).toString('utf8');
		} catch (error) {
			errors.push(`${entry.name}: cannot read (${(error as Error).message})`);
			continue;
		}
		if (Buffer.byteLength(code, 'utf8') > MAX_SCRIPT_BYTES) {
			errors.push(`${entry.name}: source exceeds the 256 KiB job_scripts limit`);
			continue;
		}
		const meta = (await readUserJobMeta(dir, name)) ?? {};
		if (meta.builtin_hash !== undefined && !HASH_RE.test(meta.builtin_hash)) {
			errors.push(`${entry.name}: .meta builtin_hash must be 64 lowercase hex characters`);
			continue;
		}
		if (meta.forked_at !== undefined && Number.isNaN(Date.parse(meta.forked_at))) {
			errors.push(`${entry.name}: .meta forked_at is not a valid timestamp`);
			continue;
		}
		scripts.push({
			name,
			file,
			code,
			contentHash: scriptContentHash(code),
			meta
		});
	}
	return { scripts, errors };
}

function toStoredScript(script: FileScript): StoredScript {
	return {
		name: script.name,
		code: script.code,
		contentHash: script.contentHash,
		builtinHash: script.meta.builtin_hash ?? null,
		forkedAt: script.meta.forked_at ?? null,
		dismissedHashes: script.meta.dismissed_hashes ?? [],
		timeoutMs: script.meta.timeout_ms ?? null
	};
}

/**
 * Import every script in `dir`. The conflict set is computed in full before the first
 * write, so a conflict can never leave a half-imported directory behind; a
 * failed write stops the run, and re-running is safe (already-written rows
 * hash-match and are skipped).
 */
export async function runImportScripts(options: ImportOptions): Promise<ImportReport> {
	const log = options.log ?? ((line: string) => console.log(line));
	const report: ImportReport = {
		ok: true,
		applied: false,
		scanned: 0,
		inserts: [],
		replaces: [],
		unchanged: [],
		conflicts: [],
		errors: []
	};

	const { scripts, errors } = await readScriptFiles(options.dir);
	report.scanned = scripts.length;
	if (errors.length > 0) {
		report.errors = errors;
		report.ok = false;
		log(`jobs import-scripts: ${options.dir}`);
		for (const error of errors) log(`  error    ${error}`);
		log('aborted: the filesystem did not validate; no changes written');
		return report;
	}
	if (scripts.length === 0) {
		log(`jobs import-scripts: ${options.dir}`);
		log('no job scripts found; nothing to import');
		return report;
	}

	let existing: ScriptMeta[];
	try {
		existing = await options.store.listMeta();
	} catch (error) {
		report.ok = false;
		report.errors.push(`cannot read job_scripts: ${(error as Error).message}`);
		log(`jobs import-scripts: ${options.dir}`);
		log(`  error    ${report.errors[0]}`);
		return report;
	}
	const byName = new Map(existing.map((row) => [row.name, row]));

	const planInserts: FileScript[] = [];
	const planReplaces: FileScript[] = [];
	const planUnchanged: FileScript[] = [];
	for (const script of scripts) {
		const row = byName.get(script.name);
		if (!row) {
			planInserts.push(script);
		} else if (row.contentHash === script.contentHash) {
			planUnchanged.push(script);
		} else if (options.force) {
			planReplaces.push(script);
		} else {
			report.conflicts.push({
				name: script.name,
				dbHash: row.contentHash,
				fileHash: script.contentHash
			});
		}
	}

	log(`jobs import-scripts: ${options.dir} (${options.apply ? 'apply' : 'dry-run'})`);
	for (const script of planInserts)
		log(`  insert   ${script.name}  ${shortHash(script.contentHash)}`);
	for (const script of planReplaces) {
		const row = byName.get(script.name);
		log(
			`  replace  ${script.name}  ${shortHash(row?.contentHash ?? '')} -> ${shortHash(script.contentHash)} (--force)`
		);
	}
	for (const script of planUnchanged) log(`  unchanged ${script.name}`);
	for (const conflict of report.conflicts) {
		log(
			`  conflict ${conflict.name}  db=${shortHash(conflict.dbHash)} file=${shortHash(conflict.fileHash)}`
		);
	}

	report.unchanged = planUnchanged.map((script) => script.name);
	report.inserts = planInserts.map((script) => script.name);
	report.replaces = planReplaces.map((script) => script.name);

	if (report.conflicts.length > 0) {
		report.ok = false;
		log(
			`aborted: ${report.conflicts.length} conflict(s); re-run with --force to overwrite (no changes written)`
		);
		return report;
	}

	log(
		`summary: ${scripts.length} script(s) - ${planInserts.length} insert, ${planReplaces.length} replace, ${planUnchanged.length} unchanged`
	);
	if (!options.apply) {
		log('dry-run only - re-run with --apply to write.');
		return report;
	}

	let wrote = false;
	for (const script of planInserts) {
		try {
			await options.store.insert(toStoredScript(script));
			wrote = true;
		} catch (error) {
			report.ok = false;
			report.applied = wrote;
			report.errors.push(`insert ${script.name}: ${(error as Error).message}`);
			log(`  error    insert ${script.name}: ${(error as Error).message}`);
			return report;
		}
	}
	for (const script of planReplaces) {
		try {
			await options.store.replace(toStoredScript(script));
			wrote = true;
		} catch (error) {
			report.ok = false;
			report.applied = wrote;
			report.errors.push(`replace ${script.name}: ${(error as Error).message}`);
			log(`  error    replace ${script.name}: ${(error as Error).message}`);
			return report;
		}
	}

	if (planInserts.length + planReplaces.length === 0) {
		log('nothing to write; every script already matches job_scripts');
		return report;
	}

	report.applied = true;
	log(
		`applied: ${planInserts.length} insert, ${planReplaces.length} replace, ${planUnchanged.length} unchanged`
	);
	return report;
}

const USAGE = `usage: lair jobs import-scripts [--dir PATH] [--apply] [--force]

Reads *.ts and .meta/*.json from the filesystem jobs directory (default
$DATA_DIR/jobs) and inserts them into job_scripts by job name. A row with a
different content hash aborts the whole import; --force overwrites it.
Dry-run by default: pass --apply to write.`;

interface ImportArgs {
	dir: string | null;
	apply: boolean;
	force: boolean;
	help: boolean;
}

function parseArgs(argv: string[]): ImportArgs {
	const args: ImportArgs = { dir: null, apply: false, force: false, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--apply') args.apply = true;
		else if (arg === '--force') args.force = true;
		else if (arg === '--help' || arg === '-h') args.help = true;
		else if (arg === '--dir') {
			const value = argv[index + 1];
			if (!value) throw new Error('--dir requires a path');
			args.dir = value;
			index += 1;
		} else if (arg.startsWith('--dir=')) {
			args.dir = arg.slice('--dir='.length);
			if (!args.dir) throw new Error('--dir requires a path');
		} else {
			throw new Error(`unknown argument: ${arg}`);
		}
	}
	return args;
}

async function main(argv: string[]): Promise<void> {
	let args: ImportArgs;
	try {
		args = parseArgs(argv);
	} catch (error) {
		console.error(`jobs import-scripts: ${(error as Error).message}`);
		console.error(USAGE);
		process.exitCode = 2;
		return;
	}
	if (args.help) {
		console.log(USAGE);
		return;
	}
	const dir = args.dir ?? jobsDir(resolveDataDir());
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) {
		console.error('jobs import-scripts: DATABASE_URL is required');
		process.exitCode = 2;
		return;
	}
	const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
	try {
		const report = await runImportScripts({
			dir,
			apply: args.apply,
			force: args.force,
			store: createPostgresScriptStore(sql)
		});
		process.exitCode = report.ok ? 0 : 1;
	} catch (error) {
		console.error(`jobs import-scripts: ${(error as Error).message}`);
		process.exitCode = 1;
	} finally {
		await sql.end({ timeout: 5 });
	}
}

const invokedDirectly =
	process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) await main(process.argv.slice(2));

import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { jobsDir, repoRoot } from './data-dir.ts';
import { createJobScriptsStore } from './job-scripts.ts';
import {
	getScript as getScriptFs,
	listScripts as listScriptsFs,
	removeUserFiles
} from './job-scripts-fs.ts';
import { createBuiltinLoader } from './loader.ts';
import { builtinModuleFile, JOBS } from './registry.ts';
import { createScriptLoader } from './script-loader.ts';
import {
	DEFAULT_USER_JOB_TIMEOUT_MS,
	USER_JOB_DESCRIPTION,
	createJobLoader,
	isCanonicalJobName,
	isNotFoundError,
	resolveJobDefinition,
	userJobFileExists,
	userJobFileName
} from './user-layer.ts';
import type { JobScriptsStore, JobScriptSummary } from './job-scripts.ts';
import type {
	DeleteScriptResult,
	IgnoreUpdateResult,
	RevertScriptResult,
	SaveScriptResult,
	ScriptBundle,
	ScriptInfo,
	ScriptSourceInfo
} from './job-scripts-fs.ts';
import type { JobScriptRow } from './script-loader.ts';
import type { JobDefinition } from './registry.ts';
import type { LoadedJob } from './types.ts';

/**
 * Unified job-script storage facade.
 *
 * Before `job_scripts`, the only script store was `$DATA_DIR/jobs`
 * (`job-scripts-fs.ts`). The database store added `job_scripts`
 * (`job-scripts.ts`). This module is the single seam
 * every entry point reads through — the drain, the dev drain, schedule
 * validation, the admin maintenance routes — so "where does a script come
 * from" is decided in exactly one place instead of per call site.
 *
 * ## Modes (`JOBS_SCRIPTS_SOURCE`)
 *
 * - `auto` (default): a `job_scripts` row wins. With no row the FS user layer
 *   is read and the selection is logged as
 *   `jobs.source=fs reason=fallback name=<job>`; with neither, the shipped
 *   builtin in the registry runs. This is the migration mode.
 * - `db`: user scripts come from `job_scripts` only — a name with no row does
 *   not exist and nothing falls back to `$DATA_DIR/jobs`. Shipped builtins
 *   stay available: they are repository code, never part of the FS store, so
 *   this is also the steady state after the database cutover. A builtin that
 *   was forked on the filesystem but never imported runs its shipped version
 *   here, silently and by design — "DB only" must not quietly read the disk.
 * - `fs`: ignore `job_scripts` completely and read the user layer, i.e. the
 *   legacy behavior. Rollback/drill mode only (the export path), and — see
 *   "writes" — read-only.
 *
 * A value outside the three is a configuration error, not a warning: a typo
 * (`JOBS_SCRIPTS_SOURCE=DB ` is fine, `=dbb` is not) must never silently turn
 * the FS fallback back on.
 *
 * ## Writes
 *
 * Writes always go to `job_scripts`; the filesystem store is read-only for
 * the live surface. `fs` mode therefore refuses every mutation instead of
 * writing a row the read path would ignore: a save that appears to succeed
 * and changes nothing is worse than an explicit refusal. Save answers
 * `{ kind: 'read-only' }`; revert/delete/dismiss answer the closest existing
 * refusal kind so the admin routes keep one result mapping.
 *
 * One migration wrinkle is handled here: in `auto` mode the editor may hold
 * the hash of an FS-backed script (no row yet). The first save then has to
 * create the row, so `baseHash` is verified against the FS file and mapped to
 * "expect no row" (`expectedHash: null`). A mismatch is a real conflict — the
 * stale editor must not overwrite the newer file behind the DB's back.
 *
 * ## Logging
 *
 * Only the fallback is logged, once per name per facade instance (a drain
 * tick is one instance, so a tick emits at most one line per FS-backed
 * script). `JOBS_SCRIPTS_SOURCE_REASON` overrides the reason token; the
 * The drill sets `reason=drill` so a deliberate rollback is not counted as
 * a normal fallback by the fallback gate.
 *
 * ## Injection
 *
 * `db`/`store`, `moduleLoader` and `fs` are injectable. The real defaults are
 * the drizzle-backed store, the materializing loader and the FS layer; tests
 * pass fakes and assert which side was (not) read.
 */

export type JobScriptsSourceMode = 'auto' | 'db' | 'fs';

export const JOBS_SCRIPTS_SOURCE_ENV = 'JOBS_SCRIPTS_SOURCE';
export const JOBS_SCRIPTS_SOURCE_REASON_ENV = 'JOBS_SCRIPTS_SOURCE_REASON';

/** The drizzle handle the repository needs; the web db and the drain client both fit. */
export type JobScriptsDb = Parameters<typeof createJobScriptsStore>[0];

/**
 * The legacy filesystem layer as the facade needs it. Every FS read the
 * facade performs goes through this object, so "db mode never touched the
 * disk" is an observable property, not a claim about imports.
 */
export interface JobScriptsFsSource {
	/** Merged definition (registry metadata + user sidecar/file). */
	resolve(name: string): Promise<JobDefinition | null>;
	/** True when `$DATA_DIR/jobs/<module>.ts` exists. */
	exists(name: string): Promise<boolean>;
	/** sha256 of the user file, or null when it does not exist. */
	readUserHash(name: string): Promise<string | null>;
	/** Admin listing (registry ∪ user files) with fork/update state. */
	list(): Promise<ScriptInfo[]>;
	/** Editor bundle (selected source + shipped builtin source). */
	get(name: string): Promise<ScriptBundle | null>;
	/** Executable module, user file wins over the builtin. */
	load(name: string): Promise<LoadedJob>;
	/** Remove the user file + sidecar after the DB row is gone. */
	remove(name: string): Promise<void>;
}

/** Save outcome: the FS store's shape plus the read-only refusal. */
export type SaveScriptOutcome = SaveScriptResult | { kind: 'read-only'; message: string };

/**
 * The materializing-loader seam. Deliberately narrower than
 * `ScriptJobLoader`: the facade only ever calls `load`, and tests return a
 * bare `LoadedJob` (no materialization directory).
 */
export interface JobScriptModuleLoader {
	load(row: JobScriptRow): Promise<LoadedJob>;
}

export interface JobScriptsSourceOptions {
	/** `$DATA_DIR`; used by the FS layer and as the loader's fallback root. */
	dataDir: string;
	/** Drizzle handle; required unless `store` is injected. */
	db?: JobScriptsDb;
	/** Repository override (tests). */
	store?: JobScriptsStore;
	/** Mode override; defaults to `JOBS_SCRIPTS_SOURCE` (absent = `auto`). */
	mode?: JobScriptsSourceMode | string;
	/** Structured log sink; defaults to `console.log`. */
	log?: (line: string) => void;
	/** Reason token override; defaults to `JOBS_SCRIPTS_SOURCE_REASON`. */
	reason?: string;
	/** DB module loader override (tests). */
	moduleLoader?: JobScriptModuleLoader;
	/** FS read surface override (tests). */
	fs?: JobScriptsFsSource;
}

export interface JobScriptsSource {
	readonly mode: JobScriptsSourceMode;
	/** Merged metadata for a name (DB row > FS user file > shipped builtin). */
	resolve(name: string): Promise<JobDefinition | null>;
	/** Executable module for a name from the selected source. */
	load(name: string): Promise<LoadedJob>;
	/** Admin listing with fork/update state. */
	list(): Promise<ScriptInfo[]>;
	/** Editor bundle for one name; null when the name does not resolve. */
	get(name: string): Promise<ScriptBundle | null>;
	/** Create/update a script. Always `job_scripts`; never the FS store. */
	save(input: {
		name: string;
		code: string;
		/** Hash the editor loaded (`null` = it believes there is no script). */
		baseHash: string | null;
		actorId: string | null;
		reason?: string;
	}): Promise<SaveScriptOutcome>;
	/** Drop a fork's row so the shipped builtin runs again. */
	revertToBuiltin(input: {
		name: string;
		actorId: string | null;
		reason?: string;
	}): Promise<RevertScriptResult>;
	/** Hard-delete a user-only script. */
	delete(input: {
		name: string;
		actorId: string | null;
		reason?: string;
	}): Promise<DeleteScriptResult>;
	/** Suppress the "shipped builtin changed" prompt for the current version. */
	dismissBuiltinUpdate(input: {
		name: string;
		actorId?: string | null;
	}): Promise<IgnoreUpdateResult>;
}

/** Parse `JOBS_SCRIPTS_SOURCE`; an unknown value throws (never a silent default). */
export function parseJobScriptsSourceMode(value: string | null | undefined): JobScriptsSourceMode {
	const raw = (value ?? '').trim().toLowerCase();
	if (raw === '' || raw === 'auto') return 'auto';
	if (raw === 'db' || raw === 'fs') return raw;
	throw new Error(
		`${JOBS_SCRIPTS_SOURCE_ENV} must be "auto", "db" or "fs" (got ${JSON.stringify(value)})`
	);
}

/** Mode for this process/environment. */
export function resolveJobScriptsSourceMode(
	env: NodeJS.ProcessEnv = process.env
): JobScriptsSourceMode {
	return parseJobScriptsSourceMode(env[JOBS_SCRIPTS_SOURCE_ENV]);
}

/** `reason` token: lowercase words, bounded (it lands in a log field). */
const REASON_RE = /^[a-z0-9-]{1,32}$/;

const READ_ONLY_MESSAGE =
	'JOBS_SCRIPTS_SOURCE=fs is read-only: script writes are disabled until the source is set back to auto or db.';

/** Absolute path of a builtin's shipped source (repository code, not the FS store). */
function builtinSourcePath(name: string): string {
	return join(repoRoot, 'src', 'lib', 'server', 'jobs', 'builtin', builtinModuleFile(name));
}

function sha256(bytes: Buffer | string): string {
	return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The shipped builtin's source, or null when the file is missing. Only a
 * genuinely missing file reads as null: a transient IO error must not make
 * the admin surface believe a builtin has no source.
 */
async function builtinSourceInfo(name: string): Promise<ScriptSourceInfo | null> {
	try {
		const path = builtinSourcePath(name);
		const [bytes, stats] = await Promise.all([readFile(path), stat(path)]);
		return {
			code: bytes.toString('utf8'),
			hash: sha256(bytes),
			size: stats.size,
			modifiedAt: stats.mtime.toISOString()
		};
	} catch (error) {
		if (isNotFoundError(error)) return null;
		throw error;
	}
}

type ScriptRowSummary = Pick<
	JobScriptSummary,
	'contentHash' | 'builtinHash' | 'dismissedHashes' | 'timeoutMs'
>;

/**
 * Definition from a DB row: registry metadata when the name is a code
 * constant, the user-job default otherwise. The row's `timeout_ms` overrides
 * either, exactly like a sidecar `timeout_ms` did.
 */
function definitionFor(name: string, row: ScriptRowSummary | null): JobDefinition {
	const registry = Object.hasOwn(JOBS, name) ? JOBS[name] : null;
	if (registry) {
		return row?.timeoutMs == null ? registry : { ...registry, timeoutMs: row.timeoutMs };
	}
	return {
		name,
		description: USER_JOB_DESCRIPTION,
		manual: true,
		scheduleHint: null,
		timeoutMs: row?.timeoutMs ?? DEFAULT_USER_JOB_TIMEOUT_MS
	};
}

/** Admin info for a DB-backed script (`source: 'user'` = an edited/db row). */
function infoFromRow(name: string, row: ScriptRowSummary, builtinHash: string | null): ScriptInfo {
	const hasBuiltin = Object.hasOwn(JOBS, name);
	const registry = hasBuiltin ? JOBS[name] : null;
	const dismissed = builtinHash !== null && row.dismissedHashes.includes(builtinHash);
	return {
		name,
		source: 'user',
		forked: hasBuiltin,
		hasBuiltin,
		description: registry?.description ?? USER_JOB_DESCRIPTION,
		manual: registry?.manual ?? true,
		scheduleHint: registry?.scheduleHint ?? null,
		timeoutMs: row.timeoutMs ?? registry?.timeoutMs ?? DEFAULT_USER_JOB_TIMEOUT_MS,
		sourceHash: row.contentHash,
		builtinHash,
		hasUpdate:
			hasBuiltin &&
			row.builtinHash !== null &&
			builtinHash !== null &&
			row.builtinHash !== builtinHash &&
			!dismissed,
		dismissed
	};
}

/** Admin info for a shipped builtin nobody has forked (DB mode lists these too). */
function infoFromBuiltin(name: string, builtinHash: string): ScriptInfo {
	const registry = JOBS[name];
	return {
		name,
		source: 'builtin',
		forked: false,
		hasBuiltin: true,
		description: registry.description,
		manual: registry.manual,
		scheduleHint: registry.scheduleHint,
		timeoutMs: registry.timeoutMs,
		sourceHash: builtinHash,
		builtinHash,
		hasUpdate: false,
		dismissed: false
	};
}

function sortByName<T extends { name: string }>(rows: T[]): T[] {
	return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Build the facade over one db handle (or an injected store) for one data
 * dir. Cheap and stateless enough to create per request/action; the DB
 * loader memo lives on the instance, so a long-lived caller may keep one.
 */
export function createJobScriptsSource(options: JobScriptsSourceOptions): JobScriptsSource {
	const mode = parseJobScriptsSourceMode(options.mode ?? process.env[JOBS_SCRIPTS_SOURCE_ENV]);
	const dataDir = options.dataDir;
	const log = options.log ?? ((line: string) => console.log(line));
	const reasonOverride = options.reason ?? process.env[JOBS_SCRIPTS_SOURCE_REASON_ENV];
	if (reasonOverride !== undefined && !REASON_RE.test(reasonOverride)) {
		throw new Error(
			`${JOBS_SCRIPTS_SOURCE_REASON_ENV} must match ${REASON_RE.source} (got ${JSON.stringify(reasonOverride)})`
		);
	}
	const store = options.store ?? (options.db ? createJobScriptsStore(options.db) : null);
	if (!store && mode !== 'fs') {
		throw new Error(`${JOBS_SCRIPTS_SOURCE_ENV}=${mode} needs a database handle`);
	}

	let fsSource: JobScriptsFsSource | null = options.fs ?? null;
	let moduleLoader: JobScriptModuleLoader | null = options.moduleLoader ?? null;
	let builtinLoader: ((name: string) => Promise<LoadedJob>) | null = null;
	let summaries: Map<string, JobScriptSummary> | null = null;
	const logged = new Set<string>();

	function logSource(name: string, kind: 'fallback' | 'forced'): void {
		// One line per name per facade: a dev-drain ticks every 3s and a
		// repeated line would bury the first (and only useful) occurrence.
		if (logged.has(name)) return;
		logged.add(name);
		const reason = reasonOverride ?? (kind === 'forced' ? 'forced' : 'fallback');
		log(`jobs.source=fs reason=${reason} name=${name}`);
	}

	/** Lazily built so `db` mode never constructs the FS machinery it must not touch. */
	function fs(): JobScriptsFsSource {
		if (fsSource) return fsSource;
		let loader: ((name: string) => Promise<LoadedJob>) | null = null;
		fsSource = {
			resolve: (name) => resolveJobDefinition(name, dataDir),
			exists: (name) => userJobFileExists(dataDir, name),
			readUserHash: async (name) => {
				try {
					return sha256(await readFile(join(jobsDir(dataDir), userJobFileName(name))));
				} catch (error) {
					if (isNotFoundError(error)) return null;
					throw error;
				}
			},
			list: () => listScriptsFs(dataDir),
			get: (name) => getScriptFs(dataDir, name),
			load: (name) => (loader ??= createJobLoader({ dataDir }))(name),
			remove: (name) => removeUserFiles(dataDir, name)
		};
		return fsSource;
	}

	function modules(): JobScriptModuleLoader {
		moduleLoader ??= createScriptLoader({ dataDir });
		return moduleLoader;
	}

	function builtins(): (name: string) => Promise<LoadedJob> {
		builtinLoader ??= createBuiltinLoader();
		return builtinLoader;
	}

	/**
	 * Row metadata snapshot, one query per facade. `get()` is deliberately
	 * not used here: it selects `code`, which `resolve` never needs, and a
	 * tick resolves every enabled schedule.
	 */
	async function dbSummaries(): Promise<Map<string, JobScriptSummary>> {
		if (!store) return new Map();
		summaries ??= new Map((await store.list()).map((row) => [row.name, row]));
		return summaries;
	}

	function invalidate(): void {
		summaries = null;
	}

	/**
	 * `builtinHash` without re-reading a file the FS listing already hashed:
	 * an FS-derived `ScriptInfo` carries it, so only names the FS listing does
	 * not know about (DB-only rows, `db` mode) hit the shipped file.
	 */
	async function resolveBuiltinHash(
		name: string,
		fsInfo?: ScriptInfo | null
	): Promise<string | null> {
		if (fsInfo) return fsInfo.builtinHash;
		if (!Object.hasOwn(JOBS, name)) return null;
		return (await builtinSourceInfo(name))?.hash ?? null;
	}

	async function infoFor(
		name: string,
		row: JobScriptSummary | null,
		fsInfo: ScriptInfo | null
	): Promise<ScriptInfo | null> {
		if (row) return infoFromRow(name, row, await resolveBuiltinHash(name, fsInfo));
		if (fsInfo) return fsInfo;
		if (!Object.hasOwn(JOBS, name)) return null;
		const builtinHash = await resolveBuiltinHash(name, null);
		return builtinHash === null ? null : infoFromBuiltin(name, builtinHash);
	}

	async function builtinBundle(name: string): Promise<ScriptBundle | null> {
		if (!Object.hasOwn(JOBS, name)) return null;
		const builtin = await builtinSourceInfo(name);
		if (!builtin) return null;
		return { info: infoFromBuiltin(name, builtin.hash), user: null, builtin };
	}

	return {
		mode,

		async resolve(name) {
			if (!isCanonicalJobName(name)) return null;
			if (mode !== 'fs' && store) {
				const row = (await dbSummaries()).get(name);
				if (row) return definitionFor(name, row);
				// Strict mode: a name without a row may still be a shipped
				// builtin (repository code), but never an FS user script.
				if (mode === 'db') return Object.hasOwn(JOBS, name) ? definitionFor(name, null) : null;
			}
			const definition = await fs().resolve(name);
			if (definition && (await fs().exists(name))) {
				logSource(name, mode === 'fs' ? 'forced' : 'fallback');
			}
			return definition;
		},

		async load(name) {
			if (!isCanonicalJobName(name)) {
				throw new Error(
					`job name "${name}" is not canonical (an alias would load another job's script)`
				);
			}
			if (mode !== 'fs' && store) {
				const row = await store.get(name);
				if (row) {
					return modules().load({
						name: row.name,
						code: row.code,
						contentHash: row.contentHash
					});
				}
			}
			if (mode === 'db') {
				if (Object.hasOwn(JOBS, name)) return builtins()(name);
				throw new Error(`job "${name}" has no script row (${JOBS_SCRIPTS_SOURCE_ENV}=db)`);
			}
			if (await fs().exists(name)) logSource(name, mode === 'fs' ? 'forced' : 'fallback');
			return fs().load(name);
		},

		async list() {
			if (mode === 'fs') return fs().list();
			const rows = store ? await store.list() : [];
			if (mode === 'db') {
				// DB rows ∪ shipped builtins; the FS user layer is not read.
				const names = new Set([...Object.keys(JOBS), ...rows.map((row) => row.name)]);
				const byName = new Map(rows.map((row) => [row.name, row]));
				const infos = await Promise.all(
					[...names].map((name) => infoFor(name, byName.get(name) ?? null, null))
				);
				return sortByName(infos.filter((info): info is ScriptInfo => info !== null));
			}
			const fsInfos = await fs().list();
			const fsByName = new Map(fsInfos.map((info) => [info.name, info]));
			const byName = new Map(rows.map((row) => [row.name, row]));
			const names = new Set([...fsByName.keys(), ...byName.keys()]);
			const infos = await Promise.all(
				[...names].map((name) =>
					infoFor(name, byName.get(name) ?? null, fsByName.get(name) ?? null)
				)
			);
			return sortByName(infos.filter((info): info is ScriptInfo => info !== null));
		},

		async get(name) {
			if (mode !== 'fs' && store) {
				const row = await store.get(name);
				if (row) {
					const builtin = Object.hasOwn(JOBS, name) ? await builtinSourceInfo(name) : null;
					return {
						info: infoFromRow(name, row, builtin?.hash ?? null),
						user: {
							code: row.code,
							hash: row.contentHash,
							size: Buffer.byteLength(row.code, 'utf8'),
							modifiedAt: row.updatedAt.toISOString()
						},
						builtin
					};
				}
				if (mode === 'db') return builtinBundle(name);
			}
			const bundle = await fs().get(name);
			if (bundle?.user) logSource(name, mode === 'fs' ? 'forced' : 'fallback');
			return bundle;
		},

		async save(input) {
			if (mode === 'fs') return { kind: 'read-only', message: READ_ONLY_MESSAGE };
			if (!store) throw new Error(`${JOBS_SCRIPTS_SOURCE_ENV}=${mode} needs a database handle`);
			const existing = await store.get(input.name);
			let expectedHash = input.baseHash;
			if (!existing && input.baseHash !== null) {
				// Auto mode may have served this script from the FS layer, so
				// the editor's token is the FS file's hash. Verify it before
				// turning the write into a create: a stale buffer must not
				// overwrite a newer file the DB has never seen.
				const fsHash = mode === 'auto' ? await fs().readUserHash(input.name) : null;
				if (fsHash === null || fsHash !== input.baseHash) {
					return { kind: 'conflict', currentHash: null };
				}
				expectedHash = null;
			}
			const result = await store.save(input.name, input.code, {
				expectedHash,
				actorId: input.actorId,
				...(input.reason === undefined ? {} : { reason: input.reason })
			});
			if (result.kind !== 'saved') return result;
			invalidate();
			return {
				kind: 'saved',
				hash: result.hash,
				created: result.created,
				forked: result.forked
			};
		},

		async revertToBuiltin(input) {
			if (mode === 'fs' || !store) return { kind: 'not-forked' };
			const result = await store.revertToBuiltin(input.name, {
				actorId: input.actorId,
				...(input.reason === undefined ? {} : { reason: input.reason })
			});
			if (result.kind === 'reverted') {
				// The row is gone; an imported/forked file would otherwise win
				// the auto-mode fallback and keep serving the old source.
				if (mode === 'auto') await fs().remove(input.name);
				invalidate();
			}
			return result;
		},

		async delete(input) {
			if (mode === 'fs' || !store) return { kind: 'not-user-job' };
			const result = await store.delete(input.name, {
				actorId: input.actorId,
				...(input.reason === undefined ? {} : { reason: input.reason })
			});
			if (result.kind === 'deleted') {
				// The row is gone; a legacy/imported file would otherwise win
				// the auto-mode fallback and make the deleted job reappear.
				if (mode === 'auto') await fs().remove(input.name);
				invalidate();
			}
			return result;
		},

		async dismissBuiltinUpdate(input) {
			if (mode === 'fs' || !store) return { kind: 'not-forked' };
			if (!Object.hasOwn(JOBS, input.name)) return { kind: 'not-forked' };
			const row = await store.get(input.name);
			if (!row) return { kind: 'not-forked' };
			const builtin = await builtinSourceInfo(input.name);
			if (!builtin) return { kind: 'not-forked' };
			// Nothing to dismiss when the row was forked from the version that
			// still ships (or has no baseline at all).
			if (row.builtinHash === null || row.builtinHash === builtin.hash) {
				return { kind: 'no-update' };
			}
			const result = await store.dismissHash(input.name, builtin.hash, {
				actorId: input.actorId ?? null
			});
			if (result.kind === 'dismissed') {
				invalidate();
				return result;
			}
			// 'not-found' means the row vanished between the read and the
			// write; 'invalid' cannot happen with our own sha256 - both are
			// "no writable fork" from the caller's point of view.
			return { kind: 'not-forked' };
		}
	};
}

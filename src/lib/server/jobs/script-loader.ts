import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveDataDir } from './data-dir.ts';
import { isSafeJobName } from './loader.ts';
import { builtinModuleFile } from './registry.ts';
import {
	JOBS_SDK_PATH,
	SDK_FACADE_PATH,
	jobsPackageJsonContent,
	runtimeContent,
	sdkRuntimeSpecifier
} from './scaffold.ts';
import type { JobRunFn, LoadedJob } from './types.ts';

/**
 * DB-backed job script loader.
 *
 * `job_scripts` stores TypeScript source per job name. Node can only import a
 * file, so a row is materialized into a content-addressed directory:
 *
 *   <root>/<pid>/<sha256(code)>/package.json      - ESM + `#jobs-sdk` map
 *                              /_sdk.d.ts         - facade copied from the repo
 *                              /_sdk.runtime.ts   - re-export of the real SDK
 *                              /<job-name>.ts     - the script itself
 *
 * The pid segment makes every directory private to one process: process
 * startup removes directories left behind by earlier (dead) processes, while
 * a concurrently running drain keeps its own tree. The hash segment makes a
 * materialization immutable and shareable by every name whose code is
 * byte-identical, so a row edit creates a new directory instead of racing a
 * rewrite of the old one.
 *
 * The loader is deliberately DB-free: it takes a structural row
 * (`name`/`code`/`contentHash`), which is exactly what a drizzle
 * `select().from(jobScripts)` row provides. The repository owns querying; this module
 * owns verification, materialization, import and memoization.
 *
 * Integrity: `sha256(code)` must equal `content_hash` before anything is
 * written. A mismatch means the DB row is corrupt (or was tampered with) and
 * aborts the load; the stale/malicious bytes never reach `import()`.
 *
 * Memoization: loaded modules are cached by `(name, hash)` because the module
 * file name derives from the name. The cache is LRU-bounded by count and by
 * source bytes; both ceilings exist because the DB CHECK caps one script
 * (256 KiB) while an embedding caller may lift that. Eviction drops the cache
 * entry but leaves the on-disk directory: Node's module cache would keep the
 * module alive anyway, and deleting a shared hash directory could pull the
 * file from under another name that maps to it.
 */

/** Directory name under `os.tmpdir()` that groups every process tree. */
export const SCRIPT_ROOT_DIR_NAME = 'web-lair-jobs';
/** Default per-process memo ceiling (source bytes, not file-size on disk). */
export const SCRIPT_CACHE_MAX_BYTES = 64 * 1024 * 1024;
/** Default per-process memo ceiling (loaded (name, hash) pairs). */
export const SCRIPT_CACHE_MAX_ENTRIES = 64;

/** Default materialization root: `os.tmpdir()/web-lair-jobs`. */
export function defaultScriptRoot(tempDir: string = tmpdir()): string {
	return join(tempDir, SCRIPT_ROOT_DIR_NAME);
}

/**
 * Fallback root used when the temp directory is not writable:
 * `$DATA_DIR/cache/jobs` - on the persistent volume, so an unwritable `/tmp`
 * degrades to a slower load instead of a failed run.
 */
export function scriptFallbackRoot(dataDir: string): string {
	return join(dataDir, 'cache', 'jobs');
}

/**
 * The row shape this loader needs. Structurally satisfied by the drizzle
 * `job_scripts` select row (`name`, `code`, `contentHash`), so the repository store
 * can pass rows through without an adapter.
 */
export interface JobScriptRow {
	name: string;
	code: string;
	/** Lowercase sha256 hex of `code` (`job_scripts.content_hash`). */
	contentHash: string;
}

/** A verified, materialized and imported script. */
export interface MaterializedJob extends LoadedJob {
	/** Content-addressed directory that holds the module file. */
	directory: string;
	/** Absolute path of the imported module (`<directory>/<name>.ts`). */
	modulePath: string;
}

/** Thrown when the row's `code` and `contentHash` disagree. */
export class JobScriptIntegrityError extends Error {
	readonly job: string;
	readonly expectedHash: string;
	readonly actualHash: string;

	constructor(job: string, expectedHash: string, actualHash: string) {
		super(
			`job script "${job}" failed its integrity check: content_hash ${expectedHash} does not match sha256(code) ${actualHash}`
		);
		this.name = 'JobScriptIntegrityError';
		this.job = job;
		this.expectedHash = expectedHash;
		this.actualHash = actualHash;
	}
}

/** Import seam: production uses the native dynamic import. */
export type ImportModule = (url: string) => Promise<unknown>;

export interface ScriptLoaderOptions {
	/** Primary materialization root; defaults to `os.tmpdir()/web-lair-jobs`. */
	rootDir?: string;
	/**
	 * Fallback root when the primary is not writable. Defaults to
	 * `$DATA_DIR/cache/jobs`; pass `null` to disable the fallback (tests that
	 * want a hard failure) and an absolute path to override it.
	 */
	fallbackRootDir?: string | null;
	/** Data dir used to derive the default fallback root. */
	dataDir?: string;
	/** Memo ceiling in source bytes (default 64 MiB). */
	maxBytes?: number;
	/** Memo ceiling in entries (default 64). */
	maxEntries?: number;
	/** Test/embedding seam; defaults to `import(url)`. */
	importModule?: ImportModule;
	/** Test seam for pid liveness while cleaning stale process dirs. */
	isPidAlive?: (pid: number) => boolean;
	/** Set false to skip the startup stale-pid sweep (default true). */
	cleanupStale?: boolean;
}

export interface ScriptLoaderStats {
	/** Loaded scripts currently memoized. */
	entries: number;
	/** Source bytes currently memoized. */
	bytes: number;
	maxBytes: number;
	maxEntries: number;
	/** Resolved root; null until the first load probes it. */
	root: string | null;
}

export interface ScriptJobLoader {
	/** Verify, materialize and load one row; memoized by `(name, hash)`. */
	load(row: JobScriptRow): Promise<MaterializedJob>;
	/** Resolve/materialize root ahead of the first load (startup cleanup). */
	ready(): Promise<string>;
	/** Drop the in-memory memo (on-disk directories are untouched). */
	clear(): void;
	stats(): ScriptLoaderStats;
}

/** Per-entry memo weight: the DB string's UTF-8 size. */
function sourceBytes(code: string): number {
	return Buffer.byteLength(code, 'utf8');
}

function sha256(text: string): string {
	return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * `job_scripts.content_hash` for a source string. Exported so the save
 * path hashes with exactly the same byte encoding (UTF-8) the loader verifies
 * against; a divergence here would reject every save at load time.
 */
export function jobScriptContentHash(code: string): string {
	return sha256(code);
}

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** ENOENT/ENOTDIR both mean "nothing there"; other failures are real IO. */
function isMissingError(error: unknown): boolean {
	const code = errorCode(error);
	return code === 'ENOENT' || code === 'ENOTDIR';
}

async function isFile(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch (error) {
		if (isMissingError(error)) return false;
		throw error;
	}
}

async function isDirectory(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isDirectory();
	} catch (error) {
		if (isMissingError(error)) return false;
		throw error;
	}
}

/**
 * Signal-0 probe: ESRCH means the pid is gone, EPERM means it exists but is
 * owned by another user (alive for our purposes). Any other error is treated
 * as dead so cleanup can never fail a run.
 */
function processIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return errorCode(error) === 'EPERM';
	}
}

/**
 * Remove `<root>/<pid>` trees whose process is gone. The current pid and
 * non-numeric entries are always preserved. Per-directory failures are logged
 * and skipped: a locked Windows directory from a dead process must not stop
 * the drain from loading new scripts.
 */
export async function cleanupStaleProcessDirs(
	rootDir: string,
	options: { pid?: number; isAlive?: (pid: number) => boolean } = {}
): Promise<string[]> {
	const ownPid = options.pid ?? process.pid;
	const isAlive = options.isAlive ?? processIsAlive;
	let entries;
	try {
		entries = await readdir(rootDir, { withFileTypes: true });
	} catch (error) {
		if (isMissingError(error)) return [];
		throw error;
	}
	const removed: string[] = [];
	await Promise.all(
		entries.map(async (entry) => {
			if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) return;
			const pid = Number(entry.name);
			if (pid === ownPid || isAlive(pid)) return;
			const dir = join(rootDir, entry.name);
			try {
				await rm(dir, { recursive: true, force: true });
				removed.push(entry.name);
			} catch (error) {
				console.warn(`[jobs] could not remove stale script directory ${dir}: ${String(error)}`);
			}
		})
	);
	return removed.sort();
}

/**
 * Create the pid directory and prove it is writable with a short-lived probe
 * file. `mkdir` alone is not enough: an existing read-only mount succeeds at
 * mkdir but every later write fails, which would surface on the first run
 * instead of falling back now.
 */
async function assertWritableRoot(rootDir: string): Promise<string> {
	const pidDir = join(rootDir, String(process.pid));
	await mkdir(pidDir, { recursive: true });
	const probe = join(pidDir, `.write-probe-${randomBytes(6).toString('hex')}`);
	try {
		await writeFile(probe, '', 'utf8');
	} finally {
		await rm(probe, { force: true }).catch(() => {});
	}
	return pidDir;
}

function atomicTmpPath(path: string): string {
	return `${path}.${randomBytes(6).toString('hex')}.tmp`;
}

/**
 * Write one file via tmp+rename. If a concurrent writer (a second loader
 * instance in the same process) won the rename, the existing file wins: both
 * writers derive the bytes from the same content hash.
 */
async function writeFileAtomic(path: string, content: string): Promise<void> {
	const tmp = atomicTmpPath(path);
	try {
		await writeFile(tmp, content, { encoding: 'utf8', flag: 'wx' });
		await rename(tmp, path);
	} catch (error) {
		await rm(tmp, { force: true }).catch(() => {});
		if (await isFile(path)) return;
		throw error;
	}
}

export interface ScaffoldFile {
	name: string;
	content: string;
}

/** Facade source is process-constant; read it once per process. */
let facadeSource: Promise<string> | null = null;
function readFacade(): Promise<string> {
	facadeSource ??= readFile(SDK_FACADE_PATH, 'utf8');
	return facadeSource;
}

/**
 * The three generated files. The runtime re-export specifier is computed
 * against the final directory (not the tmp directory) - both sit at the same
 * depth under the pid root, but anchoring on the destination keeps the
 * relative path obviously correct if the staging layout changes.
 *
 * Exported for the typecheck snapshot (`typecheck.ts`): it needs the exact
 * same layout - package.json import map plus facade - for `#jobs-sdk` to
 * resolve to the facade and nothing else.
 */
export async function jobScriptScaffoldFiles(directory: string): Promise<ScaffoldFile[]> {
	return [
		{ name: 'package.json', content: jobsPackageJsonContent() },
		{ name: '_sdk.d.ts', content: await readFacade() },
		{
			name: '_sdk.runtime.ts',
			content: runtimeContent(sdkRuntimeSpecifier(directory, JOBS_SDK_PATH))
		}
	];
}

async function writeScaffold(dir: string, files: ScaffoldFile[]): Promise<void> {
	await Promise.all(files.map((file) => writeFile(join(dir, file.name), file.content, 'utf8')));
}

/**
 * Repair an existing hash directory before adding another name's module.
 * The directory is normally complete (it was staged and renamed atomically),
 * but a manually pruned scaffold file or a crashed staging attempt must not
 * break the next load.
 */
async function repairScaffold(dir: string, files: ScaffoldFile[]): Promise<void> {
	for (const file of files) {
		const path = join(dir, file.name);
		if (!(await isFile(path))) await writeFileAtomic(path, file.content);
	}
}

/**
 * Ensure `<root>/<pid>/<hash>/<name>.ts` exists and return its paths. A
 * missing directory is staged completely and published with one `rename`;
 * an existing directory only receives this name's module file (different
 * names with identical code share one hash directory).
 */
async function materialize(
	rootDir: string,
	row: JobScriptRow
): Promise<{ directory: string; modulePath: string }> {
	const pidDir = join(rootDir, String(process.pid));
	const directory = join(pidDir, row.contentHash);
	const fileName = builtinModuleFile(row.name);
	const modulePath = join(directory, fileName);
	if (await isFile(modulePath)) return { directory, modulePath };

	const scaffold = await jobScriptScaffoldFiles(directory);
	if (await isDirectory(directory)) {
		await repairScaffold(directory, scaffold);
		await writeFileAtomic(modulePath, row.code);
		return { directory, modulePath };
	}

	const staging = join(pidDir, `.${row.contentHash}.${randomBytes(6).toString('hex')}.tmp`);
	await mkdir(staging, { recursive: true });
	try {
		await writeScaffold(staging, scaffold);
		await writeFile(join(staging, fileName), row.code, 'utf8');
		await rename(staging, directory);
	} catch (error) {
		await rm(staging, { recursive: true, force: true }).catch(() => {});
		// A concurrent load (another name with the same code, or a second
		// loader instance) may have published the directory between our
		// existence check and the rename. Adopt it and add the missing
		// module file; only rethrow when the directory is still absent.
		if (await isDirectory(directory)) {
			await repairScaffold(directory, scaffold);
			await writeFileAtomic(modulePath, row.code);
			return { directory, modulePath };
		}
		throw error;
	}
	return { directory, modulePath };
}

/**
 * Create a loader for DB-backed scripts. The returned function-scoped state
 * (memo, in-flight map, resolved root) is intentionally per-loader rather
 * than module-global: the web process and tests can create independent
 * loaders, and `clear()` cannot disturb another caller's memo.
 */
export function createScriptLoader(options: ScriptLoaderOptions = {}): ScriptJobLoader {
	const maxBytes = options.maxBytes ?? SCRIPT_CACHE_MAX_BYTES;
	const maxEntries = options.maxEntries ?? SCRIPT_CACHE_MAX_ENTRIES;
	if (!Number.isInteger(maxEntries) || maxEntries < 0) {
		throw new Error(`maxEntries must be a non-negative integer, got ${String(maxEntries)}`);
	}
	if (!Number.isFinite(maxBytes) || maxBytes < 0) {
		throw new Error(`maxBytes must be a non-negative number, got ${String(maxBytes)}`);
	}
	const importModule: ImportModule = options.importModule ?? ((url) => import(url));

	interface CacheEntry {
		job: MaterializedJob;
		bytes: number;
	}

	const cache = new Map<string, CacheEntry>();
	const inFlight = new Map<string, Promise<MaterializedJob>>();
	let cachedBytes = 0;
	let resolvedRoot: string | null = null;
	let readyPromise: Promise<string> | null = null;

	function resolveFallbackRoot(): string | null {
		if (options.fallbackRootDir !== undefined) return options.fallbackRootDir;
		return scriptFallbackRoot(options.dataDir ?? resolveDataDir());
	}

	async function selectRoot(): Promise<string> {
		const primary = options.rootDir ?? defaultScriptRoot();
		try {
			await assertWritableRoot(primary);
			return primary;
		} catch (primaryError) {
			const fallback = resolveFallbackRoot();
			if (fallback === null) throw primaryError;
			console.warn(
				`[jobs] script directory ${primary} is not writable (${String(primaryError)}); ` +
					`falling back to ${fallback}`
			);
			await assertWritableRoot(fallback);
			return fallback;
		}
	}

	function ready(): Promise<string> {
		readyPromise ??= (async () => {
			const root = await selectRoot();
			resolvedRoot = root;
			if (options.cleanupStale !== false) {
				try {
					await cleanupStaleProcessDirs(root, {
						pid: process.pid,
						...(options.isPidAlive ? { isAlive: options.isPidAlive } : {})
					});
				} catch (error) {
					// A cleanup failure is environmental, not a reason to fail
					// the run: the current pid directory is already writable.
					console.warn(`[jobs] stale script cleanup failed in ${root}: ${String(error)}`);
				}
			}
			return root;
		})();
		return readyPromise;
	}

	function remember(key: string, job: MaterializedJob, bytes: number): void {
		const prior = cache.get(key);
		if (prior) {
			cache.delete(key);
			cachedBytes -= prior.bytes;
		}
		// A single script bigger than the whole budget is still served, but
		// caching it would evict every useful entry.
		if (maxEntries === 0 || bytes > maxBytes) return;
		cache.set(key, { job, bytes });
		cachedBytes += bytes;
		while (cache.size > maxEntries || cachedBytes > maxBytes) {
			const oldest = cache.keys().next();
			if (oldest.done) break;
			const entry = cache.get(oldest.value);
			cache.delete(oldest.value);
			if (entry) cachedBytes -= entry.bytes;
		}
	}

	async function load(row: JobScriptRow): Promise<MaterializedJob> {
		if (!isSafeJobName(row.name)) {
			throw new Error(`job script name "${row.name}" is not a valid module name`);
		}
		const actualHash = jobScriptContentHash(row.code);
		if (actualHash !== row.contentHash) {
			throw new JobScriptIntegrityError(row.name, row.contentHash, actualHash);
		}

		const key = `${row.name}\u0000${actualHash}`;
		const hit = cache.get(key);
		if (hit) {
			// Map insertion order is the LRU order: re-inserting is the touch.
			cache.delete(key);
			cache.set(key, hit);
			return hit.job;
		}
		const pending = inFlight.get(key);
		if (pending) return pending;

		const task = (async () => {
			const root = await ready();
			const { directory, modulePath } = await materialize(root, row);
			const module = await importModule(pathToFileURL(modulePath).href);
			const run = (module as { default?: { run?: unknown } }).default?.run;
			if (typeof run !== 'function') {
				throw new Error(`job module for "${row.name}" must default-export { run(ctx) }`);
			}
			const job: MaterializedJob = {
				run: run as JobRunFn,
				sourceHash: actualHash,
				directory,
				modulePath
			};
			remember(key, job, sourceBytes(row.code));
			return job;
		})();
		inFlight.set(key, task);
		try {
			return await task;
		} finally {
			inFlight.delete(key);
		}
	}

	return {
		load,
		ready,
		clear() {
			cache.clear();
			cachedBytes = 0;
		},
		stats() {
			return {
				entries: cache.size,
				bytes: cachedBytes,
				maxBytes,
				maxEntries,
				root: resolvedRoot
			};
		}
	};
}

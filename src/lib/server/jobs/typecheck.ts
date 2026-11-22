import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { jobScripts } from '../db/system/job-script.schema.ts';
import { repoRoot, resolveDataDir } from './data-dir.ts';
import { isSafeJobName } from './loader.ts';
import { builtinModuleFile } from './registry.ts';
import { jobsTsconfigContent } from './scaffold.ts';
import {
	defaultScriptRoot,
	jobScriptContentHash,
	jobScriptScaffoldFiles,
	JobScriptIntegrityError,
	scriptFallbackRoot
} from './script-loader.ts';
import type { JobScriptRow } from './script-loader.ts';
import type { JobsQueryable } from './types.ts';

const execFileAsync = promisify(execFile);

/**
 * `jobs.typecheck` service: type-check every DB-backed job script
 * with the repository's own tsc.
 *
 * The source of truth is `job_scripts`, not `$DATA_DIR/jobs`. Each run
 * materializes all current rows into a throwaway snapshot directory:
 *
 *   <root>/typecheck-XXXXXXXX/
 *     package.json      - ESM + `#jobs-sdk` types -> ./_sdk.d.ts
 *     _sdk.d.ts         - facade copied from the repo (the ONLY SDK surface)
 *     _sdk.runtime.ts   - same re-export the loader writes; excluded below
 *     tsconfig.json     - the shared jobs tsconfig
 *     <job-name>.ts     - one file per row
 *
 * Why a snapshot instead of type-checking the live script directories: the
 * loader's content-addressed directories belong to a running process and can
 * be swept or rewritten while tsc reads them. A snapshot is private to this
 * run, so the program tsc sees is exactly the row set that was read.
 *
 * Why errors point at the user scripts: package.json maps `#jobs-sdk` through
 * its `types` condition to the self-contained facade, and tsconfig excludes
 * `_sdk.runtime.ts` (whose re-export would drag the repository dependency
 * graph - and its `$lib` alias errors - into the program). A user script that
 * imports a missing SDK export therefore fails in the USER file, not in SDK
 * sources.
 *
 * The snapshot is deleted in a `finally` block: success, type errors, timeout
 * and runner failure all leave no source copies behind. A cleanup failure is
 * logged, never allowed to mask the diagnostic summary.
 *
 * The save gate deliberately does NOT type-check - this is where types get
 * verified: on demand via the queued job, never on the save path.
 */

export interface TypecheckIssue {
	file: string;
	line: number | null;
	column: number | null;
	message: string;
}

export interface TypecheckSummary {
	ok: boolean;
	fileCount: number;
	errorCount: number;
	/** Bounded diagnostics list for the ledger (tsc stdout is parsed, not logged). */
	issues: TypecheckIssue[];
	timedOut: boolean;
	/** Set when the runner itself failed (snapshot, tsc missing, spawn error). */
	runnerError: string | null;
}

export interface TypecheckOptions {
	/**
	 * Explicit row set (tests, callers that already selected). Takes precedence
	 * over `db`; rows are copied and sorted, never mutated.
	 */
	scripts?: readonly JobScriptRow[];
	/** DB handle used to read `job_scripts` when `scripts` is absent. */
	db?: JobsQueryable;
	/** Directory used for the throwaway snapshot; defaults to the script root. */
	snapshotRoot?: string;
	/** Data dir used to derive the cache fallback root (default `DATA_DIR`). */
	dataDir?: string;
	/** Bound on the reported `issues` list. */
	maxIssues?: number;
	/**
	 * Test/embedding seam: called with the snapshot directory after every
	 * file is written and before tsc starts. Production leaves it unset.
	 */
	onSnapshot?: (directory: string) => void | Promise<void>;
}

const TSC_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 8 * 1024 * 1024;
const DEFAULT_MAX_ISSUES = 50;
/** Snapshot directory prefix under the script root (`typecheck-XXXXXX`). */
const SNAPSHOT_PREFIX = 'typecheck-';
/** A run that ended without its `finally` cannot leave source behind forever. */
const STALE_SNAPSHOT_MS = 60 * 60 * 1000;

/**
 * Remove snapshot directories left by a process that died before its `finally`
 * (SIGKILL, OOM, deploy). A live run's directory is minutes old at most; one
 * hour is deliberately conservative so a concurrent run is never swept.
 */
async function sweepStaleSnapshots(root: string): Promise<void> {
	let entries;
	try {
		entries = await readdir(root, { withFileTypes: true });
	} catch {
		return;
	}
	await Promise.all(
		entries
			.filter((entry) => entry.isDirectory() && entry.name.startsWith(SNAPSHOT_PREFIX))
			.map(async (entry) => {
				const path = join(root, entry.name);
				try {
					const info = await stat(path);
					if (Date.now() - info.mtimeMs > STALE_SNAPSHOT_MS) {
						await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
					}
				} catch {
					// A concurrent run may have removed it; nothing to report.
				}
			})
	);
}

/** Parse `tsc --pretty false` lines: `path(line,col): error TSxxxx: message`. */
export function parseTscDiagnostics(
	output: string,
	maxIssues = DEFAULT_MAX_ISSUES
): TypecheckIssue[] {
	const issues: TypecheckIssue[] = [];
	for (const rawLine of output.split(/\r?\n/)) {
		const match = /^(.+?)\((\d+),(\d+)\): error TS(\d+): (.*)$/.exec(rawLine.trim());
		if (!match) continue;
		issues.push({
			file: match[1],
			line: Number(match[2]),
			column: Number(match[3]),
			message: `TS${match[4]}: ${match[5]}`
		});
		if (issues.length >= maxIssues) break;
	}
	return issues;
}

function emptySummary(fileCount: number): TypecheckSummary {
	return {
		ok: true,
		fileCount,
		errorCount: 0,
		issues: [],
		timedOut: false,
		runnerError: null
	};
}

/**
 * Current rows, deterministic order. The DB has no natural order and tsc's
 * output (first error, "Found N errors") must be stable run to run, so the
 * name sort happens here rather than in SQL - the caller may hand over rows
 * from a transaction or a test fixture.
 */
async function resolveRows(options: TypecheckOptions): Promise<JobScriptRow[]> {
	let rows: readonly JobScriptRow[];
	if (options.scripts) {
		rows = options.scripts;
	} else if (options.db) {
		rows = await options.db
			.select({
				name: jobScripts.name,
				code: jobScripts.code,
				contentHash: jobScripts.contentHash
			})
			.from(jobScripts);
	} else {
		throw new Error(
			'runJobsTypecheck requires script rows: pass { db } to read job_scripts or { scripts } for an explicit set'
		);
	}
	return [...rows].sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Create the snapshot parent and a unique leaf. Each run gets its own
 * `mkdtemp` leaf, so two concurrent typechecks (the web enqueue is not
 * single-flight) can never share a program. The primary root is the same
 * script root the loader uses; an unwritable `/tmp` degrades to
 * `$DATA_DIR/cache/jobs` exactly like the loader instead of failing the run.
 */
async function createSnapshotDirectory(options: TypecheckOptions): Promise<string> {
	const createUnder = async (root: string): Promise<string> => {
		await mkdir(root, { recursive: true });
		await sweepStaleSnapshots(root);
		return mkdtemp(join(root, SNAPSHOT_PREFIX));
	};
	if (options.snapshotRoot) return createUnder(options.snapshotRoot);
	const primary = defaultScriptRoot();
	try {
		return await createUnder(primary);
	} catch (primaryError) {
		const fallback = scriptFallbackRoot(options.dataDir ?? resolveDataDir());
		console.warn(
			`[jobs] typecheck snapshot root ${primary} is not writable (${String(primaryError)}); ` +
				`falling back to ${fallback}`
		);
		return createUnder(fallback);
	}
}

/**
 * Reject rows before any bytes are written. The checks mirror the loader's:
 * a name that cannot be a module file, a hash that disagrees with the code
 * (corrupt row), or two names that map to one module file (the single-file
 * snapshot cannot hold both - the loader could, because its directories are
 * content-addressed, but typechecking would silently drop one).
 */
function validateRows(rows: readonly JobScriptRow[]): string[] {
	const files = new Map<string, string>();
	const result: string[] = [];
	for (const row of rows) {
		if (!isSafeJobName(row.name)) {
			throw new Error(`job script name "${row.name}" is not a valid module name`);
		}
		const actualHash = jobScriptContentHash(row.code);
		if (actualHash !== row.contentHash) {
			throw new JobScriptIntegrityError(row.name, row.contentHash, actualHash);
		}
		const file = builtinModuleFile(row.name);
		const owner = files.get(file);
		if (owner !== undefined) {
			throw new Error(
				`job scripts "${owner}" and "${row.name}" both map to ${file}; the typecheck snapshot needs one file per name`
			);
		}
		files.set(file, row.name);
		result.push(file);
	}
	return result;
}

/** Write the snapshot; on a partial write remove the directory before rethrowing. */
async function writeSnapshot(
	directory: string,
	rows: readonly JobScriptRow[],
	fileNames: readonly string[]
): Promise<void> {
	try {
		const scaffold = await jobScriptScaffoldFiles(directory);
		const files = [
			...scaffold,
			{ name: 'tsconfig.json', content: jobsTsconfigContent() },
			...rows.map((row, index) => ({ name: fileNames[index], content: row.code }))
		];
		await Promise.all(
			files.map((file) => writeFile(join(directory, file.name), file.content, 'utf8'))
		);
	} catch (error) {
		await rm(directory, { recursive: true, force: true }).catch(() => {});
		throw error;
	}
}

/**
 * Remove the snapshot. Best-effort by design: a locked file (Windows AV,
 * a lingering tsc handle) must not replace the real diagnostic result with a
 * cleanup exception. `force` + retries cover the transient cases.
 */
async function removeSnapshot(directory: string): Promise<void> {
	try {
		await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	} catch (error) {
		console.warn(`[jobs] could not remove typecheck snapshot ${directory}: ${String(error)}`);
	}
}

/**
 * Materialize and validate the snapshot. Any failure (bad row, IO, a throwing
 * `onSnapshot`) removes whatever was created before rethrowing, so a caller
 * that maps the error to `runnerError` never leaks a user-source directory.
 */
async function prepareSnapshot(
	rows: readonly JobScriptRow[],
	options: TypecheckOptions
): Promise<string> {
	let directory: string | null = null;
	try {
		const fileNames = validateRows(rows);
		directory = await createSnapshotDirectory(options);
		await writeSnapshot(directory, rows, fileNames);
		await options.onSnapshot?.(directory);
		return directory;
	} catch (error) {
		if (directory !== null) await removeSnapshot(directory);
		throw error;
	}
}

export async function runJobsTypecheck(options: TypecheckOptions = {}): Promise<TypecheckSummary> {
	const rows = await resolveRows(options);
	if (rows.length === 0) return emptySummary(0);

	let directory: string;
	try {
		directory = await prepareSnapshot(rows, options);
	} catch (error) {
		// Snapshot construction is runner infrastructure: report it in the
		// ledger's runnerError channel instead of a bare thrown exception,
		// which would lose the summary the admin renders.
		return {
			...emptySummary(rows.length),
			ok: false,
			runnerError: error instanceof Error ? error.message : String(error)
		};
	}

	const tscPath = join(repoRoot, 'node_modules', 'typescript', 'lib', 'tsc.js');
	let stdout: string;
	let timedOut = false;
	let failed = false;
	let runnerError: string | null = null;
	try {
		const result = await execFileAsync(
			process.execPath,
			[tscPath, '--noEmit', '--pretty', 'false', '-p', join(directory, 'tsconfig.json')],
			{ cwd: directory, timeout: TSC_TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true }
		);
		stdout = result.stdout;
	} catch (error) {
		const candidate = error as {
			stdout?: string;
			killed?: boolean;
			signal?: string | number | null;
			code?: string;
			message?: string;
		};
		stdout = typeof candidate.stdout === 'string' ? candidate.stdout : '';
		if (candidate.killed === true || candidate.signal != null) {
			timedOut = true;
		} else {
			failed = true;
			if (stdout.length === 0) {
				// No diagnostics and a non-timeout non-zero exit: the runner itself
				// failed (tsc missing, spawn refused) - report it as such instead
				// of an empty "failed" that explains nothing.
				runnerError =
					candidate.code === 'ENOENT'
						? 'typescript is not installed in the repository'
						: (candidate.message ?? 'tsc invocation failed');
			}
		}
	} finally {
		// Success, type errors and timeouts all delete the snapshot: the
		// copies contain user source and must not outlive the check.
		await removeSnapshot(directory);
	}

	const issues = parseTscDiagnostics(stdout, options.maxIssues ?? DEFAULT_MAX_ISSUES);
	const errorLine = /Found (\d+) errors?/.exec(stdout);
	const errorCount = errorLine ? Number(errorLine[1]) : issues.length;
	// A non-zero tsc exit whose output carried neither a parseable diagnostic
	// nor a "Found N errors" summary means the runner/config failed (e.g.
	// TS18003: no inputs). Without this the summary would claim a pass on a
	// failed tsc invocation.
	if (failed && errorCount === 0 && issues.length === 0) {
		runnerError ??= 'tsc exited with an error but produced no parseable diagnostics';
	}
	return {
		ok: issues.length === 0 && errorCount === 0 && !timedOut && runnerError === null,
		fileCount: rows.length,
		errorCount,
		issues,
		timedOut,
		runnerError
	};
}

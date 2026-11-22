import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { and, asc, eq } from 'drizzle-orm';
import { jobRuns } from '../db/system/job-run.schema.ts';
import { jobSchedules } from '../db/system/job-schedule.schema.ts';
import { jobScripts } from '../db/system/job-script.schema.ts';
import { recordActivity } from '../audit.ts';
import { repoRoot } from './data-dir.ts';
import { builtinModuleFile, JOBS } from './registry.ts';
import { checkJobName, runSaveGate } from './save-gate.ts';
import { jobScriptContentHash } from './script-loader.ts';
import { isCanonicalJobName } from './user-layer.ts';
import type { GateError } from './save-gate.ts';

/**
 * DB-backed job script repository: the only writer of
 * `job_scripts` in the web process. The table is the source of truth; the
 * loader (`script-loader.ts`) materializes rows, and the import/export CLIs
 * are the migration seam.
 *
 * Storage semantics:
 * - `name` is the identity (no surrogate id), so every mutation is a
 *   name-keyed upsert/delete.
 * - `content_hash` is sha256 of the UTF-8 source via the loader's
 *   `jobScriptContentHash`, the same function the load-time integrity check
 *   uses. Saving with `expectedHash` is an optimistic lock: the WHERE clause
 *   carries the expected hash, so a stale editor gets a conflict instead of
 *   silently overwriting a newer row.
 * - `builtin_hash`/`forked_at` exist only on a row created for a builtin
 *   name: they record the shipped version the fork started from. Later edits
 *   leave them untouched.
 * - There is no `updated_by` and no history table: the `activities` ledger is
 *   the audit truth, and every mutation writes its row in the same
 *   transaction as the business write.
 * - The source is sensitive (a SQL-write -> `import()` chain would be RCE).
 *   This module never logs `code` and never puts it in an activity payload or
 *   an error message; only names, hashes and byte counts leave this layer.
 *
 * The legacy filesystem store now lives in `job-scripts-fs.ts`; it is
 * re-exported below only for the legacy `scripts/verify-jobs-drain.ts`
 * harness (it drives the FS delete path directly). The live surface does
 * not import it any more: every entry point reads and writes through
 * `script-source.ts`, and the FS layer is a read-only fallback there. Drop
 * this re-export together with that harness fixture.
 */

export * from './job-scripts-fs.ts';

/**
 * The drizzle surface the repository needs. Hand-written instead of
 * `Pick<typeof db, …>`: `transaction` carries the schema generic, and the
 * drain builds its own schema-less client (`PostgresJsDatabase<Record<string,
 * never>>`) whose signature is invariant against the app's full-schema one.
 * Every query below names its table explicitly, so neither handle's schema
 * matters - the same seam `audit.ts` uses. Method syntax keeps the callback
 * parameter bivariant, and the recursive `transaction` mirrors a transaction
 * handle (which can nest) so `recordActivity` accepts either.
 */
export interface JobScriptDb extends Pick<
	typeof import('$lib/server/db').db,
	'select' | 'insert' | 'update' | 'delete' | 'execute'
> {
	transaction<T>(callback: (tx: JobScriptDb) => Promise<T>): Promise<T>;
}

/** Mirrors `job_scripts_code_size_check` (256 KiB of UTF-8 source). */
const MAX_SCRIPT_BYTES = 262_144;
/** Mirrors `job_scripts_timeout_check`. */
const MIN_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 3_600_000;
/** `job_scripts_content_hash_check` / `job_scripts_builtin_hash_check`. */
const HASH_RE = /^[0-9a-f]{64}$/;
/**
 * Audit-only event for a dismissed upstream hash. It is deliberately NOT in
 * the webhook roster (that file is frozen), and the activity is
 * written with `deliver: false`; a named constant keeps the producer source
 * scan from misreading it as an unrostered webhook event.
 */
const JOB_DISMISS_EVENT = 'job.dismiss';

/** Metadata row (no source); safe to list for every script. */
export interface JobScriptSummary {
	name: string;
	contentHash: string;
	builtinHash: string | null;
	forkedAt: Date | null;
	dismissedHashes: string[];
	timeoutMs: number | null;
	createdAt: Date;
	updatedAt: Date;
}

/** Full row, including the source that actually runs. */
export interface JobScriptRecord extends JobScriptSummary {
	code: string;
}

export interface JobScriptActorOptions {
	/** `activities.actor_id`; null for system-initiated writes. */
	actorId?: string | null;
	/** Free-form audit note; never pass source or secrets. */
	reason?: string;
}

export interface SaveJobScriptOptions extends JobScriptActorOptions {
	/**
	 * Optimistic-lock token: the `contentHash` the editor loaded. Omitted or
	 * null means "expect no row" (create); an existing row then conflicts.
	 * There is deliberately no unconditional-overwrite mode.
	 */
	expectedHash?: string | null;
	/** Per-script timeout override; undefined keeps the current value. */
	timeoutMs?: number | null;
}

export type SaveJobScriptResult =
	| { kind: 'saved'; name: string; hash: string; created: boolean; forked: boolean }
	| { kind: 'conflict'; currentHash: string | null }
	| { kind: 'invalid'; errors: GateError[] };

export type RevertJobScriptResult = { kind: 'reverted' } | { kind: 'not-forked' };

export type DeleteJobScriptResult =
	| { kind: 'deleted'; schedulesRemoved: number; queuedRemoved: number; runningFinalized: number }
	| { kind: 'not-user-job' };

export type DismissJobScriptHashResult =
	| { kind: 'dismissed'; dismissed: string[] }
	| { kind: 'not-found' }
	| { kind: 'invalid'; message: string };

/**
 * The repository surface. A store is stateless: it closes over the injected
 * db handle, so one instance may be reused for a request or a whole process.
 */
export interface JobScriptsStore {
	list(): Promise<JobScriptSummary[]>;
	get(name: string): Promise<JobScriptRecord | null>;
	save(name: string, code: string, options?: SaveJobScriptOptions): Promise<SaveJobScriptResult>;
	/** Drop a builtin fork's row so the shipped source runs again. */
	revertToBuiltin(name: string, options?: JobScriptActorOptions): Promise<RevertJobScriptResult>;
	/** Hard-delete a user-only script; forked builtins use `revertToBuiltin`. */
	delete(name: string, options?: JobScriptActorOptions): Promise<DeleteJobScriptResult>;
	/** Suppress the "upstream builtin changed" prompt for one shipped hash. */
	dismissHash(
		name: string,
		hash: string,
		options?: JobScriptActorOptions
	): Promise<DismissJobScriptHashResult>;
}

/** Absolute path of a builtin's source, anchored to the repository root. */
function builtinSourcePath(name: string): string {
	return join(repoRoot, 'src', 'lib', 'server', 'jobs', 'builtin', builtinModuleFile(name));
}

/**
 * Hash of the shipped source a fork starts from. A missing file yields null
 * rather than failing the save: the row keeps working, and the update prompt
 * simply has no baseline to compare against. Real IO errors propagate.
 */
async function builtinContentHash(name: string): Promise<string | null> {
	try {
		return jobScriptContentHash(await readFile(builtinSourcePath(name), 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}

function invalid(source: GateError['source'], message: string): SaveJobScriptResult {
	return { kind: 'invalid', errors: [{ source, line: null, column: null, message }] };
}

/** `undefined` and `null` both read as "no row yet"; see `expectedHash`. */
function normalizeExpectedHash(value: string | null | undefined): string | null {
	return value ?? null;
}

/**
 * Build a store over `db`. Every mutation runs in one transaction with its
 * `activities` row; reads are plain selects.
 */
export function createJobScriptsStore(db: JobScriptDb): JobScriptsStore {
	async function currentHash(
		tx: Pick<JobScriptDb, 'select'>,
		name: string
	): Promise<string | null> {
		const [row] = await tx
			.select({ contentHash: jobScripts.contentHash })
			.from(jobScripts)
			.where(eq(jobScripts.name, name));
		return row?.contentHash ?? null;
	}

	return {
		async list() {
			return db
				.select({
					name: jobScripts.name,
					contentHash: jobScripts.contentHash,
					builtinHash: jobScripts.builtinHash,
					forkedAt: jobScripts.forkedAt,
					dismissedHashes: jobScripts.dismissedHashes,
					timeoutMs: jobScripts.timeoutMs,
					createdAt: jobScripts.createdAt,
					updatedAt: jobScripts.updatedAt
				})
				.from(jobScripts)
				.orderBy(asc(jobScripts.name));
		},

		async get(name) {
			const [row] = await db.select().from(jobScripts).where(eq(jobScripts.name, name)).limit(1);
			return row ?? null;
		},

		async save(name, code, options = {}) {
			// Same gate the filesystem save used: name safety, TS/strip/runtime
			// residue, and the import allowlist. It never executes user code.
			const nameErrors = checkJobName(name);
			if (nameErrors.length > 0) return { kind: 'invalid', errors: nameErrors };

			const bytes = Buffer.byteLength(code, 'utf8');
			if (bytes > MAX_SCRIPT_BYTES) {
				return invalid(
					'size',
					`job script is ${bytes} bytes; the limit is ${MAX_SCRIPT_BYTES} bytes (256 KiB)`
				);
			}

			const timeout = options.timeoutMs;
			if (
				timeout !== undefined &&
				timeout !== null &&
				(!Number.isInteger(timeout) || timeout < MIN_TIMEOUT_MS || timeout > MAX_TIMEOUT_MS)
			) {
				return invalid(
					'timeout',
					`timeout_ms must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}`
				);
			}

			const gate = await runSaveGate({ name, code });
			if (!gate.ok) return { kind: 'invalid', errors: gate.errors };

			const hash = jobScriptContentHash(code);
			const expected = normalizeExpectedHash(options.expectedHash);
			const hasBuiltin = Object.hasOwn(JOBS, name);
			const actorId = options.actorId ?? null;
			const reason = options.reason;
			// Read the fork baseline before opening the transaction: file IO has
			// no business inside a row lock. Only a create can set it.
			const builtinHash = expected === null && hasBuiltin ? await builtinContentHash(name) : null;
			const now = new Date();

			return db.transaction(async (tx) => {
				if (expected === null) {
					// `expectedHash` absent means "create". DO NOTHING (not an
					// upsert) keeps a concurrent creator's row intact and turns
					// the loser into a conflict below.
					const [inserted] = await tx
						.insert(jobScripts)
						.values({
							name,
							code,
							contentHash: hash,
							builtinHash,
							forkedAt: hasBuiltin ? now : null,
							timeoutMs: options.timeoutMs ?? null
						})
						.onConflictDoNothing({ target: jobScripts.name })
						.returning({ name: jobScripts.name });
					if (!inserted) {
						return { kind: 'conflict' as const, currentHash: await currentHash(tx, name) };
					}
					await recordActivity(tx, {
						event: hasBuiltin ? 'job.fork' : 'job.save',
						actorId,
						payload: {
							name,
							created: true,
							forked: hasBuiltin,
							hash,
							size: bytes,
							...(builtinHash === null ? {} : { builtin_hash: builtinHash }),
							...(reason === undefined ? {} : { reason })
						}
					});
					return { kind: 'saved' as const, name, hash, created: true, forked: hasBuiltin };
				}

				// Update path: the expected hash is part of the WHERE clause, so
				// PostgreSQL decides the race atomically. A second writer blocks
				// on the row lock, re-evaluates after the winner commits, matches
				// zero rows and returns a conflict.
				const patch: {
					code: string;
					contentHash: string;
					updatedAt: Date;
					timeoutMs?: number | null;
				} = { code, contentHash: hash, updatedAt: now };
				if (options.timeoutMs !== undefined) patch.timeoutMs = options.timeoutMs;
				const [updated] = await tx
					.update(jobScripts)
					.set(patch)
					.where(and(eq(jobScripts.name, name), eq(jobScripts.contentHash, expected)))
					.returning({ name: jobScripts.name });
				if (!updated) {
					return { kind: 'conflict' as const, currentHash: await currentHash(tx, name) };
				}
				await recordActivity(tx, {
					event: 'job.save',
					actorId,
					payload: {
						name,
						created: false,
						forked: hasBuiltin,
						old_hash: expected,
						new_hash: hash,
						size: bytes,
						...(reason === undefined ? {} : { reason })
					}
				});
				return { kind: 'saved' as const, name, hash, created: false, forked: hasBuiltin };
			});
		},

		async revertToBuiltin(name, options = {}) {
			// Only a registry name can be a fork. `isCanonicalJobName` would also
			// accept user-only names; those are deletes, not reverts.
			if (!Object.hasOwn(JOBS, name)) return { kind: 'not-forked' };
			const actorId = options.actorId ?? null;
			const reason = options.reason;

			return db.transaction(async (tx) => {
				// FOR UPDATE serializes revert against a concurrent save/delete
				// of the same row, so the audit payload describes exactly the
				// row this transaction removed.
				const [row] = await tx
					.select({
						contentHash: jobScripts.contentHash,
						builtinHash: jobScripts.builtinHash
					})
					.from(jobScripts)
					.where(eq(jobScripts.name, name))
					.for('update');
				if (!row) return { kind: 'not-forked' as const };
				await tx.delete(jobScripts).where(eq(jobScripts.name, name));
				await recordActivity(tx, {
					event: 'job.revert',
					actorId,
					payload: {
						name,
						old_hash: row.contentHash,
						...(row.builtinHash === null ? {} : { builtin_hash: row.builtinHash }),
						...(reason === undefined ? {} : { reason })
					}
				});
				return { kind: 'reverted' as const };
			});
		},

		async delete(name, options = {}) {
			// A registry name is a fork (`revertToBuiltin` owns it); a
			// non-canonical alias such as `my.job` is never a separate row.
			if (Object.hasOwn(JOBS, name) || !isCanonicalJobName(name)) {
				return { kind: 'not-user-job' as const };
			}
			const actorId = options.actorId ?? null;
			const reason = options.reason;

			return db.transaction(async (tx) => {
				const [row] = await tx
					.select({ contentHash: jobScripts.contentHash })
					.from(jobScripts)
					.where(eq(jobScripts.name, name))
					.for('update');
				if (!row) return { kind: 'not-user-job' as const };

				// Same lifecycle cleanup as the filesystem delete: schedules and a
				// queued run become unreachable once the name stops resolving,
				// and an unfinished run can never reclaim its lock, so it is
				// finalized here (a live run overwrites the marker by id later).
				const schedules = await tx
					.delete(jobSchedules)
					.where(eq(jobSchedules.job, name))
					.returning({ id: jobSchedules.id });
				const queued = await tx
					.delete(jobRuns)
					.where(and(eq(jobRuns.job, name), eq(jobRuns.status, 'queued')))
					.returning({ id: jobRuns.id });
				const running = await tx
					.update(jobRuns)
					.set({ status: 'failed', error: 'unknown job (job deleted)' })
					.where(and(eq(jobRuns.job, name), eq(jobRuns.status, 'running')))
					.returning({ id: jobRuns.id });
				await tx.delete(jobScripts).where(eq(jobScripts.name, name));
				await recordActivity(tx, {
					event: 'job.delete',
					actorId,
					payload: {
						name,
						old_hash: row.contentHash,
						schedules: schedules.length,
						queued: queued.length,
						running: running.length,
						...(reason === undefined ? {} : { reason })
					}
				});
				return {
					kind: 'deleted' as const,
					schedulesRemoved: schedules.length,
					queuedRemoved: queued.length,
					runningFinalized: running.length
				};
			});
		},

		async dismissHash(name, hash, options = {}) {
			if (!HASH_RE.test(hash)) {
				return {
					kind: 'invalid' as const,
					message: 'dismissed hash must be 64 lowercase hex characters'
				};
			}
			const actorId = options.actorId ?? null;
			const reason = options.reason;

			return db.transaction(async (tx) => {
				// FOR UPDATE makes the read-modify-write on the JSONB array safe
				// against a concurrent dismissal of the same script.
				const [row] = await tx
					.select({ dismissedHashes: jobScripts.dismissedHashes })
					.from(jobScripts)
					.where(eq(jobScripts.name, name))
					.for('update');
				if (!row) return { kind: 'not-found' as const };
				const previous = row.dismissedHashes ?? [];
				if (previous.includes(hash)) {
					// Idempotent: already reviewed, no write and no duplicate
					// audit row.
					return { kind: 'dismissed' as const, dismissed: previous };
				}
				const dismissed = [...previous, hash];
				await tx
					.update(jobScripts)
					.set({ dismissedHashes: dismissed, updatedAt: new Date() })
					.where(eq(jobScripts.name, name));
				await recordActivity(tx, {
					event: JOB_DISMISS_EVENT,
					actorId,
					// Not a webhook event (the roster is frozen), so the audit row
					// stays local instead of fanning out an unknown type.
					deliver: false,
					payload: {
						name,
						hash,
						previous,
						dismissed,
						...(reason === undefined ? {} : { reason })
					}
				});
				return { kind: 'dismissed' as const, dismissed };
			});
		}
	};
}

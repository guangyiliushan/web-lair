import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { repoRoot } from '../data-dir';
import { createJobScriptsStore } from '../job-scripts';
import { connectJ10, copyDatabaseUrl, createJ10Db, startNode, waitFor } from './helpers';
import type { JobScriptsStore } from '../job-scripts';
import type { Sql } from './helpers';

/**
 * Timeout end-to-end, including the lock hand-back.
 *
 * A real `node jobs/drain.ts` runs a script whose `timeout_ms` is 5 s but
 * whose body sleeps 60 s. The entry is required to:
 *   1. finalize the ledger row as `failed` with the timeout message,
 *   2. abort the tick and exit 3 (the hard exit is the only way to kill the
 *      still-running promise),
 *   3. release the per-job advisory lock as the process dies, and
 *   4. let the NEXT tick take that lock and run a different job, instead of
 *      waiting on a dead holder.
 *
 * The SIGKILL drill proves the lock is released; this is the timeout variant and
 * asserts the user-observable state (ledger + a working next tick), not just
 * `pg_locks`.
 *
 * Copy database: `m7_j10_timeout`. Skipped without J10_TIMEOUT_DATABASE_URL.
 */
const url = process.env.J10_TIMEOUT_DATABASE_URL;
const SLOW = 'j10-slow';
const FAST = 'j10-fast';
const PREFIX = 'j10-';
const TIMEOUT_MS = 5_000;
const DRAIN = join(repoRoot, 'jobs', 'drain.ts');

const SLOW_CODE = `// ${SLOW}: sleeps far past its 5s timeout
export default {
\tasync run(ctx: { logger: { info(message: string): void } }) {
\t\tctx.logger.info('j10-slow: sleeping 60s');
\t\tawait new Promise((resolve) => setTimeout(resolve, 60_000));
\t}
};
`;

const FAST_CODE = `// ${FAST}: finishes immediately
export default {
\tasync run(ctx: { summary(data: Record<string, unknown>): void }) {
\t\tctx.summary({ marker: 'fast-done' });
\t}
};
`;

describe.skipIf(!url)('timeout finalizes the run and releases the lock', () => {
	let sql: Sql;
	let store: JobScriptsStore;
	let workDir: string;

	async function cleanup(): Promise<void> {
		await sql`delete from webhook_deliveries where payload->'data'->>'name' like ${`${PREFIX}%`}`;
		await sql`delete from activities where payload->>'name' like ${`${PREFIX}%`}`;
		await sql`delete from job_runs where job like ${`${PREFIX}%`}`;
		await sql`delete from job_schedules where job like ${`${PREFIX}%`}`;
		await sql`delete from job_scripts where name like ${`${PREFIX}%`}`;
	}

	function advisoryLocks(): Promise<number> {
		return sql<{ n: number }[]>`
			select count(*)::int as n from pg_locks
			where locktype = 'advisory'
				and database = (select oid from pg_database where datname = current_database())
		`.then((rows) => rows[0].n);
	}

	function drainEnv(): NodeJS.ProcessEnv {
		return {
			DATABASE_URL: url as string,
			DATA_DIR: workDir,
			JOBS_SCRIPTS_SOURCE: 'db',
			JOBS_HEARTBEAT_URL: ''
		};
	}

	beforeAll(async () => {
		sql = connectJ10(
			copyDatabaseUrl('J10_TIMEOUT_DATABASE_URL', 'm7_j10_timeout'),
			'j10-timeout-test'
		);
		store = createJobScriptsStore(createJ10Db(sql));
		workDir = await mkdtemp(join(tmpdir(), 'j10-timeout-'));
		await cleanup();
		expect(await advisoryLocks()).toBe(0);

		const slow = await store.save(SLOW, SLOW_CODE, { expectedHash: null, timeoutMs: TIMEOUT_MS });
		expect(slow.kind).toBe('saved');
		const fast = await store.save(FAST, FAST_CODE, { expectedHash: null });
		expect(fast.kind).toBe('saved');
	}, 120_000);

	afterAll(async () => {
		// Both ledger rows stay in the copy: `failed | timed out` and the
		// successful next tick are the review artifact.
		if (workDir) await rm(workDir, { recursive: true, force: true });
		await sql.end({ timeout: 5 });
	}, 60_000);

	it('exits 3, records the timeout, and frees the lock for the next tick', async () => {
		await sql`insert into job_runs (job, trigger, status) values (${SLOW}, 'cli', 'queued')`;

		const startedAt = Date.now();
		const first = startNode(DRAIN, drainEnv());
		try {
			// The run really started and the drain holds the job's session lock
			// while it waits - the state a user sees on the ledger page.
			const running = await waitFor(
				async () =>
					sql<{ status: string; locks: number }[]>`
						select
							coalesce((select status from job_runs where job = ${SLOW} order by created_at desc limit 1), 'none') as status,
							(select count(*)::int from pg_locks where locktype = 'advisory'
								and database = (select oid from pg_database where datname = current_database())) as locks
					`,
				(row) => row[0].status === 'running' && row[0].locks >= 1,
				30_000,
				'the slow run to be claimed under an advisory lock'
			);
			expect(running[0].status).toBe('running');
			expect(running[0].locks).toBeGreaterThanOrEqual(1);

			const run = await first.waitExit();
			const stdout = first.stdout();
			const stderr = first.stderr();
			expect(run.code, stdout + stderr).toBe(3);
			expect(stdout).toContain(`failed - job "${SLOW}" timed out after ${TIMEOUT_MS}ms`);
			expect(stderr).toContain('tick aborted by a job timeout');
			expect(Date.now() - startedAt).toBeLessThan(30_000);

			const ledger = await sql<
				{ status: string; error: string | null; finished_at: Date | null }[]
			>`
				select status, error, finished_at from job_runs
				where job = ${SLOW} order by created_at desc limit 1
			`;
			expect(ledger[0].status).toBe('failed');
			expect(ledger[0].error).toContain(`timed out after ${TIMEOUT_MS}ms`);
			expect(ledger[0].finished_at).not.toBeNull();

			// The hard exit dropped the session, so the lock is gone.
			await waitFor(
				() => advisoryLocks(),
				(count) => count === 0,
				10_000,
				'the advisory lock to be released'
			);
			expect(await advisoryLocks()).toBe(0);

			console.log(
				`[j10] while running: ledger=running advisory_locks=${running[0].locks}; ` +
					`exit=${run.code}; ledger=${ledger[0].status}|${ledger[0].error}`
			);
		} finally {
			if (!first.exited) first.child.kill('SIGKILL');
		}

		// A fresh tick takes the same lock and finishes a different job: this
		// is the operator-visible proof that no dead holder remains.
		await sql`insert into job_runs (job, trigger, status) values (${FAST}, 'cli', 'queued')`;
		const secondStartedAt = Date.now();
		const second = await startNode(DRAIN, drainEnv()).waitExit();
		const secondElapsed = Date.now() - secondStartedAt;
		expect(second.code, second.stdout + second.stderr).toBe(0);
		expect(secondElapsed).toBeLessThan(20_000);

		const fastRun = await sql<{ status: string; result: Record<string, unknown> | null }[]>`
			select status, result from job_runs where job = ${FAST} order by created_at desc limit 1
		`;
		expect(fastRun[0].status).toBe('succeeded');
		expect(fastRun[0].result?.marker).toBe('fast-done');
		expect(await advisoryLocks()).toBe(0);

		console.log(
			`[j10] locks after exit=0; next tick exit=${second.code} in ${secondElapsed}ms ` +
				`fast=${fastRun[0].status}/${String(fastRun[0].result?.marker)}`
		);
	}, 180_000);
});

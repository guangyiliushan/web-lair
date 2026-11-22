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
 * SIGKILL inside a write transaction.
 *
 * `delete()` is the repository's widest transaction: it removes the schedule,
 * the queued run, finalizes a running run, deletes the script row and writes
 * the audit row. A BEFORE DELETE trigger on `job_scripts` calls `pg_sleep`, so
 * the process can be killed after those first three writes have executed but
 * before the transaction commits. PostgreSQL must roll all of them back: the
 * script row, the schedule and both run rows survive untouched and no
 * `job.delete` activity exists.
 *
 * This is the transactional-atomicity tooth the SIGKILL/lock-recovery drill
 * The SIGKILL drill does not cover: that one proves the lock dies with the session,
 * this one proves a half-written transaction never becomes visible.
 *
 * Copy database: `m7_j10_crash`. Skipped without J10_CRASH_DATABASE_URL.
 */
const url = process.env.J10_CRASH_DATABASE_URL;
const NAME = 'j10-crash';
const PREFIX = 'j10-';
const WORKER = join(repoRoot, 'src', 'lib', 'server', 'jobs', 'j10', 'workers', 'delete-worker.ts');
const CODE = `// ${NAME}\nexport default async function run() {\n\treturn { label: 'crash' };\n}\n`;

describe.skipIf(!url)('SIGKILL mid-transaction leaves no partial rows', () => {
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

	beforeAll(async () => {
		sql = connectJ10(copyDatabaseUrl('J10_CRASH_DATABASE_URL', 'm7_j10_crash'), 'j10-crash-test');
		store = createJobScriptsStore(createJ10Db(sql));
		workDir = await mkdtemp(join(tmpdir(), 'j10-crash-'));
		await cleanup();
		await sql.unsafe(`
			create or replace function j10_pause_job_script_delete() returns trigger language plpgsql as $fn$
			begin
				perform pg_sleep(10);
				return old;
			end
			$fn$
		`);
		await sql.unsafe('drop trigger if exists j10_pause_job_script_delete on job_scripts');
		await sql.unsafe(`
			create trigger j10_pause_job_script_delete
			before delete on job_scripts
			for each row when (old.name = '${NAME}')
			execute function j10_pause_job_script_delete()
		`);
	}, 60_000);

	afterAll(async () => {
		if (sql) {
			await sql.unsafe('drop trigger if exists j10_pause_job_script_delete on job_scripts');
			await sql.unsafe('drop function if exists j10_pause_job_script_delete()');
			// The seeded script/schedule/run rows stay: they are the proof
			// that the killed transaction rolled back completely.
		}
		if (workDir) await rm(workDir, { recursive: true, force: true });
		if (sql) await sql.end({ timeout: 5 });
	}, 60_000);

	it('rolls back the schedule/run/script writes when the process dies inside the transaction', async () => {
		const seeded = await store.save(NAME, CODE, { expectedHash: null });
		expect(seeded.kind).toBe('saved');
		if (seeded.kind !== 'saved') return;

		await sql`insert into job_schedules (job, cron_expr, tz) values (${NAME}, '0 4 * * *', 'UTC')`;
		await sql`insert into job_runs (job, trigger, status) values (${NAME}, 'cli', 'queued')`;
		await sql`insert into job_runs (job, trigger, status) values (${NAME}, 'cli', 'running')`;

		const worker = startNode(WORKER, { DATABASE_URL: url as string, J10_NAME: NAME });
		try {
			await worker.waitForLine('J10_DELETE_STARTED', 30_000);

			// The backend is parked inside the BEFORE DELETE trigger: the
			// schedule delete and both run writes have executed in the open
			// transaction, nothing has committed.
			const sleeping = await waitFor(
				async () =>
					(
						await sql<{ n: number }[]>`
							select count(*)::int as n from pg_stat_activity
							where application_name = 'j10-crash-worker'
								and wait_event = 'PgSleep' and state = 'active'
						`
					)[0].n,
				(count) => count === 1,
				20_000,
				'the delete-worker to block inside the trigger'
			);
			expect(sleeping).toBe(1);

			worker.child.kill('SIGKILL');
			const run = await worker.waitExit();
			expect(run.signal === 'SIGKILL' || run.code !== 0).toBe(true);
			expect(run.stdout).not.toContain('J10_RESULT');

			// Wait for the server to notice the dead client and abort the
			// transaction, then assert every write is gone. The trigger holds
			// the backend for up to pg_sleep(10); the server only reaps the
			// connection after the statement returns, so this window must be
			// comfortably longer than the sleep.
			await waitFor(
				async () =>
					(
						await sql<{ n: number }[]>`
							select count(*)::int as n from pg_stat_activity
							where application_name = 'j10-crash-worker'
						`
					)[0].n,
				(count) => count === 0,
				30_000,
				'the killed backend to disappear'
			);

			const scripts = await sql<{ code: string; content_hash: string }[]>`
				select code, content_hash from job_scripts where name = ${NAME}
			`;
			expect(scripts).toHaveLength(1);
			expect(scripts[0].code).toBe(CODE);
			expect(scripts[0].content_hash).toBe(seeded.hash);

			const schedules = await sql<{ n: number }[]>`
				select count(*)::int as n from job_schedules where job = ${NAME}
			`;
			expect(schedules[0].n).toBe(1);

			const runs = await sql<{ status: string }[]>`
				select status from job_runs where job = ${NAME} order by status
			`;
			expect(runs.map((row) => row.status)).toEqual(['queued', 'running']);

			const deletes = await sql<{ n: number }[]>`
				select count(*)::int as n from activities
				where event = 'job.delete' and payload->>'name' = ${NAME}
			`;
			expect(deletes[0].n).toBe(0);
			const activities = await sql<{ n: number }[]>`
				select count(*)::int as n from activities where payload->>'name' = ${NAME}
			`;
			// Exactly the seed's `job.save`; the aborted delete added nothing.
			expect(activities[0].n).toBe(1);

			console.log(
				`[j10] killed pid=${worker.pid} while pg_sleep held the delete open; ` +
					`script restored hash=${scripts[0].content_hash.slice(0, 12)} schedules=1 ` +
					`runs=${runs.map((row) => row.status).join(',')} activities(job.delete)=0`
			);
		} finally {
			if (!worker.exited) worker.child.kill('SIGKILL');
		}
	}, 120_000);
});

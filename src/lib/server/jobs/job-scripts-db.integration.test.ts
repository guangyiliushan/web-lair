import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from '$lib/server/db/schema';
import { repoRoot } from './data-dir';
import { createJobScriptsStore } from './job-scripts';
import { jobScriptContentHash } from './script-loader';
import type { JobScriptsStore, SaveJobScriptResult } from './job-scripts';

/**
 * `job_scripts` repository against a REAL database. The dev `local`
 * database has the single baseline applied and starts with an empty table; the suite skips
 * unless its URL is provided explicitly:
 *
 *   JOB_SCRIPTS_TEST_DATABASE_URL=... pnpm exec vitest run --project server \
 *     src/lib/server/jobs/job-scripts-db.integration.test.ts
 *
 * Every test writes only `j03-*` rows (plus one fork of `system.resources`)
 * and removes what it inserted in `afterEach`; a pre-existing fork row is
 * saved and restored by `beforeAll`/`afterAll`. The tests double as the
 * concurrency teeth: the guarded UPDATE is decided by PostgreSQL, so two
 * stores on separate connections must produce exactly one winner.
 */
const url = process.env.JOB_SCRIPTS_TEST_DATABASE_URL;
const PREFIX = 'j03-';
const ACTOR = 'j03-test-actor';
const ACTOR_EMAIL = 'j03-test-actor@example.test';
const FORK_JOB = 'system.resources';
const SENTINEL = 'j03-source-sentinel-9f1c2a';
const SUITE_START = new Date();

/** postgres.js parameter for a timestamptz expression (Date params bind as text). */
function toIso(value: Date | string | null): string | null {
	if (value === null) return null;
	return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

const CREATE_JOB = `${PREFIX}create`;
const UPDATE_JOB = `${PREFIX}update`;
const STALE_JOB = `${PREFIX}stale`;
const DELETE_JOB = `${PREFIX}delete`;
const INVALID_JOB = `${PREFIX}invalid`;
const CONCURRENT_JOB = `${PREFIX}concurrent`;

/** Minimal source that satisfies the save gate (syntax, strip, imports). */
function script(label: string): string {
	return `// ${label}\nexport default async function run() {\n\treturn { label: '${label}' };\n}\n`;
}

const CODE_A = `${script('a')}\nexport const sentinel = '${SENTINEL}';\n`;
const CODE_B = script('b');
const CODE_C = script('c');

type Sql = ReturnType<typeof postgres>;
type Db = ReturnType<typeof drizzle<typeof schema>>;

interface ForkBackup {
	name: string;
	code: string;
	content_hash: string;
	builtin_hash: string | null;
	forked_at: Date | null;
	dismissed_hashes: string[];
	timeout_ms: number | null;
	created_at: Date;
	updated_at: Date;
}

describe.skipIf(!url)('job_scripts repository on the dev database', () => {
	let sql: Sql;
	let db: Db;
	let store: JobScriptsStore;
	let forkBackup: ForkBackup | null = null;

	async function cleanup(): Promise<void> {
		// Deliveries first: their payload mirrors the audit payload.
		await sql`
			delete from webhook_deliveries
			where created_at >= ${SUITE_START.toISOString()}::timestamptz
				and event in ('job.save', 'job.fork', 'job.revert', 'job.delete', 'job.dismiss')
				and (payload->'data'->>'name' like ${`${PREFIX}%`} or payload->'data'->>'name' = ${FORK_JOB})
		`;
		await sql`
			delete from activities
			where payload->>'name' like ${`${PREFIX}%`} or actor_id = ${ACTOR}
		`;
		await sql`delete from job_runs where job like ${`${PREFIX}%`}`;
		await sql`delete from job_schedules where job like ${`${PREFIX}%`}`;
		await sql`delete from job_scripts where name like ${`${PREFIX}%`} or name = ${FORK_JOB}`;
	}

	beforeAll(async () => {
		sql = postgres(url as string, { max: 4 });
		db = drizzle(sql, { schema });
		store = createJobScriptsStore(db);

		const [existing] = await sql<ForkBackup[]>`
			select name, code, content_hash, builtin_hash, forked_at, dismissed_hashes,
			       timeout_ms, created_at, updated_at
			from job_scripts where name = ${FORK_JOB}
		`;
		forkBackup = existing ?? null;

		await cleanup();
		await sql`
			insert into "user" (id, name, email, role)
			values (${ACTOR}, 'J03 Test Actor', ${ACTOR_EMAIL}, 'admin')
			on conflict (id) do nothing
		`;
	});

	afterEach(async () => {
		await cleanup();
	});

	afterAll(async () => {
		await cleanup();
		await sql`delete from "user" where id = ${ACTOR}`;
		if (forkBackup) {
			await sql`
				insert into job_scripts
					(name, code, content_hash, builtin_hash, forked_at, dismissed_hashes, timeout_ms, created_at, updated_at)
				values (
					${forkBackup.name}, ${forkBackup.code}, ${forkBackup.content_hash},
					${forkBackup.builtin_hash}, ${toIso(forkBackup.forked_at)}::timestamptz,
					${JSON.stringify(forkBackup.dismissed_hashes)}::jsonb,
					${forkBackup.timeout_ms}, ${toIso(forkBackup.created_at)}::timestamptz,
					${toIso(forkBackup.updated_at)}::timestamptz
				)
			`;
		}
		await sql.end();
	});

	it('creates a user-only script, returns the stored row, and audits without the source', async () => {
		const printed: string[] = [];
		const spies = [
			vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
				printed.push(args.map(String).join(' '));
			}),
			vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
				printed.push(args.map(String).join(' '));
			}),
			vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
				printed.push(args.map(String).join(' '));
			})
		];

		try {
			const result = await store.save(CREATE_JOB, CODE_A, {
				expectedHash: null,
				actorId: ACTOR,
				reason: 'integration create'
			});
			expect(result).toEqual({
				kind: 'saved',
				name: CREATE_JOB,
				hash: jobScriptContentHash(CODE_A),
				created: true,
				forked: false
			});

			const row = await store.get(CREATE_JOB);
			expect(row).toMatchObject({
				name: CREATE_JOB,
				code: CODE_A,
				contentHash: jobScriptContentHash(CODE_A),
				builtinHash: null,
				forkedAt: null,
				dismissedHashes: [],
				timeoutMs: null
			});

			const summary = (await store.list()).find((entry) => entry.name === CREATE_JOB);
			expect(summary).toMatchObject({
				name: CREATE_JOB,
				contentHash: jobScriptContentHash(CODE_A)
			});
			expect(Object.keys(summary ?? {})).not.toContain('code');

			const [activity] = await sql<
				{ event: string; actor_id: string | null; payload: Record<string, unknown> }[]
			>`
				select event, actor_id, payload
				from activities
				where payload->>'name' = ${CREATE_JOB}
				order by created_at desc, id desc
				limit 1
			`;
			expect(activity).toMatchObject({ event: 'job.save', actor_id: ACTOR });
			expect(activity.payload).toMatchObject({
				name: CREATE_JOB,
				created: true,
				forked: false,
				hash: jobScriptContentHash(CODE_A),
				size: Buffer.byteLength(CODE_A, 'utf8'),
				reason: 'integration create'
			});
			// The audit row carries the hash and size, never the source.
			expect(JSON.stringify(activity.payload)).not.toContain(SENTINEL);
		} finally {
			for (const spy of spies) spy.mockRestore();
		}

		expect(printed.join('\n')).not.toContain(SENTINEL);
	}, 60_000);

	it('reads a missing script as null', async () => {
		expect(await store.get(`${PREFIX}missing`)).toBeNull();
	});

	it('updates the source, changes content_hash, and lets a stale token conflict', async () => {
		const created = await store.save(UPDATE_JOB, CODE_A, { expectedHash: null, actorId: ACTOR });
		if (created.kind !== 'saved') throw new Error(`create failed: ${created.kind}`);
		const first = await store.get(UPDATE_JOB);
		expect(first).not.toBeNull();

		await new Promise((resolve) => setTimeout(resolve, 10));
		const updated = await store.save(UPDATE_JOB, CODE_B, {
			expectedHash: created.hash,
			actorId: ACTOR
		});
		expect(updated).toEqual({
			kind: 'saved',
			name: UPDATE_JOB,
			hash: jobScriptContentHash(CODE_B),
			created: false,
			forked: false
		});
		expect(updated.kind === 'saved' && updated.hash).not.toBe(created.hash);

		const row = await store.get(UPDATE_JOB);
		expect(row).toMatchObject({ code: CODE_B, contentHash: jobScriptContentHash(CODE_B) });
		expect(row?.updatedAt.getTime() ?? 0).toBeGreaterThanOrEqual(row?.createdAt.getTime() ?? 0);

		const [activity] = await sql<
			{ event: string; actor_id: string | null; payload: Record<string, unknown> }[]
		>`
			select event, actor_id, payload
			from activities
			where payload->>'name' = ${UPDATE_JOB} and payload->>'created' = 'false'
			order by created_at desc, id desc
			limit 1
		`;
		expect(activity).toMatchObject({ event: 'job.save', actor_id: ACTOR });
		expect(activity.payload).toMatchObject({
			old_hash: created.hash,
			new_hash: jobScriptContentHash(CODE_B)
		});

		// Replaying the pre-update token must not overwrite the newer source.
		const stale = await store.save(UPDATE_JOB, CODE_C, { expectedHash: created.hash });
		expect(stale).toEqual({ kind: 'conflict', currentHash: jobScriptContentHash(CODE_B) });
		expect((await store.get(UPDATE_JOB))?.code).toBe(CODE_B);

		// A create-only save against an existing row is also a conflict, never
		// a silent overwrite.
		expect(await store.save(UPDATE_JOB, CODE_C, { expectedHash: null })).toEqual({
			kind: 'conflict',
			currentHash: jobScriptContentHash(CODE_B)
		});
	});

	it('returns a conflict for a stale token without writing an audit row', async () => {
		const created = await store.save(STALE_JOB, CODE_A, { expectedHash: null, actorId: ACTOR });
		if (created.kind !== 'saved') throw new Error(`create failed: ${created.kind}`);
		await store.save(STALE_JOB, CODE_B, { expectedHash: created.hash, actorId: ACTOR });
		const before = await sql<{ count: number }[]>`
			select count(*)::int as count from activities where payload->>'name' = ${STALE_JOB}
		`;

		const conflict = await store.save(STALE_JOB, CODE_C, {
			expectedHash: created.hash,
			actorId: ACTOR
		});
		expect(conflict).toEqual({ kind: 'conflict', currentHash: jobScriptContentHash(CODE_B) });

		const after = await sql<{ count: number }[]>`
			select count(*)::int as count from activities where payload->>'name' = ${STALE_JOB}
		`;
		expect(after[0].count).toBe(before[0].count);
		expect((await store.get(STALE_JOB))?.code).toBe(CODE_B);
	});

	it('deletes a user-only script together with its schedules and unfinished runs', async () => {
		const created = await store.save(DELETE_JOB, CODE_A, { expectedHash: null, actorId: ACTOR });
		if (created.kind !== 'saved') throw new Error(`create failed: ${created.kind}`);
		await sql`
			insert into job_schedules (job, cron_expr, tz)
			values (${DELETE_JOB}, '0 4 * * *', 'UTC')
		`;
		await sql`
			insert into job_runs (job, trigger, status)
			values (${DELETE_JOB}, 'manual', 'queued'), (${DELETE_JOB}, 'manual', 'running')
		`;

		const deleted = await store.delete(DELETE_JOB, {
			actorId: ACTOR,
			reason: 'integration delete'
		});
		expect(deleted).toEqual({
			kind: 'deleted',
			schedulesRemoved: 1,
			queuedRemoved: 1,
			runningFinalized: 1
		});
		expect(await store.get(DELETE_JOB)).toBeNull();

		const schedules = await sql<{ count: number }[]>`
			select count(*)::int as count from job_schedules where job = ${DELETE_JOB}
		`;
		const runs = await sql<{ status: string }[]>`
			select status from job_runs where job = ${DELETE_JOB} order by status
		`;
		expect(schedules[0].count).toBe(0);
		expect(runs.map((row) => row.status)).toEqual(['failed']);

		const [activity] = await sql<
			{ event: string; actor_id: string | null; payload: Record<string, unknown> }[]
		>`
			select event, actor_id, payload
			from activities
			where payload->>'name' = ${DELETE_JOB}
			order by created_at desc, id desc
			limit 1
		`;
		expect(activity).toMatchObject({ event: 'job.delete', actor_id: ACTOR });
		expect(activity.payload).toMatchObject({
			old_hash: created.hash,
			schedules: 1,
			queued: 1,
			running: 1,
			reason: 'integration delete'
		});

		// Second delete and a builtin name are both refused.
		expect(await store.delete(DELETE_JOB)).toEqual({ kind: 'not-user-job' });
		expect(await store.delete(FORK_JOB)).toEqual({ kind: 'not-user-job' });
	});

	it('forks a builtin row with its baseline, preserves it across edits, and reverts', async () => {
		const builtinSource = await readFile(
			join(repoRoot, 'src', 'lib', 'server', 'jobs', 'builtin', 'system-resources.ts'),
			'utf8'
		);
		const builtinHash = jobScriptContentHash(builtinSource);

		const fork = await store.save(FORK_JOB, CODE_A, { expectedHash: null, actorId: ACTOR });
		expect(fork).toEqual({
			kind: 'saved',
			name: FORK_JOB,
			hash: jobScriptContentHash(CODE_A),
			created: true,
			forked: true
		});
		const row = await store.get(FORK_JOB);
		expect(row?.builtinHash).toBe(builtinHash);
		expect(row?.forkedAt).toBeInstanceOf(Date);

		const [forkActivity] = await sql<{ event: string; payload: Record<string, unknown> }[]>`
			select event, payload from activities
			where payload->>'name' = ${FORK_JOB}
			order by created_at desc, id desc
			limit 1
		`;
		expect(forkActivity).toMatchObject({ event: 'job.fork' });
		expect(forkActivity.payload).toMatchObject({
			created: true,
			forked: true,
			builtin_hash: builtinHash
		});

		// An edit keeps the fork baseline even though the shipped source has
		// not changed; only the code/hash move.
		const edited = await store.save(FORK_JOB, CODE_B, {
			expectedHash: jobScriptContentHash(CODE_A),
			actorId: ACTOR
		});
		if (edited.kind !== 'saved') throw new Error(`edit failed: ${edited.kind}`);
		const afterEdit = await store.get(FORK_JOB);
		expect(afterEdit?.builtinHash).toBe(builtinHash);
		expect(afterEdit?.forkedAt?.getTime()).toBe(row?.forkedAt?.getTime());
		expect(afterEdit?.contentHash).toBe(jobScriptContentHash(CODE_B));

		expect(await store.revertToBuiltin(FORK_JOB, { actorId: ACTOR })).toEqual({
			kind: 'reverted'
		});
		expect(await store.get(FORK_JOB)).toBeNull();
		const [revertActivity] = await sql<
			{ event: string; actor_id: string | null; payload: Record<string, unknown> }[]
		>`
			select event, actor_id, payload from activities
			where payload->>'name' = ${FORK_JOB} and event = 'job.revert'
			order by created_at desc, id desc
			limit 1
		`;
		expect(revertActivity).toMatchObject({ event: 'job.revert', actor_id: ACTOR });
		expect(revertActivity.payload).toMatchObject({
			old_hash: jobScriptContentHash(CODE_B),
			builtin_hash: builtinHash
		});

		// Reverting again (or reverting a user-only name) is a no-op.
		expect(await store.revertToBuiltin(FORK_JOB)).toEqual({ kind: 'not-forked' });
		expect(await store.revertToBuiltin(`${PREFIX}plain`)).toEqual({ kind: 'not-forked' });
	});

	it('dismisses a builtin hash idempotently and always audits the actor', async () => {
		const fork = await store.save(FORK_JOB, CODE_A, { expectedHash: null, actorId: ACTOR });
		if (fork.kind !== 'saved') throw new Error(`fork failed: ${fork.kind}`);
		const row = await store.get(FORK_JOB);
		if (!row?.builtinHash) throw new Error('fork has no builtin baseline');

		const first = await store.dismissHash(FORK_JOB, row.builtinHash, {
			actorId: ACTOR,
			reason: 'reviewed upstream'
		});
		expect(first).toEqual({ kind: 'dismissed', dismissed: [row.builtinHash] });
		expect((await store.get(FORK_JOB))?.dismissedHashes).toEqual([row.builtinHash]);

		const second = await store.dismissHash(FORK_JOB, row.builtinHash, { actorId: ACTOR });
		expect(second).toEqual({ kind: 'dismissed', dismissed: [row.builtinHash] });
		const [{ count }] = await sql<{ count: number }[]>`
			select count(*)::int as count from activities
			where payload->>'name' = ${FORK_JOB} and event = 'job.dismiss'
		`;
		expect(count).toBe(1);

		const [dismissActivity] = await sql<
			{ actor_id: string | null; payload: Record<string, unknown> }[]
		>`
			select actor_id, payload from activities
			where payload->>'name' = ${FORK_JOB} and event = 'job.dismiss'
			order by created_at desc, id desc
			limit 1
		`;
		expect(dismissActivity.actor_id).toBe(ACTOR);
		expect(dismissActivity.payload).toMatchObject({
			hash: row.builtinHash,
			previous: [],
			reason: 'reviewed upstream'
		});

		expect(await store.dismissHash(FORK_JOB, 'not-a-hash', { actorId: ACTOR })).toMatchObject({
			kind: 'invalid'
		});
		expect(await store.dismissHash(`${PREFIX}missing`, row.builtinHash)).toEqual({
			kind: 'not-found'
		});
	});

	it('lets exactly one of two concurrent writers win the optimistic lock', async () => {
		const storeA = store;
		const sqlB = postgres(url as string, { max: 1 });
		const storeB = createJobScriptsStore(drizzle(sqlB, { schema }));

		try {
			const created = await storeA.save(CONCURRENT_JOB, CODE_A, {
				expectedHash: null,
				actorId: ACTOR
			});
			if (created.kind !== 'saved') throw new Error(`create failed: ${created.kind}`);

			const results = await Promise.all([
				storeA.save(CONCURRENT_JOB, CODE_B, { expectedHash: created.hash, actorId: ACTOR }),
				storeB.save(CONCURRENT_JOB, CODE_C, { expectedHash: created.hash, actorId: ACTOR })
			]);

			const winners = results.filter(
				(result): result is Extract<SaveJobScriptResult, { kind: 'saved' }> =>
					result.kind === 'saved'
			);
			const losers = results.filter(
				(result): result is Extract<SaveJobScriptResult, { kind: 'conflict' }> =>
					result.kind === 'conflict'
			);
			expect(winners).toHaveLength(1);
			expect(losers).toHaveLength(1);

			const winnerCode = winners[0].hash === jobScriptContentHash(CODE_B) ? CODE_B : CODE_C;
			const winnerHash = jobScriptContentHash(winnerCode);
			expect(winners[0].hash).toBe(winnerHash);
			expect(losers[0].currentHash).toBe(winnerHash);

			const row = await store.get(CONCURRENT_JOB);
			expect(row?.code).toBe(winnerCode);
			expect(row?.contentHash).toBe(winnerHash);

			// The loser wrote neither the row nor an audit row: exactly one
			// update audit exists after the seed's create audit.
			const [updates] = await sql<{ count: number }[]>`
				select count(*)::int as count from activities
				where payload->>'name' = ${CONCURRENT_JOB}
					and event = 'job.save'
					and payload->>'created' = 'false'
			`;
			expect(updates.count).toBe(1);
		} finally {
			await sqlB.end();
		}
	});

	it('rejects invalid names/code and the CHECK-bound size and timeout without leaking source', async () => {
		const invalidCode = `// ${SENTINEL}\nexport const = ;\n`;
		const badCode = await store.save(INVALID_JOB, invalidCode, { expectedHash: null });
		expect(badCode.kind).toBe('invalid');
		expect(JSON.stringify(badCode)).not.toContain(SENTINEL);

		const badName = await store.save('J03 Bad Name', CODE_A, { expectedHash: null });
		expect(badName.kind).toBe('invalid');

		const oversized = await store.save(INVALID_JOB, 'x'.repeat(262_145), { expectedHash: null });
		expect(oversized).toMatchObject({ kind: 'invalid' });
		expect(oversized.kind === 'invalid' && oversized.errors[0].source).toBe('size');

		const badTimeout = await store.save(INVALID_JOB, CODE_A, {
			expectedHash: null,
			timeoutMs: 100
		});
		expect(badTimeout).toMatchObject({ kind: 'invalid' });
		expect(badTimeout.kind === 'invalid' && badTimeout.errors[0].source).toBe('timeout');
		expect(await store.get(INVALID_JOB)).toBeNull();
	});
});

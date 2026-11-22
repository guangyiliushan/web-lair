import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { repoRoot } from '../data-dir';
import { createJobScriptsStore } from '../job-scripts';
import { jobScriptContentHash } from '../script-loader';
import { connectJ10, copyDatabaseUrl, createJ10Db, parseTaggedJson, startNode } from './helpers';
import type { JobScriptsStore } from '../job-scripts';
import type { Sql } from './helpers';

/**
 * Cross-process optimistic lock.
 *
 * The existing DB integration suite proves the race with two stores inside
 * ONE process (two pools, one event loop). This suite removes the shared
 * memory: two `node` processes, started separately, both holding the hash of
 * the row they loaded, both saving the same name. PostgreSQL's row lock and
 * the guarded UPDATE decide the winner; the suite asserts the loser gets a
 * conflict, that the loser's source never reaches the row, and that exactly
 * one audit row was committed.
 *
 * Copy database: `m7_j10_cross` (see run-j10.sh). Skipped when
 * J10_CROSS_DATABASE_URL is absent.
 */
const url = process.env.J10_CROSS_DATABASE_URL;
const NAME = 'j10-cross';
const PREFIX = 'j10-';
const WORKER = join(repoRoot, 'src', 'lib', 'server', 'jobs', 'j10', 'workers', 'save-worker.ts');

function script(label: string): string {
	return `// ${label}\nexport default async function run() {\n\treturn { label: '${label}' };\n}\n`;
}

const CODE_OLD = script('old');
const CODE_A = script('a');
const CODE_B = script('b');

function sha256(text: string): string {
	return createHash('sha256').update(text, 'utf8').digest('hex');
}

interface SavedResult {
	kind: 'saved';
	name: string;
	hash: string;
	created: boolean;
	forked: boolean;
}

interface ConflictResult {
	kind: 'conflict';
	currentHash: string | null;
}

type Result = SavedResult | ConflictResult;

describe.skipIf(!url)('cross-process save race (two OS processes)', () => {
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
		sql = connectJ10(copyDatabaseUrl('J10_CROSS_DATABASE_URL', 'm7_j10_cross'), 'j10-cross-test');
		store = createJobScriptsStore(createJ10Db(sql));
		workDir = await mkdtemp(join(tmpdir(), 'j10-cross-'));
		await cleanup();
	}, 60_000);

	afterAll(async () => {
		// Rows are left in place: the copy databases are the review artifact
		// for this round, and the next run wipes them in beforeAll.
		if (workDir) await rm(workDir, { recursive: true, force: true });
		if (sql) await sql.end({ timeout: 5 });
	}, 60_000);

	it('lets exactly one process win and turns the other into a conflict', async () => {
		const seeded = await store.save(NAME, CODE_OLD, { expectedHash: null });
		expect(seeded.kind).toBe('saved');
		if (seeded.kind !== 'saved') return;

		const codeAFile = join(workDir, 'a.ts');
		const codeBFile = join(workDir, 'b.ts');
		const goFile = join(workDir, 'go');
		await writeFile(codeAFile, CODE_A, 'utf8');
		await writeFile(codeBFile, CODE_B, 'utf8');

		const env = (codeFile: string) => ({
			DATABASE_URL: url as string,
			J10_NAME: NAME,
			J10_CODE_FILE: codeFile,
			J10_EXPECTED_HASH: seeded.hash,
			J10_GO_FILE: goFile
		});
		const first = startNode(WORKER, env(codeAFile));
		const second = startNode(WORKER, env(codeBFile));

		try {
			// Barrier: both processes are connected before either may save.
			await Promise.all([first.waitForLine('J10_READY'), second.waitForLine('J10_READY')]);
			await writeFile(goFile, 'go', 'utf8');

			const [firstRun, secondRun] = await Promise.all([first.waitExit(), second.waitExit()]);
			expect(firstRun.code, firstRun.stderr).toBe(0);
			expect(secondRun.code, secondRun.stderr).toBe(0);

			const results = [first, second].map((process) => {
				const result = parseTaggedJson<Result>(process.stdout(), 'J10_RESULT');
				const error = parseTaggedJson<{ message: string }>(process.stdout(), 'J10_ERROR');
				expect(error, JSON.stringify(error)).toBeUndefined();
				expect(result, process.stdout() + process.stderr()).toBeTruthy();
				return result as Result;
			});

			const winners = results.filter((entry) => entry.kind === 'saved');
			const losers = results.filter((entry) => entry.kind === 'conflict');
			expect(winners).toHaveLength(1);
			expect(losers).toHaveLength(1);

			const winnerCode = winners[0].hash === sha256(CODE_A) ? CODE_A : CODE_B;
			const winnerHash = sha256(winnerCode);
			expect(winners[0].hash).toBe(winnerHash);
			expect(losers[0].currentHash).toBe(winnerHash);

			// The database holds the winner's source, byte for byte, and the
			// repository's own hash contract agrees with sha256(code).
			const rows = await sql<{ code: string; content_hash: string }[]>`
				select code, content_hash from job_scripts where name = ${NAME}
			`;
			expect(rows).toHaveLength(1);
			expect(rows[0].code).toBe(winnerCode);
			expect(rows[0].content_hash).toBe(winnerHash);
			expect(jobScriptContentHash(rows[0].code)).toBe(winnerHash);

			// The loser wrote neither a row nor an audit row.
			const activities = await sql<{ payload: Record<string, unknown> }[]>`
				select payload from activities
				where event = 'job.save' and payload->>'name' = ${NAME} and payload->>'created' = 'false'
			`;
			expect(activities).toHaveLength(1);
			expect(activities[0].payload.new_hash).toBe(winnerHash);
			expect(activities[0].payload.old_hash).toBe(seeded.hash);
			expect(JSON.stringify(activities[0].payload)).not.toContain('cross-process fixture');

			console.log(
				`[j10] race: winner=${winnerCode === CODE_A ? 'a' : 'b'} hash=${winnerHash.slice(0, 12)} ` +
					`loser=conflict currentHash=${String(losers[0].currentHash).slice(0, 12)}`
			);
			console.log(
				`[j10] db: row_hash=${rows[0].content_hash.slice(0, 12)} activities(job.save update)=${activities.length} ` +
					'loser source in row/audit=false'
			);
		} finally {
			if (!first.exited) first.child.kill('SIGKILL');
			if (!second.exited) second.child.kill('SIGKILL');
		}
	}, 180_000);
});

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { repoRoot } from '../data-dir';
import { sanitizeErrorText } from '../error-text';
import { connectJ10, copyDatabaseUrl, parseTaggedJson, startNode } from './helpers';
import type { Sql } from './helpers';

/**
 * Unreachable database on the save path.
 *
 * `DATABASE_URL` points at a closed port while the process calls the real
 * repository `save()`. The contract under test is the failure SHAPE:
 *   - the call rejects with a readable connection message (Node exit 0, no
 *     unhandled rejection - "not a panic");
 *   - the message carries no credentials and no full URL (the URL password is
 *     a sentinel the test greps for);
 *   - nothing is written to the intended copy database.
 *
 * The last assertion is repeated against the live copy (`m7_j10_dbfail`),
 * which the dead endpoint can never reach. Skipped without
 * J10_DBFAIL_DATABASE_URL.
 */
const url = process.env.J10_DBFAIL_DATABASE_URL;
const NAME = 'j10-dbfail';
const PREFIX = 'j10-';
const DEAD_PORT = 5999;
const SECRET = 'j10-secret-do-not-print-4f2c';
const WORKER = join(
	repoRoot,
	'src',
	'lib',
	'server',
	'jobs',
	'j10',
	'workers',
	'db-failure-worker.ts'
);
const CODE = `// ${NAME}\nexport default async function run() {\n	return { label: 'dbfail' };\n}\n`;

/** True when nothing accepts TCP on 127.0.0.1:port. */
function portRefuses(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = netConnect({ host: '127.0.0.1', port });
		socket.setTimeout(500);
		socket.once('connect', () => {
			socket.destroy();
			resolve(false);
		});
		socket.once('timeout', () => {
			socket.destroy();
			resolve(false);
		});
		socket.once('error', () => resolve(true));
	});
}

describe.skipIf(!url)('save() against an unreachable database', () => {
	let sql: Sql;
	let workDir: string;
	let deadUrl: string;

	async function cleanup(): Promise<void> {
		await sql`delete from webhook_deliveries where payload->'data'->>'name' like ${`${PREFIX}%`}`;
		await sql`delete from activities where payload->>'name' like ${`${PREFIX}%`}`;
		await sql`delete from job_scripts where name like ${`${PREFIX}%`}`;
	}

	beforeAll(async () => {
		sql = connectJ10(
			copyDatabaseUrl('J10_DBFAIL_DATABASE_URL', 'm7_j10_dbfail'),
			'j10-dbfail-test'
		);
		workDir = await mkdtemp(join(tmpdir(), 'j10-dbfail-'));
		await cleanup();
		const parsed = new URL(url as string);
		parsed.hostname = '127.0.0.1';
		parsed.port = String(DEAD_PORT);
		parsed.password = SECRET;
		deadUrl = parsed.toString();
	}, 60_000);

	afterAll(async () => {
		await cleanup();
		if (workDir) await rm(workDir, { recursive: true, force: true });
		await sql.end({ timeout: 5 });
	}, 60_000);

	it('rejects readably and leaks neither the password nor the URL', async () => {
		expect(await portRefuses(DEAD_PORT), `127.0.0.1:${DEAD_PORT} is not closed`).toBe(true);

		const codeFile = join(workDir, 'code.ts');
		await writeFile(codeFile, CODE, 'utf8');

		const worker = startNode(WORKER, {
			DATABASE_URL: deadUrl,
			J10_NAME: NAME,
			J10_CODE_FILE: codeFile
		});
		const run = await worker.waitExit();
		const stdout = worker.stdout();
		const stderr = worker.stderr();

		expect(run.code, stdout + stderr).toBe(0);
		expect(stdout + stderr).not.toMatch(/UnhandledPromiseRejection|ERR_UNHANDLED_REJECTION/);
		expect(stdout).not.toContain('J10_UNEXPECTED');

		const failure = parseTaggedJson<{ name: string; type: string; message: string }>(
			stdout,
			'J10_ERROR'
		);
		expect(failure).toBeTruthy();
		if (!failure) return;

		expect(failure.name).toBe(NAME);
		expect(failure.type).toBe('Error');
		expect(failure.message).toMatch(/ECONNREFUSED|connect|connection/i);
		expect(failure.message).toContain(String(DEAD_PORT));
		expect(failure.message).not.toContain(SECRET);
		expect(failure.message).not.toContain('postgres://');
		expect(failure.message).not.toContain('\n');
		expect(failure.message.length).toBeLessThanOrEqual(500);
		// The whole process output, not just the JSON field, is credential-free.
		expect(stdout + stderr).not.toContain(SECRET);

		// Nothing reached the intended database.
		const rows = await sql<{ n: number }[]>`
			select count(*)::int as n from job_scripts where name like ${`${PREFIX}%`}
		`;
		expect(rows[0].n).toBe(0);

		console.log(`[j10] save rejected readably: ${failure.message}`);
		console.log(
			`[j10] password leaked=${(stdout + stderr).includes(SECRET)} url leaked=${failure.message.includes('postgres://')} ` +
				`rows in m7_j10_dbfail=${rows[0].n} process exit=${run.code}`
		);
	}, 120_000);

	it('sanitizes a URL-bearing boundary error (defense in depth)', () => {
		const raw = `connect failed for postgres://root:${SECRET}@127.0.0.1:${DEAD_PORT}/m7_j10_dbfail`;
		const text = sanitizeErrorText(new Error(raw));
		expect(text).not.toContain(SECRET);
		expect(text).not.toContain('root:');
		expect(text).toContain(`127.0.0.1:${DEAD_PORT}`);
	});
});

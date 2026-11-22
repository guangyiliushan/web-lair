import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { repoRoot } from '../data-dir';
import { connectJ10, copyDatabaseUrl, runNode } from './helpers';
import type { Sql } from './helpers';

/**
 * Filesystem backfill into `job_scripts`.
 *
 * The real cutover path for a legacy install: the table is empty and
 * `$DATA_DIR/jobs` holds the scripts. `lair jobs import-scripts --apply` must
 * write one row per file with `content_hash = sha256(file bytes)`, and a
 * second `--apply` must be a no-op (0 insert / 0 replace / N unchanged),
 * including not touching `updated_at` - re-running the backfill is an
 * operator action, not a metadata rewrite.
 *
 * The copy database is `m7_j10_backfill`; `local` is never connected. Skipped
 * when J10_BACKFILL_DATABASE_URL is absent.
 */
const url = process.env.J10_BACKFILL_DATABASE_URL;
const PREFIX = 'j10-backfill-';
const NAMES = [`${PREFIX}a`, `${PREFIX}b`, `${PREFIX}c`];

function script(label: string): string {
	return `// ${label}\nexport default async function run() {\n\treturn { label: '${label}' };\n}\n`;
}

function sha256(text: string): string {
	return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe.skipIf(!url)('filesystem -> job_scripts backfill', () => {
	let sql: Sql;
	let jobsDir: string;
	const lair = join(repoRoot, 'bin', 'lair');

	async function cleanup(): Promise<void> {
		await sql`delete from webhook_deliveries where payload->'data'->>'name' like ${`${PREFIX}%`}`;
		await sql`delete from activities where payload->>'name' like ${`${PREFIX}%`}`;
		await sql`delete from job_scripts where name like ${`${PREFIX}%`}`;
	}

	function importEnv(): NodeJS.ProcessEnv {
		return { DATABASE_URL: url as string };
	}

	beforeAll(async () => {
		sql = connectJ10(
			copyDatabaseUrl('J10_BACKFILL_DATABASE_URL', 'm7_j10_backfill'),
			'j10-backfill-test'
		);
		jobsDir = await mkdtemp(join(tmpdir(), 'j10-backfill-'));
		await cleanup();
		for (const [index, name] of NAMES.entries()) {
			await writeFile(join(jobsDir, `${name}.ts`), script(`backfill-${index}`), 'utf8');
		}
	}, 60_000);

	afterAll(async () => {
		// The three rows stay in the copy as the review artifact; beforeAll
		// wipes them before the next run.
		if (jobsDir) await rm(jobsDir, { recursive: true, force: true });
		if (sql) await sql.end({ timeout: 5 });
	}, 60_000);

	it('writes one row per file with sha256(file) and is a no-op on re-run', async () => {
		// Dry-run first: the default must not write anything.
		const dry = await runNode(lair, importEnv(), ['jobs', 'import-scripts', '--dir', jobsDir]);
		expect(dry.code, dry.stderr).toBe(0);
		expect(dry.stdout).toContain(`summary: 3 script(s) - 3 insert, 0 replace, 0 unchanged`);
		expect(dry.stdout).toContain('dry-run only');
		expect(
			(await sql`select count(*)::int as n from job_scripts where name like ${`${PREFIX}%`}`)[0].n
		).toBe(0);

		const applied = await runNode(lair, importEnv(), [
			'jobs',
			'import-scripts',
			'--dir',
			jobsDir,
			'--apply'
		]);
		expect(applied.code, applied.stderr).toBe(0);
		expect(applied.stdout).toContain(`summary: 3 script(s) - 3 insert, 0 replace, 0 unchanged`);
		expect(applied.stdout).not.toContain('error');

		const rows = await sql<{ name: string; content_hash: string; updated_at: Date }[]>`
			select name, content_hash, updated_at from job_scripts
			where name like ${`${PREFIX}%`} order by name
		`;
		expect(rows.map((row) => row.name)).toEqual(NAMES);
		for (const [index, name] of NAMES.entries()) {
			const bytes = await readFile(join(jobsDir, `${name}.ts`));
			expect(rows[index].content_hash).toBe(sha256(bytes.toString('utf8')));
		}
		const updatedAfterInsert = rows.map((row) => row.updated_at.toISOString());

		// Re-run: nothing changes, not even the timestamps.
		const second = await runNode(lair, importEnv(), [
			'jobs',
			'import-scripts',
			'--dir',
			jobsDir,
			'--apply'
		]);
		expect(second.code, second.stderr).toBe(0);
		expect(second.stdout).toContain(`summary: 3 script(s) - 0 insert, 0 replace, 3 unchanged`);

		const after = await sql<{ name: string; content_hash: string; updated_at: Date }[]>`
			select name, content_hash, updated_at from job_scripts
			where name like ${`${PREFIX}%`} order by name
		`;
		expect(after.map((row) => row.updated_at.toISOString())).toEqual(updatedAfterInsert);
		expect(after.map((row) => row.content_hash)).toEqual(rows.map((row) => row.content_hash));

		console.log(
			`[j10] dry-run: rows=0; apply: rows=${rows.length} ` +
				`hashes=${rows.map((row) => row.content_hash.slice(0, 12)).join(',')}`
		);
		console.log(`[j10] re-run: ${second.stdout.match(/summary: .*/)?.[0] ?? 'summary missing'}`);
		console.log('[j10] re-run timestamps unchanged=true');
	}, 180_000);
});

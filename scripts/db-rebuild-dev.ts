/**
 * `lair db rebuild-dev` — scripted rebuild of a *development* database:
 * dump → drop/create → migrate (new baseline) → ledger stamp → verify-baseline.
 *
 * Dry run by default: it prints every step and stops. `--yes` is the only way
 * to reach the drop, and the drop is gated on a pg_dump file with non-zero
 * bytes. The real database rebuild stays a separate, explicitly released
 * window (rehearse on a copy first).
 *
 * pg_dump comes from the host when present; otherwise the dev stack's `db`
 * container is used (`docker compose exec -T db pg_dump`), because neither the
 * runtime image nor a typical Windows host ships postgresql-client. Neither
 * path passes `-f`: pg_dump defaults to stdout there, while PG18 treats
 * `-f -` as a file literally named `-` (measured: 0 bytes on stdout).
 *
 * Usage:
 *   node bin/lair db rebuild-dev [--db <name>] [--backup-dir <dir>]
 *                                [--yes] [--write-probes] [--allow-remote]
 */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import {
	UsageError,
	assertDbName,
	assertLoopback,
	assertRoleName,
	executeRebuild,
	latestMigrationFolder,
	ledgerFile,
	parseArgs,
	runDryRun,
	targetUrl
} from './lib/rebuild-dev.ts';
import type {
	LedgerRow,
	Preflight,
	Reading,
	RebuildOps,
	RebuildOptions
} from './lib/rebuild-dev.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = `usage: node bin/lair db rebuild-dev [--db <name>] [--backup-dir <dir>] [--yes]

  --db <name>        target database on the DATABASE_URL server (default: its own database)
  --backup-dir <dir> where dev-<ts>.dump and dev-<ts>.ledger.txt land
  --yes              execute (without it: dry run, nothing is written or dropped)
  --write-probes     also run verify-baseline phase B (rolled-back transaction)
  --allow-remote     lift the loopback-only guard (destructive; think first)`;

function fail(message: string): never {
	console.error(`rebuild-dev: ${message}`);
	process.exit(2);
}

function log(line: string): void {
	console.log(line);
}

/**
 * The governance notes live beside the checkout, not inside it, so a dump under
 * `notes/backups` is the sibling directory when the repo has no notes of its
 * own. Explicit --backup-dir always wins.
 */
function defaultBackupDir(): string {
	const inside = path.join(ROOT, 'notes', 'backups');
	if (existsSync(path.join(ROOT, 'notes'))) return inside;
	const sibling = path.resolve(ROOT, '..', 'notes', 'backups');
	if (existsSync(path.dirname(sibling))) return sibling;
	return inside;
}

async function binaryExists(name: string): Promise<boolean> {
	return await new Promise<boolean>((resolve) => {
		const probe = spawn(name, ['--version'], { stdio: 'ignore' });
		probe.on('error', () => resolve(false));
		probe.on('exit', (code) => resolve(code === 0));
	});
}

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<Reading> {
	const started = Date.now();
	return new Promise<Reading>((resolve, reject) => {
		const child = spawn(cmd, args, {
			cwd: ROOT,
			stdio: ['ignore', 'inherit', 'inherit'],
			env: env ?? process.env
		});
		child.on('error', reject);
		child.on('exit', (code, signal) =>
			resolve({ ms: Date.now() - started, exitCode: signal ? 1 : (code ?? 1) })
		);
	});
}

function runDump(
	cmd: string,
	args: string[],
	file: string,
	env?: NodeJS.ProcessEnv
): Promise<Reading> {
	const started = Date.now();
	return new Promise<Reading>((resolve, reject) => {
		const out = createWriteStream(file);
		const child = spawn(cmd, args, {
			cwd: ROOT,
			stdio: ['ignore', 'pipe', 'inherit'],
			env: env ?? process.env
		});
		child.on('error', reject);
		child.stdout.pipe(out);
		child.on('exit', (code, signal) => {
			out.end(() => {
				if (signal || (code ?? 1) !== 0)
					return reject(new Error(`pg_dump exited ${signal ?? code}`));
				resolve({ ms: Date.now() - started, bytes: statSync(file).size, exitCode: 0 });
			});
		});
	});
}

async function main(): Promise<void> {
	const parsed = parseArgs(process.argv.slice(2));
	if (parsed.help) {
		console.log(USAGE);
		return;
	}
	const baseUrl = process.env.DATABASE_URL;
	if (!baseUrl) fail('DATABASE_URL is not set (the lair runner loads .env when present)');

	let url: URL;
	try {
		url = new URL(baseUrl);
	} catch {
		fail('DATABASE_URL is not a valid URL');
		return;
	}
	assertLoopback(baseUrl, parsed.allowRemote);
	const db = parsed.db ?? decodeURIComponent(url.pathname.replace(/^\//, ''));
	if (!db) fail('cannot infer the database name from DATABASE_URL; pass --db');
	assertDbName(db);
	const owner = decodeURIComponent(url.username);
	try {
		assertRoleName(owner);
	} catch (error) {
		fail((error as Error).message);
	}

	const backupDir = parsed.backupDir ? path.resolve(ROOT, parsed.backupDir) : defaultBackupDir();
	const opts: RebuildOptions = {
		db,
		yes: parsed.yes,
		backupDir,
		drizzleDir: path.join(ROOT, 'drizzle'),
		allowRemote: parsed.allowRemote,
		writeProbes: parsed.writeProbes,
		baseUrl
	};

	const target = targetUrl(baseUrl, db);
	const adminUrl = targetUrl(baseUrl, 'postgres');
	const baseline = latestMigrationFolder(opts.drizzleDir);

	const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
	// Holder object: a `let` mutated only from closures reads as its initial
	// `null` in later narrowing and turns `.end()` into a type error.
	const state: { target: postgres.Sql | null } = { target: null };
	const connectTarget = (): postgres.Sql => {
		state.target ??= postgres(target, { max: 1, onnotice: () => {} });
		return state.target;
	};
	const closeTarget = async (): Promise<void> => {
		const sql = state.target;
		state.target = null;
		if (sql) await sql.end().catch(() => {});
	};

	const ops: RebuildOps = {
		async preflight(): Promise<Preflight> {
			const [row] = await admin<{ exists: boolean; conns: number; size: string | null }[]>`select
				exists (select 1 from pg_database where datname = ${db}) as exists,
				(select count(*)::int from pg_stat_activity where datname = ${db} and pid <> pg_backend_pid()) as conns,
				(select pg_database_size(datname)::text from pg_database where datname = ${db}) as size`;
			const exists = row?.exists ?? false;
			let tableCount: number | null = null;
			let ledgerRows: number | null = null;
			if (exists) {
				// information_schema is per-database, so the inventory needs the target
				// connection. `local` still carries the pre-v1 ledger (no `name`
				// column), so the ledger count is a separate, tolerant probe.
				const sql = connectTarget();
				const [tables] = await sql<
					{ tables: number }[]
				>`select count(*)::int as tables from information_schema.tables where table_schema = 'public'`;
				tableCount = Number(tables?.tables ?? 0);
				const ledger = await sql<
					{ rows: number }[]
				>`select count(*)::int as rows from drizzle.__drizzle_migrations`.catch(() => []);
				ledgerRows = ledger.length === 0 ? null : Number(ledger[0]?.rows ?? 0);
			}
			return {
				exists,
				tableCount,
				sizeBytes: row?.size ? Number(row.size) : null,
				activeConnections: Number(row?.conns ?? 0),
				ledgerRows
			};
		},
		async dump(file: string): Promise<Reading> {
			mkdirSync(path.dirname(file), { recursive: true });
			const port = url.port || '5432';
			if (await binaryExists('pg_dump')) {
				log('      source: host pg_dump');
				return runDump(
					'pg_dump',
					['-Fc', '-h', url.hostname.replace(/^\[|\]$/g, ''), '-p', port, '-U', owner, '-d', db],
					file,
					{ ...process.env, PGPASSWORD: decodeURIComponent(url.password) }
				);
			}
			log('      source: docker compose exec -T db pg_dump (local socket, trust)');
			return runDump(
				'docker',
				['compose', 'exec', '-T', 'db', 'pg_dump', '-Fc', '-U', owner, '-d', db],
				file
			);
		},
		async destroy(): Promise<Reading> {
			const started = Date.now();
			// Drop our own target connection first: pg_terminate_backend would kill
			// it anyway, but leaving it to the terminate call makes the failure
			// mode "drop blocked by the client we forgot" instead of deterministic.
			await closeTarget();
			await admin.unsafe(
				`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${db}' and pid <> pg_backend_pid()`
			);
			// db/owner are validated against ^[a-z][a-z0-9_]*$ before this point.
			await admin.unsafe(`drop database if exists "${db}"`);
			await admin.unsafe(`create database "${db}" owner "${owner}"`);
			await closeTarget();
			return { ms: Date.now() - started };
		},
		async migrate(): Promise<Reading> {
			const kit = path.join(ROOT, 'node_modules', 'drizzle-kit', 'bin.js');
			if (!existsSync(kit))
				throw new Error(`drizzle-kit not installed at ${kit} (run pnpm install)`);
			// Same body as `pnpm db:migrate`, pinned to the target database.
			return run(process.execPath, [kit, 'migrate'], { ...process.env, DATABASE_URL: target });
		},
		async ledger(): Promise<LedgerRow[]> {
			const sql = connectTarget();
			const rows = await sql.unsafe(
				'select id, hash, name, created_at from drizzle.__drizzle_migrations order by id desc'
			);
			return [...rows] as unknown as LedgerRow[];
		},
		async verify(): Promise<Reading> {
			return run(
				process.execPath,
				[
					path.join(ROOT, 'scripts', 'verify-baseline.ts'),
					...(parsed.writeProbes ? ['--write-probes'] : [])
				],
				{ ...process.env, DATABASE_URL: target }
			);
		},
		stamp(file: string, body: string): void {
			writeFileSync(file, body);
		}
	};

	try {
		mkdirSync(backupDir, { recursive: true });
		if (!opts.yes) {
			await runDryRun(opts, ops, log);
			log(`  baseline: ${baseline.name}`);
			log(`  backup dir: ${backupDir}`);
			log(`  next: node bin/lair db rebuild-dev --db ${db} --yes`);
			return;
		}
		const result = await executeRebuild(opts, ops, log);
		log('');
		log(`rebuild-dev ${db}: ${result.verify?.exitCode === 0 ? 'OK' : 'VERIFY FAILED'}`);
		log(
			`  dump:   ${result.dumpFile} (${result.dump?.bytes ?? 0} B, ${((result.dump?.ms ?? 0) / 1000).toFixed(1)}s)`
		);
		log(`  stamp:  ${ledgerFile(result.dumpFile)}`);
		log(
			`  verify: exit ${result.verify?.exitCode} (${((result.verify?.ms ?? 0) / 1000).toFixed(1)}s)`
		);
		process.exitCode = result.verify?.exitCode ?? 1;
		if (process.exitCode !== 0)
			console.error(`rebuild-dev: verify-baseline failed — do not point the app at ${db}`);
	} finally {
		await admin.end().catch(() => {});
		await closeTarget();
	}
}

main().catch((error) => {
	if (error instanceof UsageError) fail(error.message);
	console.error(`rebuild-dev: ${(error as Error).message}`);
	process.exit(1);
});

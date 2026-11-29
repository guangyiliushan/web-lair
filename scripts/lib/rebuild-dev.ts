/**
 * Rebuild orchestration for `lair db rebuild-dev`.
 *
 * Pure-ish core: argument parsing, the database-name guard, the step plan, and
 * the ledger stamp contract live here so they can be unit-tested without a
 * database. The entry point (`scripts/db-rebuild-dev.ts`) wires the real
 * `pg_dump` / drizzle-kit / verify-baseline processes.
 *
 * Safety contract:
 *   - the default invocation is a dry run that prints every step;
 *   - only `--yes` may destroy, and it must not act without a dump that
 *     landed with non-zero bytes;
 *   - the ledger stamp is compared against the pinned baseline folder, so a
 *     migration that recorded a different hash fails the chain before
 *     `verify-baseline` runs.
 */

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** Usage/contract errors: the CLI exits 2 on these, never a stack trace. */
export class UsageError extends Error {}

export const SYSTEM_DATABASES = ['postgres', 'template0', 'template1'];

/** Postgres folds unquoted identifiers; we only accept names that survive. */
const DB_NAME = /^[a-z][a-z0-9_]{0,62}$/;

/** Same shape rule for the owning role interpolated into CREATE DATABASE. */
const ROLE_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,62}$/;

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]'];

export interface RebuildOptions {
	/** Target database name on the DATABASE_URL server. */
	db: string;
	/** Actually destroy: absent means dry run. */
	yes: boolean;
	/** Where the pg_dump file (and its stamp) lands. */
	backupDir: string;
	/** Repo-relative drizzle folder, resolved by the caller. */
	drizzleDir: string;
	/** False only when the caller explicitly overrides the loopback guard. */
	allowRemote: boolean;
	/** Pass --write-probes through to verify-baseline (phase A + B). */
	writeProbes: boolean;
	/** DATABASE_URL as given (credentials included). */
	baseUrl: string;
}

export interface MigrationFolder {
	name: string;
	sqlPath: string;
	hash: string;
}

export interface LedgerRow {
	id: number | string;
	hash: string;
	name?: string | null;
	created_at?: number | string | null;
}

export interface Preflight {
	exists: boolean;
	tableCount: number | null;
	sizeBytes: number | null;
	activeConnections: number;
	ledgerRows: number | null;
}

export interface Reading {
	ms: number;
	bytes?: number;
	exitCode?: number;
}

/** Every side effect the rebuild performs, injected so tests can spy. */
export interface RebuildOps {
	preflight(): Promise<Preflight>;
	dump(file: string): Promise<Reading>;
	destroy(): Promise<Reading>;
	migrate(): Promise<Reading>;
	ledger(): Promise<LedgerRow[]>;
	verify(): Promise<Reading>;
	stamp(file: string, body: string): void;
}

export interface RebuildResult {
	dryRun: boolean;
	db: string;
	baseline: MigrationFolder;
	dumpFile: string;
	stampFile: string;
	preflight: Preflight;
	dump?: Reading;
	destroy?: Reading;
	migrate?: Reading;
	verify?: Reading;
}

export function assertDbName(name: string): void {
	if (!DB_NAME.test(name))
		throw new UsageError(
			`--db "${name}" is not a usable database name (expected ^[a-z][a-z0-9_]{0,62}$)`
		);
	if (SYSTEM_DATABASES.includes(name))
		throw new UsageError(`--db "${name}" is a system database; refusing to rebuild it`);
}

export function assertRoleName(role: string): void {
	if (!ROLE_NAME.test(role))
		throw new UsageError(`DATABASE_URL user "${role}" is not a usable role name`);
}

/** The same server, a different database. Keeps credentials and host intact. */
export function targetUrl(baseUrl: string, db: string): string {
	const url = new URL(baseUrl);
	url.pathname = `/${db}`;
	return url.toString();
}

export function assertLoopback(baseUrl: string, allowRemote: boolean): void {
	if (allowRemote) return;
	let host: string;
	try {
		host = new URL(baseUrl).hostname;
	} catch {
		throw new UsageError('DATABASE_URL is not a valid URL');
	}
	if (!LOOPBACK_HOSTS.includes(host.toLowerCase()))
		throw new UsageError(
			`DATABASE_URL host "${host}" is not loopback; rebuild-dev refuses remote servers. ` +
				'Pass --allow-remote only after a dump of that server, on purpose.'
		);
}

/** Refuses to destroy unless the operator typed --yes. Called before any drop. */
export function assertMayDestroy(opts: Pick<RebuildOptions, 'db' | 'yes'>): void {
	if (opts.yes) return;
	throw new UsageError(
		`refusing to drop ${opts.db}: pass --yes to execute (without it this command is a dry run)`
	);
}

interface ParsedArgs {
	db?: string;
	yes: boolean;
	backupDir?: string;
	allowRemote: boolean;
	writeProbes: boolean;
	help: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
	const parsed: ParsedArgs = {
		yes: false,
		allowRemote: false,
		writeProbes: false,
		help: false
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		switch (arg) {
			case '--yes':
				parsed.yes = true;
				break;
			case '--allow-remote':
				parsed.allowRemote = true;
				break;
			case '--write-probes':
				parsed.writeProbes = true;
				break;
			case '--help':
			case '-h':
				parsed.help = true;
				break;
			case '--db':
			case '--backup-dir': {
				const value = argv[++i];
				if (!value || value.startsWith('--')) throw new UsageError(`${arg} needs a value`);
				if (arg === '--db') parsed.db = value;
				else parsed.backupDir = value;
				break;
			}
			default:
				if (arg.startsWith('--db=')) parsed.db = arg.slice('--db='.length);
				else if (arg.startsWith('--backup-dir='))
					parsed.backupDir = arg.slice('--backup-dir='.length);
				else throw new UsageError(`unknown argument: ${arg}`);
		}
	}
	return parsed;
}

/** Newest Drizzle v1 folder (a directory with migration.sql); v1 keys on its name. */
export function latestMigrationFolder(drizzleDir: string): MigrationFolder {
	const folders = readdirSync(drizzleDir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.filter((name) => {
			try {
				readFileSync(path.join(drizzleDir, name, 'migration.sql'));
				return true;
			} catch {
				return false;
			}
		})
		.sort();
	if (folders.length === 0)
		throw new UsageError(`no migration folder with migration.sql under ${drizzleDir}`);
	const name = folders[folders.length - 1];
	const sqlPath = path.join(drizzleDir, name, 'migration.sql');
	const hash = createHash('sha256').update(readFileSync(sqlPath)).digest('hex');
	return { name, sqlPath, hash };
}

/** `drizzle.__drizzle_migrations` must hold exactly the folder that pins the baseline. */
export function ledgerVerdict(
	rows: LedgerRow[],
	baseline: MigrationFolder
): { ok: boolean; reasons: string[] } {
	const reasons: string[] = [];
	if (rows.length !== 1) reasons.push(`ledger rows=${rows.length}, expected 1`);
	const latest = rows[0];
	if (latest) {
		if (latest.name !== baseline.name)
			reasons.push(`latest ledger name "${latest.name ?? '(null)'}" != folder "${baseline.name}"`);
		if (latest.hash !== baseline.hash)
			reasons.push(
				`latest ledger hash ${latest.hash} != sha256(${baseline.name}/migration.sql) ${baseline.hash}`
			);
	}
	return { ok: reasons.length === 0, reasons };
}

export function stampBody(input: {
	db: string;
	baseline: MigrationFolder;
	rows: LedgerRow[];
	verifyExit?: number;
	dumpedAt: string;
}): string {
	const lines = [
		`# ledger stamp — db=${input.db} at=${input.dumpedAt}`,
		`# baseline folder=${input.baseline.name} sha256=${input.baseline.hash}`,
		`# rows=${input.rows.length}` +
			(input.verifyExit === undefined ? '' : ` verify_exit=${input.verifyExit}`),
		'# id|hash|name|created_at'
	];
	for (const row of input.rows)
		lines.push(`${row.id}|${row.hash}|${row.name ?? ''}|${row.created_at ?? ''}`);
	return lines.join('\n') + '\n';
}

function human(bytes: number | null): string {
	if (bytes === null) return 'n/a';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The dry-run script: one line per step, in execution order. */
export function planLines(
	opts: RebuildOptions,
	baseline: MigrationFolder,
	preflight: Preflight,
	dumpFile: string
): string[] {
	const destruct = opts.yes ? 'destroy' : 'would destroy (needs --yes)';
	return [
		`target database: ${opts.db} — ${preflight.exists ? 'exists' : 'absent'}` +
			(preflight.exists
				? `, ${preflight.tableCount ?? '?'} public tables, ${human(preflight.sizeBytes)}`
				: '') +
			(preflight.exists ? `, ${preflight.activeConnections} active connection(s)` : ''),
		`1/5 dump: pg_dump -Fc ${opts.db} -> ${dumpFile}` +
			(preflight.exists && preflight.ledgerRows !== null
				? ` (ledger rows before: ${preflight.ledgerRows})`
				: ''),
		`2/5 ${destruct}: terminate ${preflight.activeConnections} connection(s), drop database "${opts.db}", create it again`,
		`3/5 migrate: drizzle-kit migrate -> baseline ${baseline.name} (sha256 ${baseline.hash.slice(0, 12)}…)`,
		`4/5 stamp: assert drizzle.__drizzle_migrations holds ${baseline.name} + its sha256, write ${path.basename(dumpFile).replace(/\.dump$/, '.ledger.txt')}`,
		`5/5 verify: node scripts/verify-baseline.ts${opts.writeProbes ? ' --write-probes' : ''} (exit code is the gate)`
	];
}

export async function runDryRun(
	opts: RebuildOptions,
	ops: RebuildOps,
	log: (line: string) => void = console.log
): Promise<RebuildResult> {
	const baseline = latestMigrationFolder(opts.drizzleDir);
	const preflight = await ops.preflight();
	const dumpFile = path.join(opts.backupDir, `dev-${stampTimestamp()}.dump`);
	log(`rebuild-dev ${opts.db} — DRY RUN (no dump, no drop, no migrate; pass --yes to execute)`);
	for (const line of planLines(opts, baseline, preflight, dumpFile)) log(`  ${line}`);
	log('  nothing was written.');
	return {
		dryRun: true,
		db: opts.db,
		baseline,
		dumpFile,
		stampFile: ledgerFile(dumpFile),
		preflight
	};
}

export async function executeRebuild(
	opts: RebuildOptions,
	ops: RebuildOps,
	log: (line: string) => void = console.log
): Promise<RebuildResult> {
	// Checked before the first read: a dry-run-only invocation must never
	// reach the dump/drop path, whatever the caller believed.
	assertMayDestroy(opts);
	assertDbName(opts.db);
	const baseline = latestMigrationFolder(opts.drizzleDir);
	const preflight = await ops.preflight();
	const dumpFile = path.join(opts.backupDir, `dev-${stampTimestamp()}.dump`);

	log(`rebuild-dev ${opts.db} — EXECUTE`);
	log(
		`  target: ${opts.db} (${preflight.exists ? `${preflight.tableCount ?? '?'} tables` : 'absent'})`
	);

	log(`  1/5 dump -> ${dumpFile}`);
	const dump = await ops.dump(dumpFile);
	if (!dump.bytes) throw new Error(`dump wrote 0 bytes (${dumpFile}); refusing to drop ${opts.db}`);
	log(`      ${human(dump.bytes ?? 0)} in ${(dump.ms / 1000).toFixed(1)}s`);

	log(`  2/5 destroy: drop + create "${opts.db}"`);
	const destroy = await ops.destroy();
	log(`      done in ${(destroy.ms / 1000).toFixed(1)}s`);

	log('  3/5 migrate: drizzle-kit migrate (new baseline)');
	const migrate = await ops.migrate();
	log(`      exit ${migrate.exitCode ?? 0} in ${(migrate.ms / 1000).toFixed(1)}s`);
	if ((migrate.exitCode ?? 0) !== 0)
		throw new Error(`migrate exited ${migrate.exitCode}; chain stopped`);

	log('  4/5 stamp: ledger vs pinned baseline');
	const rows = await ops.ledger();
	const verdict = ledgerVerdict(rows, baseline);
	const stampFile = ledgerFile(dumpFile);
	const dumpedAt = new Date().toISOString();
	ops.stamp(stampFile, stampBody({ db: opts.db, baseline, rows, dumpedAt }));
	if (!verdict.ok) throw new Error(`ledger stamp mismatch:\n  - ${verdict.reasons.join('\n  - ')}`);
	log(`      ${baseline.name} @ ${baseline.hash.slice(0, 12)}… -> ${stampFile}`);

	log('  5/5 verify-baseline');
	const verify = await ops.verify();
	log(`      exit ${verify.exitCode} in ${(verify.ms / 1000).toFixed(1)}s`);
	// The stamp is the ops record, so the second write carries the gate's exit.
	ops.stamp(
		stampFile,
		stampBody({
			db: opts.db,
			baseline,
			rows,
			verifyExit: verify.exitCode,
			dumpedAt: new Date().toISOString()
		})
	);

	return {
		dryRun: false,
		db: opts.db,
		baseline,
		dumpFile,
		stampFile,
		preflight,
		dump,
		destroy,
		migrate,
		verify
	};
}

export function ledgerFile(dumpFile: string): string {
	return dumpFile.replace(/\.dump$/, '.ledger.txt');
}

/** UTC, filesystem-safe: dev-20261124T031500.dump */
export function stampTimestamp(now: Date = new Date()): string {
	return now
		.toISOString()
		.replace(/\.\d{3}Z$/, '')
		.replace(/[-:]/g, '');
}

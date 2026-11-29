import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
	UsageError,
	assertDbName,
	assertLoopback,
	assertMayDestroy,
	executeRebuild,
	latestMigrationFolder,
	ledgerVerdict,
	parseArgs,
	runDryRun,
	targetUrl
} from './rebuild-dev.ts';
import type { LedgerRow, Preflight, RebuildOps, RebuildOptions } from './rebuild-dev.ts';

const BASE_URL = 'postgres://root:secret@127.0.0.1:5432/local';

function fakeDrizzle(
	folder = '20261123025608_m8_baseline',
	sql = 'create table t (id int);'
): string {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'rebuild-dev-'));
	mkdirSync(path.join(dir, folder));
	writeFileSync(path.join(dir, folder, 'migration.sql'), sql);
	writeFileSync(path.join(dir, folder, 'snapshot.json'), '{}');
	return dir;
}

function options(overrides: Partial<RebuildOptions> = {}): RebuildOptions {
	return {
		db: 'm8_rebuild_probe',
		yes: false,
		backupDir: mkdtempSync(path.join(os.tmpdir(), 'rebuild-out-')),
		drizzleDir: fakeDrizzle(),
		allowRemote: false,
		writeProbes: false,
		baseUrl: BASE_URL,
		...overrides
	};
}

const PREFLIGHT: Preflight = {
	exists: true,
	tableCount: 60,
	sizeBytes: 17 * 1024 * 1024,
	activeConnections: 0,
	ledgerRows: 1
};

/** Every op records its name; unlisted ops fail loudly so dry runs stay honest. */
function spyOps(overrides: Partial<RebuildOps> = {}) {
	const calls: string[] = [];
	const ops: RebuildOps = {
		async preflight() {
			calls.push('preflight');
			return PREFLIGHT;
		},
		async dump() {
			calls.push('dump');
			return { ms: 1200, bytes: 4096, exitCode: 0 };
		},
		async destroy() {
			calls.push('destroy');
			return { ms: 300 };
		},
		async migrate() {
			calls.push('migrate');
			return { ms: 900, exitCode: 0 };
		},
		async ledger() {
			calls.push('ledger');
			return [];
		},
		async verify() {
			calls.push('verify');
			return { ms: 500, exitCode: 0 };
		},
		stamp() {
			calls.push('stamp');
		},
		...overrides
	};
	return { ops, calls };
}

test('dry run never dumps, drops, migrates or verifies', async () => {
	const opts = options({ yes: false });
	const { ops, calls } = spyOps({
		async dump() {
			throw new Error('dry run must not dump');
		},
		async destroy() {
			throw new Error('dry run must not drop');
		},
		async migrate() {
			throw new Error('dry run must not migrate');
		},
		async verify() {
			throw new Error('dry run must not verify');
		},
		stamp() {
			throw new Error('dry run must not stamp');
		}
	});
	const lines: string[] = [];
	const result = await runDryRun(opts, ops, (line) => lines.push(line));

	assert.deepEqual(calls, ['preflight']);
	assert.equal(result.dryRun, true);
	assert.equal(result.db, 'm8_rebuild_probe');
	assert.match(result.dumpFile, /dev-\d{8}T\d{6}\.dump$/);
	assert.equal(result.stampFile, result.dumpFile.replace(/\.dump$/, '.ledger.txt'));
	const printed = lines.join('\n');
	assert.match(printed, /DRY RUN/);
	for (const step of ['1/5 dump', '2/5 would destroy', '3/5 migrate', '4/5 stamp', '5/5 verify'])
		assert.ok(printed.includes(step), `plan is missing "${step}":\n${printed}`);
	assert.match(printed, /nothing was written/);
});

test('execute refuses to destroy without --yes', async () => {
	const { ops, calls } = spyOps();
	await assert.rejects(
		() => executeRebuild(options({ yes: false }), ops),
		(error: unknown) => {
			assert.ok(error instanceof UsageError);
			assert.match((error as Error).message, /--yes/);
			return true;
		}
	);
	assert.deepEqual(calls, [], 'no side effect may run before the confirmation check');
	assert.throws(() => assertMayDestroy({ db: 'local', yes: false }), UsageError);
	assert.doesNotThrow(() => assertMayDestroy({ db: 'local', yes: true }));
});

test('execute runs dump → destroy → migrate → stamp → verify in order', async () => {
	const opts = options({ yes: true });
	const baseline = latestMigrationFolder(opts.drizzleDir);
	let stampedBody = '';
	let stampedFile = '';
	const { ops, calls } = spyOps({
		async ledger(): Promise<LedgerRow[]> {
			calls.push('ledger');
			return [{ id: 1, hash: baseline.hash, name: baseline.name, created_at: 1 }];
		},
		stamp(file, body) {
			calls.push('stamp');
			stampedFile = file;
			stampedBody = body;
		}
	});
	const result = await executeRebuild(opts, ops, () => {});
	assert.deepEqual(calls, [
		'preflight',
		'dump',
		'destroy',
		'migrate',
		'ledger',
		'stamp',
		'verify',
		'stamp'
	]);
	assert.equal(result.dryRun, false);
	assert.equal(result.verify?.exitCode, 0);
	assert.equal(result.baseline.hash, baseline.hash);
	assert.equal(stampedFile, result.stampFile);
	assert.match(stampedBody, new RegExp(`baseline folder=${baseline.name}`));
	assert.match(stampedBody, new RegExp(baseline.hash));
	assert.match(stampedBody, /verify_exit=0/);
});

test('execute stops before the drop when the dump is empty', async () => {
	const { ops, calls } = spyOps({
		async dump() {
			calls.push('dump');
			return { ms: 5, bytes: 0, exitCode: 0 };
		}
	});
	await assert.rejects(() => executeRebuild(options({ yes: true }), ops, () => {}), /0 bytes/);
	assert.deepEqual(calls, ['preflight', 'dump']);
});

test('execute fails the chain when the ledger is not the pinned baseline', async () => {
	const { ops, calls } = spyOps({
		async ledger(): Promise<LedgerRow[]> {
			calls.push('ledger');
			return [{ id: 12, hash: 'f240bab8', name: undefined }];
		}
	});
	await assert.rejects(
		() => executeRebuild(options({ yes: true }), ops, () => {}),
		/ledger stamp mismatch/
	);
	assert.deepEqual(calls, ['preflight', 'dump', 'destroy', 'migrate', 'ledger', 'stamp']);
});

test('parseArgs accepts both --db forms and rejects junk', () => {
	assert.deepEqual(parseArgs([]), {
		yes: false,
		allowRemote: false,
		writeProbes: false,
		help: false
	});
	assert.equal(parseArgs(['--db', 'probe']).db, 'probe');
	assert.equal(parseArgs(['--db=probe']).db, 'probe');
	assert.equal(parseArgs(['--yes']).yes, true);
	assert.equal(parseArgs(['--backup-dir', '/x/y']).backupDir, '/x/y');
	assert.throws(() => parseArgs(['--db']), UsageError);
	assert.throws(() => parseArgs(['--db', '--yes']), UsageError);
	assert.throws(() => parseArgs(['--nope']), UsageError);
});

test('--db validation only accepts plain lowercase identifiers', () => {
	for (const name of ['local', 'local_e2e', 'm8_rebuild_probe', 'a', 'x'.repeat(63)])
		assert.doesNotThrow(() => assertDbName(name), name);
	for (const name of ['', 'Local', '1abc', 'm8-probe', 'm8 probe', 'probe;drop', 'x'.repeat(64)])
		assert.throws(() => assertDbName(name), UsageError, name);
	for (const name of ['postgres', 'template0', 'template1'])
		assert.throws(() => assertDbName(name), UsageError, name);
});

test('targetUrl keeps the server and swaps the database', () => {
	const url = new URL(targetUrl(BASE_URL, 'm8_rebuild_probe'));
	assert.equal(url.hostname, '127.0.0.1');
	assert.equal(url.port, '5432');
	assert.equal(url.username, 'root');
	assert.equal(url.pathname, '/m8_rebuild_probe');
});

test('loopback guard refuses remote servers unless overridden', () => {
	const remote = 'postgres://root:pw@db.example.com:5432/local';
	assert.throws(() => assertLoopback(remote, false), UsageError);
	assert.doesNotThrow(() => assertLoopback(remote, true));
	assert.doesNotThrow(() => assertLoopback(BASE_URL, false));
	assert.doesNotThrow(() => assertLoopback('postgres://root:pw@[::1]:5432/local', false));
});

test('ledgerVerdict requires exactly one row pinning the folder', () => {
	const baseline = latestMigrationFolder(fakeDrizzle());
	const ok = ledgerVerdict([{ id: 1, hash: baseline.hash, name: baseline.name }], baseline);
	assert.deepEqual(ok, { ok: true, reasons: [] });

	const wrongName = ledgerVerdict(
		[{ id: 1, hash: baseline.hash, name: '0000_baseline' }],
		baseline
	);
	assert.equal(wrongName.ok, false);
	assert.match(wrongName.reasons.join('\n'), /latest ledger name/);

	const wrongHash = ledgerVerdict([{ id: 1, hash: 'deadbeef', name: baseline.name }], baseline);
	assert.equal(wrongHash.ok, false);
	assert.match(wrongHash.reasons.join('\n'), /latest ledger hash/);

	const extra = ledgerVerdict(
		[
			{ id: 2, hash: baseline.hash, name: baseline.name },
			{ id: 1, hash: 'old', name: 'old' }
		],
		baseline
	);
	assert.equal(extra.ok, false);
	assert.match(extra.reasons.join('\n'), /ledger rows=2/);
});

test('latestMigrationFolder picks the newest folder and hashes migration.sql', () => {
	const dir = fakeDrizzle('20260101000000_old', 'select 1;');
	mkdirSync(path.join(dir, '20261123025608_m8_baseline'));
	writeFileSync(path.join(dir, '20261123025608_m8_baseline', 'migration.sql'), 'select 2;');
	mkdirSync(path.join(dir, 'notes-only'));
	const folder = latestMigrationFolder(dir);
	assert.equal(folder.name, '20261123025608_m8_baseline');
	assert.match(folder.hash, /^[0-9a-f]{64}$/);
	assert.throws(
		() => latestMigrationFolder(mkdtempSync(path.join(os.tmpdir(), 'empty-'))),
		UsageError
	);
});

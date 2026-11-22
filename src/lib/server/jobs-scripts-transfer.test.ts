import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	createPostgresScriptStore,
	runImportScripts,
	scriptContentHash
} from '../../../scripts/jobs-import-scripts.ts';
import { runExportScripts } from '../../../scripts/jobs-export-scripts.ts';
import type {
	ScriptMeta,
	ScriptStore,
	StoredScript
} from '../../../scripts/jobs-import-scripts.ts';

/**
 * Import/export round trip for the DB-backed job scripts, exercised entirely
 * against an in-memory store and temporary directories: no database and no
 * `$DATA_DIR` are touched. The fixture is the real filesystem layout (three
 * job files plus the scaffold files the user layer must ignore) with one row
 * whose stored hash disagrees with its file - the conflict case.
 */

const ALPHA_CODE = `export default {\n\trun() {\n\t\t// alpha\n\t}\n};\n`;
const BETA_OLD_CODE = `export default {\n\trun() {\n\t\t// beta v1\n\t}\n};\n`;
const BETA_CODE = `export default {\n\trun() {\n\t\t// beta v2\n\t}\n};\n`;
const PRUNE_CODE = `export default {\n\trun() {\n\t\t// registry name with a dot -> jobs-prune.ts\n\t}\n};\n`;

const BUILTIN_HASH = 'a'.repeat(64);
const DISMISSED_HASH = 'b'.repeat(64);
const FORKED_AT = '2026-02-03T04:05:06.000Z';
const PRUNE_FORKED_AT = '2026-01-02T03:04:05.000Z';

function makeRow(name: string, code: string, overrides: Partial<StoredScript> = {}): StoredScript {
	return {
		name,
		code,
		contentHash: scriptContentHash(code),
		builtinHash: null,
		forkedAt: null,
		dismissedHashes: [],
		timeoutMs: null,
		...overrides
	};
}

function cloneRow(row: StoredScript): StoredScript {
	return { ...row, dismissedHashes: [...row.dismissedHashes] };
}

class MemoryStore implements ScriptStore {
	readonly rows = new Map<string, StoredScript>();
	insertCalls = 0;
	replaceCalls = 0;

	constructor(seed: StoredScript[] = []) {
		for (const row of seed) this.rows.set(row.name, cloneRow(row));
	}

	async listMeta(): Promise<ScriptMeta[]> {
		return [...this.rows.values()]
			.sort((left, right) => left.name.localeCompare(right.name))
			.map((row) => ({
				name: row.name,
				contentHash: row.contentHash,
				builtinHash: row.builtinHash,
				forkedAt: row.forkedAt,
				dismissedHashes: [...row.dismissedHashes],
				timeoutMs: row.timeoutMs
			}));
	}

	async listAll(): Promise<StoredScript[]> {
		return [...this.rows.values()]
			.sort((left, right) => left.name.localeCompare(right.name))
			.map(cloneRow);
	}

	async insert(row: StoredScript): Promise<void> {
		this.insertCalls += 1;
		if (this.rows.has(row.name)) throw new Error(`duplicate row for ${row.name}`);
		this.rows.set(row.name, cloneRow(row));
	}

	async replace(row: StoredScript): Promise<void> {
		this.replaceCalls += 1;
		this.rows.set(row.name, cloneRow(row));
	}
}

function fileName(name: string): string {
	return `${name.replaceAll('.', '-')}.ts`;
}

async function writeJobFile(
	dir: string,
	name: string,
	code: string,
	meta?: Record<string, unknown>
): Promise<void> {
	await writeFile(join(dir, fileName(name)), code, 'utf8');
	if (meta !== undefined) {
		const metaDir = join(dir, '.meta');
		await mkdir(metaDir, { recursive: true });
		await writeFile(
			join(metaDir, `${fileName(name).slice(0, -'.ts'.length)}.json`),
			`${JSON.stringify(meta, null, '\t')}\n`,
			'utf8'
		);
	}
}

const noLog = (): void => {};

describe('jobs import/export scripts', () => {
	let dir: string;
	let jobs: string;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'wl-jobs-transfer-'));
		jobs = join(dir, 'jobs');
		await mkdir(jobs, { recursive: true });
	});

	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	/** Three scripts + the scaffold entries the user layer ignores. */
	async function writeFixture(): Promise<void> {
		await writeJobFile(jobs, 'alpha', ALPHA_CODE);
		await writeJobFile(jobs, 'beta', BETA_CODE, {
			builtin_hash: BUILTIN_HASH,
			forked_at: FORKED_AT,
			dismissed_hashes: [DISMISSED_HASH],
			timeout_ms: 90_000
		});
		await writeJobFile(jobs, 'jobs.prune', PRUNE_CODE, {
			forked_at: PRUNE_FORKED_AT
		});
		await writeJobFile(jobs, '_sdk.runtime', 'export {};\n');
		await writeJobFile(jobs, 'new', 'export default {};\n');
	}

	function seedStore(): MemoryStore {
		return new MemoryStore([makeRow('alpha', ALPHA_CODE), makeRow('beta', BETA_OLD_CODE)]);
	}

	it('dry-run reports inserts, conflicts and unchanged without writing', async () => {
		await writeFixture();
		const store = seedStore();

		const report = await runImportScripts({
			dir: jobs,
			apply: false,
			force: false,
			store,
			log: noLog
		});

		expect(report.scanned).toBe(3);
		expect(report.inserts).toEqual(['jobs.prune']);
		expect(report.replaces).toEqual([]);
		expect(report.unchanged).toEqual(['alpha']);
		expect(report.conflicts).toHaveLength(1);
		expect(report.conflicts[0]).toMatchObject({
			name: 'beta',
			dbHash: scriptContentHash(BETA_OLD_CODE),
			fileHash: scriptContentHash(BETA_CODE)
		});
		expect(report.ok).toBe(false);
		expect(report.applied).toBe(false);
		expect(store.rows.has('jobs.prune')).toBe(false);
		expect(store.rows.get('beta')?.code).toBe(BETA_OLD_CODE);
		expect(store.insertCalls + store.replaceCalls).toBe(0);
	});

	it('aborts a conflicting import before writing any row', async () => {
		await writeFixture();
		const store = seedStore();

		const report = await runImportScripts({
			dir: jobs,
			apply: true,
			force: false,
			store,
			log: noLog
		});

		expect(report.ok).toBe(false);
		expect(report.applied).toBe(false);
		expect(store.rows.has('jobs.prune')).toBe(false);
		expect(store.rows.get('beta')?.code).toBe(BETA_OLD_CODE);
		expect(store.insertCalls + store.replaceCalls).toBe(0);
	});

	it('--force overwrites only the conflicting row, then reruns with zero changes', async () => {
		await writeFixture();
		const store = seedStore();

		const first = await runImportScripts({
			dir: jobs,
			apply: true,
			force: true,
			store,
			log: noLog
		});

		expect(first.ok).toBe(true);
		expect(first.applied).toBe(true);
		expect(first.inserts).toEqual(['jobs.prune']);
		expect(first.replaces).toEqual(['beta']);
		expect(first.conflicts).toEqual([]);

		const beta = store.rows.get('beta');
		expect(beta?.code).toBe(BETA_CODE);
		expect(beta?.contentHash).toBe(scriptContentHash(BETA_CODE));
		expect(beta?.builtinHash).toBe(BUILTIN_HASH);
		expect(beta?.forkedAt).toBe(FORKED_AT);
		expect(beta?.dismissedHashes).toEqual([DISMISSED_HASH]);
		expect(beta?.timeoutMs).toBe(90_000);

		const prune = store.rows.get('jobs.prune');
		expect(prune?.code).toBe(PRUNE_CODE);
		expect(prune?.forkedAt).toBe(PRUNE_FORKED_AT);

		const insertsAfterFirst = store.insertCalls;
		const replacesAfterFirst = store.replaceCalls;
		const second = await runImportScripts({
			dir: jobs,
			apply: true,
			force: true,
			store,
			log: noLog
		});

		expect(second.ok).toBe(true);
		expect(second.applied).toBe(false);
		expect(second.inserts).toEqual([]);
		expect(second.replaces).toEqual([]);
		expect(second.unchanged).toEqual(['alpha', 'beta', 'jobs.prune']);
		expect(store.insertCalls).toBe(insertsAfterFirst);
		expect(store.replaceCalls).toBe(replacesAfterFirst);
	});

	it('rejects a sidecar the database would refuse', async () => {
		await writeJobFile(jobs, 'alpha', ALPHA_CODE, { builtin_hash: 'not-a-hash' });
		const store = new MemoryStore();

		const report = await runImportScripts({
			dir: jobs,
			apply: true,
			force: false,
			store,
			log: noLog
		});

		expect(report.ok).toBe(false);
		expect(report.errors[0]).toContain('builtin_hash');
		expect(report.applied).toBe(false);
		expect(store.insertCalls).toBe(0);
	});

	it('exports the DB layout and re-imports with identical hashes and metadata', async () => {
		const source = new MemoryStore([
			makeRow('alpha', ALPHA_CODE, { timeoutMs: 60_000 }),
			makeRow('beta', BETA_CODE, {
				builtinHash: BUILTIN_HASH,
				forkedAt: FORKED_AT,
				dismissedHashes: [DISMISSED_HASH],
				timeoutMs: 120_000
			}),
			makeRow('jobs.prune', PRUNE_CODE, { forkedAt: PRUNE_FORKED_AT })
		]);
		const out = join(dir, 'export');

		const exported = await runExportScripts({
			out,
			apply: true,
			force: false,
			store: source,
			log: noLog
		});

		expect(exported.ok).toBe(true);
		expect(exported.applied).toBe(true);
		expect(exported.verified).toBe(3);
		expect(exported.written).toEqual(['alpha', 'beta', 'jobs.prune']);
		expect(exported.unchanged).toEqual([]);
		expect(exported.conflicts).toEqual([]);

		expect(await readFile(join(out, 'jobs-prune.ts'), 'utf8')).toBe(PRUNE_CODE);
		expect(JSON.parse(await readFile(join(out, '.meta', 'beta.json'), 'utf8'))).toEqual({
			builtin_hash: BUILTIN_HASH,
			forked_at: FORKED_AT,
			dismissed_hashes: [DISMISSED_HASH],
			timeout_ms: 120_000
		});

		const target = new MemoryStore();
		const imported = await runImportScripts({
			dir: out,
			apply: true,
			force: false,
			store: target,
			log: noLog
		});

		expect(imported.ok).toBe(true);
		expect(imported.conflicts).toEqual([]);
		expect(imported.inserts).toEqual(['alpha', 'beta', 'jobs.prune']);

		for (const original of await source.listAll()) {
			const copy = target.rows.get(original.name);
			expect(copy, original.name).toBeDefined();
			expect(copy?.code).toBe(original.code);
			expect(copy?.contentHash).toBe(original.contentHash);
			expect(copy?.builtinHash).toBe(original.builtinHash);
			expect(copy?.forkedAt).toBe(original.forkedAt);
			expect(copy?.dismissedHashes).toEqual(original.dismissedHashes);
			expect(copy?.timeoutMs).toBe(original.timeoutMs);
		}

		const secondExport = await runExportScripts({
			out,
			apply: true,
			force: false,
			store: source,
			log: noLog
		});
		expect(secondExport.ok).toBe(true);
		expect(secondExport.applied).toBe(false);
		expect(secondExport.written).toEqual([]);
		expect(secondExport.unchanged).toEqual(['alpha', 'beta', 'jobs.prune']);
	});

	it('refuses to export a row whose content_hash does not match its code', async () => {
		const out = join(dir, 'export');
		const store = new MemoryStore([makeRow('alpha', ALPHA_CODE, { contentHash: '0'.repeat(64) })]);

		const report = await runExportScripts({
			out,
			apply: true,
			force: true,
			store,
			log: noLog
		});

		expect(report.ok).toBe(false);
		expect(report.applied).toBe(false);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]).toContain('alpha');
		expect(report.errors[0]).toContain('content_hash');
		expect(existsSync(out)).toBe(false);
	});

	it('does not overwrite a differing target file without --force', async () => {
		const out = join(dir, 'export');
		await mkdir(out, { recursive: true });
		await writeFile(join(out, 'alpha.ts'), '// stale fallback copy\n', 'utf8');
		const store = new MemoryStore([makeRow('alpha', ALPHA_CODE)]);

		const blocked = await runExportScripts({
			out,
			apply: true,
			force: false,
			store,
			log: noLog
		});

		expect(blocked.ok).toBe(false);
		expect(blocked.applied).toBe(false);
		expect(blocked.conflicts).toHaveLength(1);
		expect(blocked.conflicts[0]).toMatchObject({
			name: 'alpha',
			dbHash: scriptContentHash(ALPHA_CODE)
		});
		expect(await readFile(join(out, 'alpha.ts'), 'utf8')).toBe('// stale fallback copy\n');

		const forced = await runExportScripts({
			out,
			apply: true,
			force: true,
			store,
			log: noLog
		});

		expect(forced.ok).toBe(true);
		expect(forced.written).toEqual(['alpha']);
		expect(await readFile(join(out, 'alpha.ts'), 'utf8')).toBe(ALPHA_CODE);
		expect(JSON.parse(await readFile(join(out, '.meta', 'alpha.json'), 'utf8'))).toEqual({});
	});

	it('dry-run export writes nothing', async () => {
		const out = join(dir, 'export');
		const store = new MemoryStore([makeRow('alpha', ALPHA_CODE)]);

		const report = await runExportScripts({
			out,
			apply: false,
			force: false,
			store,
			log: noLog
		});

		expect(report.ok).toBe(true);
		expect(report.applied).toBe(false);
		expect(report.written).toEqual(['alpha']);
		expect(existsSync(out)).toBe(false);
	});
});

/**
 * Regression found by the stop-write drill: postgres.js serializes a
 * jsonb parameter itself, so handing it `JSON.stringify(...)` sent a JSON
 * *string* (`"[]"`) and every first insert tripped
 * `job_scripts_dismissed_shape_check`. The store must pass the value through.
 */
describe('postgres script store parameter encoding', () => {
	it('passes dismissedHashes as the raw array, not as a JSON string', async () => {
		const calls: unknown[][] = [];
		const fakeSql = ((_strings: TemplateStringsArray, ...values: unknown[]) => {
			calls.push(values);
			return Promise.resolve([{ name: 'probe' }]);
		}) as unknown as Parameters<typeof createPostgresScriptStore>[0];
		const store = createPostgresScriptStore(fakeSql);

		await store.insert(makeRow('probe', ALPHA_CODE, { dismissedHashes: [DISMISSED_HASH] }));

		expect(Array.isArray(calls[0]?.[5])).toBe(true);
		expect(calls[0]?.[5]).toEqual([DISMISSED_HASH]);
	});
});

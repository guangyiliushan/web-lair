import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { repoRoot } from './data-dir';
import { JOBS } from './registry';
import { createJobScriptsSource, parseJobScriptsSourceMode } from './script-source';
import { jobScriptContentHash } from './script-loader';
import type { JobScriptsFsSource, JobScriptsSourceMode, SaveScriptOutcome } from './script-source';
import type { JobScriptRecord, JobScriptSummary, JobScriptsStore } from './job-scripts';
import type { ScriptBundle, ScriptInfo } from './job-scripts-fs';
import type { JobDefinition } from './registry';

/**
 * Script-source facade tests. The store, the materializing loader and
 * the FS layer are all injected fakes, so each test asserts which side was
 * read/written - the three `JOBS_SCRIPTS_SOURCE` modes are behavioural
 * contracts here, not configuration strings.
 */

const USER_JOB = 'user-task';

const USER_DEFINITION: JobDefinition = {
	name: USER_JOB,
	description: 'User job (no built-in baseline in the repository registry).',
	manual: true,
	scheduleHint: null,
	timeoutMs: 300_000
};

interface RowSeed {
	name: string;
	code?: string;
	contentHash?: string;
	builtinHash?: string | null;
	dismissedHashes?: string[];
	timeoutMs?: number | null;
}

function makeRow(seed: RowSeed): JobScriptRecord {
	const code = seed.code ?? `// ${seed.name}\nexport default { run() {} };\n`;
	return {
		name: seed.name,
		code,
		contentHash: seed.contentHash ?? jobScriptContentHash(code),
		builtinHash: seed.builtinHash ?? null,
		forkedAt: null,
		dismissedHashes: seed.dismissedHashes ?? [],
		timeoutMs: seed.timeoutMs ?? null,
		createdAt: new Date('2026-01-01T00:00:00Z'),
		updatedAt: new Date('2026-01-02T00:00:00Z')
	};
}

/** In-memory `job_scripts` repository: every method is a spy. */
function fakeStore(seeds: RowSeed[] = []) {
	const rows = new Map(seeds.map((seed) => [seed.name, makeRow(seed)]));
	const list = vi.fn(async (): Promise<JobScriptSummary[]> =>
		[...rows.values()].map((row) => ({
			name: row.name,
			contentHash: row.contentHash,
			builtinHash: row.builtinHash,
			forkedAt: row.forkedAt,
			dismissedHashes: row.dismissedHashes,
			timeoutMs: row.timeoutMs,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt
		}))
	);
	const get = vi.fn(async (name: string) => rows.get(name) ?? null);
	const save = vi.fn(async (_name: string, code: string): Promise<SaveScriptOutcome> => ({
		kind: 'saved',
		hash: jobScriptContentHash(code),
		created: true,
		forked: false
	}));
	const revertToBuiltin = vi.fn(async () => ({ kind: 'reverted' as const }));
	const remove = vi.fn(async () => ({
		kind: 'deleted' as const,
		schedulesRemoved: 0,
		queuedRemoved: 0,
		runningFinalized: 0
	}));
	const dismissHash = vi.fn(async (_name: string, hash: string) => ({
		kind: 'dismissed' as const,
		dismissed: [hash]
	}));
	const store: JobScriptsStore = {
		list,
		get,
		save: save as unknown as JobScriptsStore['save'],
		revertToBuiltin,
		delete: remove,
		dismissHash
	};
	return { store, rows, list, get, save, revertToBuiltin, delete: remove, dismissHash };
}

/** FS layer double: only the names listed in `files` exist on disk. */
function fakeFs(
	config: {
		files?: string[];
		hashes?: Record<string, string>;
		fsList?: ScriptInfo[];
		bundles?: Record<string, ScriptBundle | null>;
		definitions?: Record<string, JobDefinition | null>;
	} = {}
) {
	const files = new Set(config.files ?? []);
	const resolve = vi.fn(async (name: string): Promise<JobDefinition | null> => {
		const explicit = config.definitions?.[name];
		if (explicit !== undefined) return explicit;
		if (files.has(name)) return name === USER_JOB ? USER_DEFINITION : (JOBS[name] ?? null);
		return Object.hasOwn(JOBS, name) ? JOBS[name] : null;
	});
	const exists = vi.fn(async (name: string) => files.has(name));
	const readUserHash = vi.fn(async (name: string) => config.hashes?.[name] ?? null);
	const list = vi.fn(async () => config.fsList ?? []);
	const get = vi.fn(async (name: string) => config.bundles?.[name] ?? null);
	const load = vi.fn(async (name: string) => ({
		run: async () => {},
		sourceHash: `fs:${name}`
	}));
	const remove = vi.fn(async () => {});
	const source: JobScriptsFsSource = { resolve, exists, readUserHash, list, get, load, remove };
	return { source, resolve, exists, readUserHash, list, get, load, remove };
}

function makeSource(options: {
	mode?: JobScriptsSourceMode | string;
	reason?: string;
	store: JobScriptsStore;
	fs: JobScriptsFsSource;
}) {
	const logs: string[] = [];
	const loadModule = vi.fn(async (row: { name: string; code: string; contentHash: string }) => ({
		run: async () => {},
		sourceHash: row.contentHash
	}));
	const source = createJobScriptsSource({
		dataDir: '/tmp/data',
		log: (line) => logs.push(line),
		moduleLoader: { load: loadModule },
		...options
	});
	return { source, logs, loadModule };
}

/** sha256 of the shipped builtin file the admin surface compares against. */
async function builtinHash(name: string): Promise<string> {
	const bytes = await readFile(
		join(repoRoot, 'src', 'lib', 'server', 'jobs', 'builtin', `${name.replaceAll('.', '-')}.ts`)
	);
	return jobScriptContentHash(bytes.toString('utf8'));
}

describe('parseJobScriptsSourceMode', () => {
	it('defaults to auto and accepts the three documented values', () => {
		expect(parseJobScriptsSourceMode(undefined)).toBe('auto');
		expect(parseJobScriptsSourceMode(null)).toBe('auto');
		expect(parseJobScriptsSourceMode('')).toBe('auto');
		expect(parseJobScriptsSourceMode('  AUTO ')).toBe('auto');
		expect(parseJobScriptsSourceMode(' db ')).toBe('db');
		expect(parseJobScriptsSourceMode('fs')).toBe('fs');
	});

	it('rejects an unknown value instead of silently falling back', () => {
		// A typo must never re-enable the FS fallback.
		expect(() => parseJobScriptsSourceMode('dbb')).toThrow(/JOBS_SCRIPTS_SOURCE/);
	});
});

describe('auto mode', () => {
	it('reads the DB row and never touches the FS layer', async () => {
		const store = fakeStore([{ name: 'jobs.prune', timeoutMs: 42_000 }]);
		const fs = fakeFs({ files: ['jobs.prune'] });
		const { source, logs, loadModule } = makeSource({
			mode: 'auto',
			store: store.store,
			fs: fs.source
		});

		const definition = await source.resolve('jobs.prune');
		expect(definition?.timeoutMs).toBe(42_000);
		await source.load('jobs.prune');
		expect(loadModule).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'jobs.prune',
				contentHash: store.rows.get('jobs.prune')?.contentHash
			})
		);
		expect(fs.resolve).not.toHaveBeenCalled();
		expect(fs.exists).not.toHaveBeenCalled();
		expect(fs.readUserHash).not.toHaveBeenCalled();
		expect(fs.load).not.toHaveBeenCalled();
		expect(fs.list).not.toHaveBeenCalled();
		expect(logs).toEqual([]);
	});

	it('serves the editor bundle from the DB row without reading FS', async () => {
		const store = fakeStore([{ name: 'jobs.prune' }]);
		const fs = fakeFs({ files: ['jobs.prune'] });
		const { source, logs } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		const bundle = await source.get('jobs.prune');
		expect(bundle?.user?.hash).toBe(store.rows.get('jobs.prune')?.contentHash);
		expect(bundle?.builtin?.hash).toBe(await builtinHash('jobs.prune'));
		expect(bundle?.info).toMatchObject({ source: 'user', forked: true });
		expect(fs.get).not.toHaveBeenCalled();
		expect(logs).toEqual([]);
	});

	it('falls back to an unimported FS script and logs jobs.source=fs once', async () => {
		const store = fakeStore();
		const fs = fakeFs({ files: [USER_JOB] });
		const { source, logs } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		const definition = await source.resolve(USER_JOB);
		expect(definition?.name).toBe(USER_JOB);
		// A second resolve in the same facade must not repeat the line: one
		// tick would otherwise log every schedule it checks.
		await source.resolve(USER_JOB);
		const loaded = await source.load(USER_JOB);

		expect(loaded.sourceHash).toBe(`fs:${USER_JOB}`);
		expect(fs.load).toHaveBeenCalledWith(USER_JOB);
		expect(logs).toEqual([`jobs.source=fs reason=fallback name=${USER_JOB}`]);
	});

	it('keeps shipped builtins working and does not call them a fallback', async () => {
		const store = fakeStore();
		const fs = fakeFs();
		const { source, logs } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		const definition = await source.resolve('jobs.prune');
		expect(definition?.name).toBe('jobs.prune');
		expect(logs).toEqual([]);
	});

	it('returns null for a name with neither a row, an FS file nor a builtin', async () => {
		const store = fakeStore();
		const fs = fakeFs();
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		await expect(source.resolve('ghost-job')).resolves.toBeNull();
	});

	it('does not fall back when the DB read itself fails', async () => {
		const store = fakeStore();
		store.list.mockRejectedValueOnce(new Error('db down'));
		const fs = fakeFs({ files: [USER_JOB] });
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		// A broken table is an outage, not "no row": silently running the FS
		// copy would hide a dead database.
		await expect(source.resolve(USER_JOB)).rejects.toThrow('db down');
		expect(fs.resolve).not.toHaveBeenCalled();
	});

	it('removes the FS file after a DB delete so the script cannot reappear', async () => {
		const store = fakeStore([{ name: USER_JOB }]);
		const fs = fakeFs({ files: [USER_JOB] });
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		const result = await source.delete({ name: USER_JOB, actorId: null });

		expect(result.kind).toBe('deleted');
		expect(fs.remove).toHaveBeenCalledWith(USER_JOB);
	});

	it('removes the FS file after revert so the builtin runs again', async () => {
		const store = fakeStore([{ name: 'jobs.prune' }]);
		const fs = fakeFs({ files: ['jobs.prune'] });
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		const result = await source.revertToBuiltin({ name: 'jobs.prune', actorId: null });

		expect(result.kind).toBe('reverted');
		expect(fs.remove).toHaveBeenCalledWith('jobs.prune');
	});

	it('honours the reason override used by the rollback drill', async () => {
		const store = fakeStore();
		const fs = fakeFs({ files: [USER_JOB] });
		const { source, logs } = makeSource({
			mode: 'auto',
			reason: 'drill',
			store: store.store,
			fs: fs.source
		});

		await source.resolve(USER_JOB);
		expect(logs).toEqual([`jobs.source=fs reason=drill name=${USER_JOB}`]);
	});
});

describe('db mode', () => {
	it('treats a name without a row as absent and never reads the FS layer', async () => {
		const store = fakeStore();
		const fs = fakeFs({ files: [USER_JOB] });
		const { source, logs } = makeSource({ mode: 'db', store: store.store, fs: fs.source });

		await expect(source.resolve(USER_JOB)).resolves.toBeNull();
		await expect(source.load(USER_JOB)).rejects.toThrow(/has no script row/);
		// db mode still lists the shipped builtins (repository code), just no
		// FS-backed user script.
		const names = (await source.list()).map((info) => info.name);
		expect(names).toContain('jobs.prune');
		expect(names).not.toContain(USER_JOB);
		expect(fs.resolve).not.toHaveBeenCalled();
		expect(fs.exists).not.toHaveBeenCalled();
		expect(fs.list).not.toHaveBeenCalled();
		expect(fs.load).not.toHaveBeenCalled();
		expect(logs).toEqual([]);
	});

	it('ignores an FS fork of a builtin at resolve time', async () => {
		const store = fakeStore();
		const fs = fakeFs({ files: ['jobs.prune'] });
		const { source } = makeSource({ mode: 'db', store: store.store, fs: fs.source });

		const definition = await source.resolve('jobs.prune');
		// The shipped metadata, not the FS sidecar/file.
		expect(definition).toEqual(JOBS['jobs.prune']);
		expect(fs.resolve).not.toHaveBeenCalled();
		expect(fs.exists).not.toHaveBeenCalled();
		expect(fs.load).not.toHaveBeenCalled();
	});

	it('lists DB rows plus shipped builtins without listing the FS user layer', async () => {
		const store = fakeStore([{ name: 'jobs.prune' }]);
		const fs = fakeFs({ fsList: [{ name: 'stale-fs-job' } as ScriptInfo] });
		const { source } = makeSource({ mode: 'db', store: store.store, fs: fs.source });

		const names = (await source.list()).map((info) => info.name);
		expect(names).toContain('jobs.prune');
		expect(names).toContain('system.resources');
		expect(names).not.toContain('stale-fs-job');
		expect(fs.list).not.toHaveBeenCalled();
	});
});

describe('fs mode', () => {
	it('ignores the DB rows and logs the forced source', async () => {
		const store = fakeStore([{ name: 'jobs.prune', timeoutMs: 42_000 }]);
		const fs = fakeFs({ files: ['jobs.prune'] });
		const { source, logs } = makeSource({ mode: 'fs', store: store.store, fs: fs.source });

		const definition = await source.resolve('jobs.prune');
		expect(definition?.timeoutMs).toBe(JOBS['jobs.prune'].timeoutMs);
		expect(store.list).not.toHaveBeenCalled();
		expect(store.get).not.toHaveBeenCalled();
		expect(logs).toEqual(['jobs.source=fs reason=forced name=jobs.prune']);
	});

	it('refuses every write without writing to the DB', async () => {
		const store = fakeStore([{ name: 'jobs.prune' }]);
		const fs = fakeFs({ files: ['jobs.prune'] });
		const { source, logs } = makeSource({ mode: 'fs', store: store.store, fs: fs.source });
		const code = 'export default { run() {} };\n';

		const saved = await source.save({
			name: 'jobs.prune',
			code,
			baseHash: null,
			actorId: null
		});
		expect(saved.kind).toBe('read-only');
		await expect(source.revertToBuiltin({ name: 'jobs.prune', actorId: null })).resolves.toEqual({
			kind: 'not-forked'
		});
		await expect(source.delete({ name: USER_JOB, actorId: null })).resolves.toEqual({
			kind: 'not-user-job'
		});
		await expect(source.dismissBuiltinUpdate({ name: 'jobs.prune' })).resolves.toEqual({
			kind: 'not-forked'
		});

		expect(store.save).not.toHaveBeenCalled();
		expect(store.revertToBuiltin).not.toHaveBeenCalled();
		expect(store.delete).not.toHaveBeenCalled();
		expect(store.dismissHash).not.toHaveBeenCalled();
		expect(logs).toEqual([]);
	});
});

describe('writes', () => {
	it('creates a row when the editor had no script', async () => {
		const store = fakeStore();
		const fs = fakeFs();
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		const result = await source.save({ name: USER_JOB, code: 'x', baseHash: null, actorId: 'a1' });
		expect(result.kind).toBe('saved');
		expect(store.save).toHaveBeenCalledWith(USER_JOB, 'x', { expectedHash: null, actorId: 'a1' });
	});

	it('adopts an FS-served script on first save (token -> expect no row)', async () => {
		const store = fakeStore();
		const fs = fakeFs({ files: [USER_JOB], hashes: { [USER_JOB]: 'f'.repeat(64) } });
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		const result = await source.save({
			name: USER_JOB,
			code: 'x',
			baseHash: 'f'.repeat(64),
			actorId: null
		});
		expect(result.kind).toBe('saved');
		expect(fs.readUserHash).toHaveBeenCalledWith(USER_JOB);
		expect(store.save).toHaveBeenCalledWith(USER_JOB, 'x', { expectedHash: null, actorId: null });
	});

	it('rejects a stale FS token instead of importing older bytes', async () => {
		const store = fakeStore();
		const fs = fakeFs({ files: [USER_JOB], hashes: { [USER_JOB]: 'a'.repeat(64) } });
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		const result = await source.save({
			name: USER_JOB,
			code: 'x',
			baseHash: 'b'.repeat(64),
			actorId: null
		});
		expect(result).toEqual({ kind: 'conflict', currentHash: null });
		expect(store.save).not.toHaveBeenCalled();
	});

	it('passes the DB hash through as the optimistic lock', async () => {
		const store = fakeStore([{ name: USER_JOB }]);
		const hash = store.rows.get(USER_JOB)?.contentHash;
		const fs = fakeFs();
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		await source.save({ name: USER_JOB, code: 'x', baseHash: hash ?? '', actorId: null });
		expect(store.save).toHaveBeenCalledWith(USER_JOB, 'x', { expectedHash: hash, actorId: null });
		// No FS probe on the DB path.
		expect(fs.readUserHash).not.toHaveBeenCalled();
	});

	it('maps the store conflict and gate failures through unchanged', async () => {
		const store = fakeStore([{ name: USER_JOB }]);
		store.save.mockResolvedValueOnce({ kind: 'conflict', currentHash: 'c0ffee' });
		const fs = fakeFs();
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });
		await expect(
			source.save({ name: USER_JOB, code: 'x', baseHash: null, actorId: null })
		).resolves.toEqual({ kind: 'conflict', currentHash: 'c0ffee' });

		store.save.mockResolvedValueOnce({
			kind: 'invalid',
			errors: [{ source: 'typescript', line: 1, column: 2, message: 'nope' }]
		});
		await expect(
			source.save({ name: USER_JOB, code: 'x', baseHash: null, actorId: null })
		).resolves.toMatchObject({ kind: 'invalid' });
	});

	it('dismisses the shipped hash that replaced the fork baseline', async () => {
		const current = await builtinHash('jobs.prune');
		const store = fakeStore([{ name: 'jobs.prune', builtinHash: '0'.repeat(64) }]);
		const fs = fakeFs();
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		const result = await source.dismissBuiltinUpdate({ name: 'jobs.prune' });
		expect(result).toEqual({ kind: 'dismissed', dismissed: [current] });
		expect(store.dismissHash).toHaveBeenCalledWith('jobs.prune', current, { actorId: null });
	});

	it('answers no-update when the fork baseline is current, and not-forked without a row', async () => {
		const current = await builtinHash('jobs.prune');
		const store = fakeStore([{ name: 'jobs.prune', builtinHash: current }]);
		const fs = fakeFs();
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		await expect(source.dismissBuiltinUpdate({ name: 'jobs.prune' })).resolves.toEqual({
			kind: 'no-update'
		});
		await expect(source.dismissBuiltinUpdate({ name: 'system.resources' })).resolves.toEqual({
			kind: 'not-forked'
		});
		expect(store.dismissHash).not.toHaveBeenCalled();
	});
});

describe('listing', () => {
	it('merges DB rows over FS info and keeps FS-only scripts', async () => {
		const store = fakeStore([{ name: 'jobs.prune', contentHash: '1'.repeat(64) }]);
		const fsInfo: ScriptInfo = {
			name: 'jobs.prune',
			source: 'builtin',
			forked: false,
			hasBuiltin: true,
			description: 'stale',
			manual: true,
			scheduleHint: null,
			timeoutMs: 1,
			sourceHash: '2'.repeat(64),
			builtinHash: '3'.repeat(64),
			hasUpdate: false,
			dismissed: false
		};
		const fsUser: ScriptInfo = {
			...fsInfo,
			name: USER_JOB,
			source: 'user',
			hasBuiltin: false,
			forked: false,
			description: USER_DEFINITION.description,
			sourceHash: '4'.repeat(64),
			builtinHash: null
		};
		const fsSystem: ScriptInfo = {
			...fsInfo,
			name: 'system.resources',
			description: 'shipped builtin',
			sourceHash: '5'.repeat(64),
			builtinHash: '5'.repeat(64)
		};
		const fs = fakeFs({ files: [USER_JOB], fsList: [fsInfo, fsSystem, fsUser] });
		const { source } = makeSource({ mode: 'auto', store: store.store, fs: fs.source });

		const infos = await source.list();
		const byName = new Map(infos.map((info) => [info.name, info]));
		expect(byName.get('jobs.prune')).toMatchObject({
			source: 'user',
			forked: true,
			sourceHash: '1'.repeat(64)
		});
		expect(byName.get(USER_JOB)).toMatchObject({ source: 'user', sourceHash: '4'.repeat(64) });
		expect(byName.get('system.resources')).toMatchObject({ source: 'builtin' });
	});

	it('returns the FS listing verbatim in fs mode', async () => {
		const store = fakeStore();
		const fsList = [{ name: 'only-fs', source: 'user' } as ScriptInfo];
		const fs = fakeFs({ fsList });
		const { source } = makeSource({ mode: 'fs', store: store.store, fs: fs.source });

		await expect(source.list()).resolves.toEqual(fsList);
	});
});

describe('configuration', () => {
	it('rejects auto/db without a store and accepts fs without one', () => {
		expect(() => createJobScriptsSource({ mode: 'auto', dataDir: '/data' })).toThrow(
			/needs a database/
		);
		expect(() => createJobScriptsSource({ mode: 'db', dataDir: '/data' })).toThrow(
			/needs a database/
		);
		expect(() => createJobScriptsSource({ mode: 'fs', dataDir: '/data' })).not.toThrow();
	});

	it('rejects a malformed reason token', () => {
		expect(() =>
			createJobScriptsSource({ mode: 'fs', dataDir: '/data', reason: 'Not A Token' })
		).toThrow(/JOBS_SCRIPTS_SOURCE_REASON/);
	});
});

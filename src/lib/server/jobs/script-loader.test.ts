import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	cleanupStaleProcessDirs,
	createScriptLoader,
	defaultScriptRoot,
	JobScriptIntegrityError,
	jobScriptContentHash,
	scriptFallbackRoot
} from './script-loader';
import type { ImportModule, JobScriptRow } from './script-loader';

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

let tempDirs: string[] = [];

afterEach(async () => {
	vi.restoreAllMocks();
	await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
	tempDirs = [];
});

async function tempRoot(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'wl-jobs-script-'));
	tempDirs.push(dir);
	return dir;
}

function hashOf(code: string): string {
	return createHash('sha256').update(code, 'utf8').digest('hex');
}

function scriptRow(name: string, code: string, contentHash = hashOf(code)): JobScriptRow {
	return { name, code, contentHash };
}

interface RecordingImporter {
	importer: ImportModule;
	calls: string[];
}

/** Fake module loader: never touches Vite/Node for the behavior tests. */
function recordingImporter(
	moduleFor: (url: string) => unknown = () => ({ default: { run: () => 'ran' } })
): RecordingImporter {
	const calls: string[] = [];
	return {
		calls,
		importer: async (url) => {
			calls.push(url);
			return moduleFor(url);
		}
	};
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

async function fileNames(dir: string): Promise<string[]> {
	return (await readdir(dir)).sort();
}

describe('root resolution helpers', () => {
	it('defaults to <tmp>/web-lair-jobs and <dataDir>/cache/jobs', () => {
		expect(defaultScriptRoot('/tmp/x')).toBe(join('/tmp/x', 'web-lair-jobs'));
		expect(scriptFallbackRoot('/var/lib/lair')).toBe(join('/var/lib/lair', 'cache', 'jobs'));
	});

	it('hashes the UTF-8 source bytes in lowercase hex', () => {
		const code = '// 你好\nexport default { run() {} };\n';
		expect(jobScriptContentHash(code)).toBe(hashOf(code));
		expect(jobScriptContentHash(code)).toMatch(/^[0-9a-f]{64}$/);
	});
});

describe('createScriptLoader: materialization', () => {
	it('materializes the four-file scaffold and imports the module file', async () => {
		const root = await tempRoot();
		const { importer, calls } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer
		});
		const code =
			"import { type JobContext } from '#jobs-sdk';\nexport default { run() { return 'ü'; } };\n";
		const row = scriptRow('demo-task', code);

		const job = await loader.load(row);
		expect(job.sourceHash).toBe(row.contentHash);
		expect(await job.run({} as never)).toBe('ran');
		expect(calls).toEqual([pathToFileURL(job.modulePath).href]);

		expect(job.directory).toBe(join(root, String(process.pid), row.contentHash));
		expect(job.modulePath).toBe(join(job.directory, 'demo-task.ts'));
		expect(await fileNames(job.directory)).toEqual([
			'_sdk.d.ts',
			'_sdk.runtime.ts',
			'demo-task.ts',
			'package.json'
		]);

		const pkg = JSON.parse(await readFile(join(job.directory, 'package.json'), 'utf8'));
		expect(pkg).toEqual({
			type: 'module',
			imports: {
				'#jobs-sdk': { types: './_sdk.d.ts', default: './_sdk.runtime.ts' }
			}
		});
		expect(await readFile(job.modulePath, 'utf8')).toBe(code);
		expect(await readFile(join(job.directory, '_sdk.d.ts'), 'utf8')).toBe(
			await readFile(join(repoRoot, 'src', 'lib', 'server', 'jobs', 'sdk-facade.d.ts'), 'utf8')
		);
		const runtime = await readFile(join(job.directory, '_sdk.runtime.ts'), 'utf8');
		expect(runtime).toContain('export * from');
		expect(runtime).toContain('jobs-sdk.ts');
	});

	it('rejects a row whose code does not match content_hash before writing anything', async () => {
		const root = await tempRoot();
		const { importer, calls } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer
		});
		const code = 'export default { run() {} };\n';
		const wrong = 'f'.repeat(64);

		await expect(loader.load(scriptRow('tainted-task', code, wrong))).rejects.toBeInstanceOf(
			JobScriptIntegrityError
		);
		await expect(loader.load(scriptRow('tainted-task', code, wrong))).rejects.toThrow(
			new RegExp(`content_hash ${wrong} does not match sha256\\(code\\) ${hashOf(code)}`)
		);
		expect(calls).toEqual([]);
		expect(await exists(join(root, String(process.pid), wrong))).toBe(false);
	});

	it('rejects unsafe module names and malformed hashes', async () => {
		const root = await tempRoot();
		const { importer, calls } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer
		});
		const code = 'export default { run() {} };\n';

		for (const name of ['../evil', 'Bad Name', 'con', '_sdk.runtime']) {
			await expect(loader.load(scriptRow(name, code))).rejects.toThrow(/not a valid module name/);
		}
		// A hash that is not the actual digest is an integrity failure, not a
		// silent load: the CHECK constraint is the first line, not the only one.
		await expect(loader.load(scriptRow('bad-hash', code, 'A'.repeat(64)))).rejects.toBeInstanceOf(
			JobScriptIntegrityError
		);
		expect(calls).toEqual([]);
	});

	it('shares one hash directory between different names with identical code', async () => {
		const root = await tempRoot();
		const { importer } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer
		});
		const code = 'export default { run() {} };\n';
		const first = await loader.load(scriptRow('alpha-task', code));
		const second = await loader.load(scriptRow('beta-task', code));

		expect(second.directory).toBe(first.directory);
		expect(await readFile(join(first.directory, 'alpha-task.ts'), 'utf8')).toBe(code);
		expect(await readFile(join(first.directory, 'beta-task.ts'), 'utf8')).toBe(code);
	});

	it('publishes one hash directory when two names materialize concurrently', async () => {
		const root = await tempRoot();
		const { importer } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer
		});
		const code = 'export default { run() {} };\n';
		const [first, second] = await Promise.all([
			loader.load(scriptRow('alpha-task', code)),
			loader.load(scriptRow('beta-task', code))
		]);

		expect(first.directory).toBe(second.directory);
		expect(await fileNames(first.directory)).toEqual([
			'_sdk.d.ts',
			'_sdk.runtime.ts',
			'alpha-task.ts',
			'beta-task.ts',
			'package.json'
		]);
		expect(await fileNames(join(root, String(process.pid)))).toEqual([basename(first.directory)]);
	});

	it('drops staging directories after a successful publish', async () => {
		const root = await tempRoot();
		const { importer } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer
		});
		const row = scriptRow('clean-task', 'export default { run() {} };\n');
		await loader.load(row);
		const entries = await fileNames(join(root, String(process.pid)));
		expect(entries).toEqual([row.contentHash]);
	});
});

describe('createScriptLoader: memoization and LRU', () => {
	it('memoizes by (name, hash) and never rewrites an already-materialized directory', async () => {
		const root = await tempRoot();
		const { importer, calls } = recordingImporter();
		const options = { rootDir: root, fallbackRootDir: null, importModule: importer };
		const loader = createScriptLoader(options);
		const code = 'export default { run() {} };\n';
		const row = scriptRow('memo-task', code);

		const first = await loader.load(row);
		const old = new Date('2000-01-01T00:00:00Z');
		await utimes(first.modulePath, old, old);
		await loader.load(row);
		expect(calls).toHaveLength(1);
		expect((await stat(first.modulePath)).mtimeMs).toBeLessThan(1_000_000_000_000);

		// A fresh loader (no memo) must adopt the existing content-addressed
		// directory instead of rewriting it: the timestamp stays in 2000.
		const secondLoader = createScriptLoader(options);
		const second = await secondLoader.load(row);
		expect(calls).toHaveLength(2);
		expect(second.directory).toBe(first.directory);
		expect((await stat(second.modulePath)).mtimeMs).toBeLessThan(1_000_000_000_000);
		expect(await readFile(second.modulePath, 'utf8')).toBe(code);
	});

	it('deduplicates concurrent loads of the same (name, hash)', async () => {
		const root = await tempRoot();
		const calls: string[] = [];
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const importer: ImportModule = async (url) => {
			calls.push(url);
			await gate;
			return { default: { run: () => 'ran' } };
		};
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer
		});
		const row = scriptRow('race-task', 'export default { run() {} };\n');

		const pending = Promise.all([loader.load(row), loader.load(row)]);
		release?.();
		const [first, second] = await pending;
		expect(first).toBe(second);
		expect(calls).toHaveLength(1);
	});

	it('evicts the least recently used entry when maxEntries is reached', async () => {
		const root = await tempRoot();
		const { importer, calls } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer,
			maxEntries: 2
		});
		const [a, b, c] = ['a', 'b', 'c'].map((name) =>
			scriptRow(`${name}-task`, `export default { run() { return '${name}'; } };\n`)
		);

		await loader.load(a);
		await loader.load(b);
		await loader.load(a); // touch: b is now the oldest
		expect(loader.stats()).toMatchObject({ entries: 2, maxEntries: 2 });

		await loader.load(c); // evicts b
		expect(calls).toHaveLength(3);
		expect(loader.stats().entries).toBe(2);

		await loader.load(b); // must be imported again after eviction
		expect(calls).toHaveLength(4);

		// b's insertion evicted a (the oldest at that point); a must reload too.
		await loader.load(a);
		expect(calls).toHaveLength(5);
	});

	it('evicts by the source-byte budget, not only by entry count', async () => {
		const root = await tempRoot();
		const { importer, calls } = recordingImporter();
		const a = scriptRow('byte-a', `// ${'a'.repeat(100)}\nexport default { run() {} };\n`);
		const b = scriptRow('byte-b', `// ${'b'.repeat(100)}\nexport default { run() {} };\n`);
		const c = scriptRow('byte-c', `// ${'c'.repeat(100)}\nexport default { run() {} };\n`);
		const size = Buffer.byteLength(a.code, 'utf8');
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer,
			maxEntries: 64,
			maxBytes: size * 2
		});

		await loader.load(a);
		await loader.load(b);
		await loader.load(a); // touch a, b oldest
		await loader.load(c); // b no longer fits
		expect(loader.stats().bytes).toBe(size * 2);
		expect(loader.stats().entries).toBe(2);

		await loader.load(b);
		expect(calls).toHaveLength(4);
		expect(loader.stats().bytes).toBe(size * 2);
		expect(loader.stats().entries).toBe(2);

		await loader.load(a);
		expect(calls).toHaveLength(5);
	});

	it('serves an entry bigger than the whole budget without caching it', async () => {
		const root = await tempRoot();
		const { importer, calls } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer,
			maxBytes: 8
		});
		const row = scriptRow('huge-task', 'export default { run() {} };\n');
		expect((await loader.load(row)).sourceHash).toBe(row.contentHash);
		expect(loader.stats().entries).toBe(0);
		await loader.load(row);
		expect(calls).toHaveLength(2);
	});
});

describe('createScriptLoader: stale process directories', () => {
	it('removes dead pid trees on the first load while preserving live-looking entries', async () => {
		const root = await tempRoot();
		const dead = join(root, '99999999');
		const own = join(root, String(process.pid));
		const other = join(root, 'not-a-pid');
		await mkdir(dead, { recursive: true });
		await mkdir(own, { recursive: true });
		await mkdir(other, { recursive: true });
		await writeFile(join(dead, 'leftover.txt'), 'x', 'utf8');
		await writeFile(join(own, 'sentinel.txt'), 'keep', 'utf8');
		await writeFile(join(root, 'stray.txt'), 'keep', 'utf8');

		const { importer } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer
		});
		await loader.load(scriptRow('cleanup-task', 'export default { run() {} };\n'));

		expect(await exists(dead)).toBe(false);
		expect(await exists(join(own, 'sentinel.txt'))).toBe(true);
		expect(await exists(other)).toBe(true);
		expect(await exists(join(root, 'stray.txt'))).toBe(true);
	});

	it('cleans numeric trees only when the pid is dead, keeping live siblings', async () => {
		const root = await tempRoot();
		for (const pid of ['111', '222', '333']) await mkdir(join(root, pid), { recursive: true });
		await mkdir(join(root, 'notes'), { recursive: true });
		await writeFile(join(root, 'notes', 'keep.md'), 'x', 'utf8');

		const removed = await cleanupStaleProcessDirs(root, {
			pid: 333,
			isAlive: (pid) => pid === 111
		});
		expect(removed).toEqual(['222']);
		expect(await exists(join(root, '111'))).toBe(true);
		expect(await exists(join(root, '222'))).toBe(false);
		expect(await exists(join(root, '333'))).toBe(true);
		expect(await exists(join(root, 'notes'))).toBe(true);
	});

	it('returns an empty list when the root does not exist yet', async () => {
		const root = await tempRoot();
		expect(await cleanupStaleProcessDirs(join(root, 'missing'))).toEqual([]);
	});
});

describe('createScriptLoader: writable-root fallback', () => {
	it('falls back to the configured root when the primary cannot be created', async () => {
		const base = await tempRoot();
		const blocker = join(base, 'blocker');
		await writeFile(blocker, 'not a directory', 'utf8');
		const fallback = join(base, 'fallback-jobs');
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { importer } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: join(blocker, 'web-lair-jobs'),
			fallbackRootDir: fallback,
			importModule: importer
		});
		const row = scriptRow('fallback-task', 'export default { run() {} };\n');

		const job = await loader.load(row);
		expect(loader.stats().root).toBe(fallback);
		expect(job.directory).toBe(join(fallback, String(process.pid), row.contentHash));
		expect(await exists(job.modulePath)).toBe(true);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('not writable'));
	});

	it('derives the fallback from DATA_DIR when no explicit fallback is configured', async () => {
		const base = await tempRoot();
		const blocker = join(base, 'blocker');
		await writeFile(blocker, 'not a directory', 'utf8');
		const dataDir = join(base, 'data');
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { importer } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: join(blocker, 'web-lair-jobs'),
			dataDir,
			importModule: importer
		});
		await loader.load(scriptRow('data-fallback', 'export default { run() {} };\n'));
		expect(loader.stats().root).toBe(join(dataDir, 'cache', 'jobs'));
	});

	it('surfaces the write error when both roots are unusable', async () => {
		const base = await tempRoot();
		const primaryBlocker = join(base, 'primary');
		const fallbackBlocker = join(base, 'fallback');
		await writeFile(primaryBlocker, 'x', 'utf8');
		await writeFile(fallbackBlocker, 'x', 'utf8');
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { importer } = recordingImporter();
		const loader = createScriptLoader({
			rootDir: join(primaryBlocker, 'jobs'),
			fallbackRootDir: join(fallbackBlocker, 'jobs'),
			importModule: importer
		});

		await expect(
			loader.load(scriptRow('no-root-task', 'export default { run() {} };\n'))
		).rejects.toMatchObject({ code: 'ENOTDIR' });
	});
});

describe('createScriptLoader: module contract', () => {
	it('rejects a module without a default run function', async () => {
		const root = await tempRoot();
		const { importer } = recordingImporter(() => ({}));
		const loader = createScriptLoader({
			rootDir: root,
			fallbackRootDir: null,
			importModule: importer
		});
		await expect(loader.load(scriptRow('no-run-task', 'export default {};\n'))).rejects.toThrow(
			'must default-export { run(ctx) }'
		);
		expect(loader.stats().entries).toBe(0);
	});

	it('loads a #jobs-sdk-importing script through plain Node (real import)', async () => {
		const root = await tempRoot();
		const code =
			"import { getDb } from '#jobs-sdk';\n" +
			'export default { run() { return typeof getDb; } };\n';
		const contentHash = hashOf(code);
		const script = `
			const { createScriptLoader } = await import(${JSON.stringify(
				pathToFileURL(join(repoRoot, 'src', 'lib', 'server', 'jobs', 'script-loader.ts')).href
			)});
			const loader = createScriptLoader({ rootDir: ${JSON.stringify(root)}, fallbackRootDir: null });
			const job = await loader.load({
				name: 'sdk-task',
				code: ${JSON.stringify(code)},
				contentHash: ${JSON.stringify(contentHash)}
			});
			if (job.sourceHash !== ${JSON.stringify(contentHash)}) throw new Error('hash drifted');
			const value = await job.run({});
			if (value !== 'function') throw new Error('SDK import failed: ' + value);
			console.log('script-loader child ok');
		`;
		const { stdout } = await execFileAsync(
			process.execPath,
			['--input-type=module', '-e', script],
			{ cwd: repoRoot, timeout: 30_000 }
		);
		expect(stdout).toContain('script-loader child ok');
	}, 20_000);
});

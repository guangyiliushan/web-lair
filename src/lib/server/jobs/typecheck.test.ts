import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { JobScriptRow } from './script-loader';
import { parseTscDiagnostics, runJobsTypecheck } from './typecheck';
import type { JobsQueryable } from './types';

let tempDirs: string[] = [];

async function tempRoot(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'wl-jobs-typecheck-'));
	tempDirs.push(dir);
	return dir;
}

function scriptRow(name: string, code: string): JobScriptRow {
	return {
		name,
		code,
		contentHash: createHash('sha256').update(code, 'utf8').digest('hex')
	};
}

afterEach(async () => {
	await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
	tempDirs = [];
});

describe('parseTscDiagnostics', () => {
	it('parses plain tsc output lines and caps the list', () => {
		const output = [
			"bad.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.",
			'Found 1 error in bad.ts:3'
		].join('\n');
		expect(parseTscDiagnostics(output)).toEqual([
			{
				file: 'bad.ts',
				line: 3,
				column: 5,
				message: "TS2322: Type 'string' is not assignable to type 'number'."
			}
		]);
		const many = Array.from({ length: 5 }, (_, index) => `f${index}.ts(1,1): error TS1: x`).join(
			'\n'
		);
		expect(parseTscDiagnostics(many, 2)).toHaveLength(2);
	});

	it('ignores non-diagnostic noise', () => {
		expect(parseTscDiagnostics('something else entirely\n')).toEqual([]);
	});
});

describe('runJobsTypecheck', () => {
	it('requires a row source instead of silently passing', async () => {
		await expect(runJobsTypecheck()).rejects.toThrow(/requires script rows/);
	});

	it('passes with no rows without creating a snapshot', async () => {
		const root = await tempRoot();
		const summary = await runJobsTypecheck({ scripts: [], snapshotRoot: root });
		expect(summary).toMatchObject({
			ok: true,
			fileCount: 0,
			errorCount: 0,
			issues: [],
			timedOut: false,
			runnerError: null
		});
		expect(await readdir(root)).toEqual([]);
	});

	it('materializes every row into a throwaway snapshot and locates errors in the user scripts', async () => {
		const root = await tempRoot();
		const rows = [
			// Valid: compiles against the SDK facade.
			scriptRow(
				'good-task',
				"import { type JobContext } from '#jobs-sdk';\nexport default { run(ctx: JobContext): void { ctx.logger.info('ok'); } };\n"
			),
			// Ordinary type error in the user script.
			scriptRow(
				'bad-types',
				"const count: number = 'nope';\nexport default { run(): number { return count; } };\n"
			),
			// Import that the SDK facade does not export: the diagnostic must
			// land on this file, not in the SDK sources.
			scriptRow(
				'bad-sdk',
				"import { notAnSdkExport } from '#jobs-sdk';\nexport default { run() { return notAnSdkExport; } };\n"
			)
		];

		let snapshotDir: string | null = null;
		const summary = await runJobsTypecheck({
			scripts: rows,
			snapshotRoot: root,
			onSnapshot: async (dir) => {
				snapshotDir = dir;
				// Materialized under the caller's root, with the full layout:
				// loader scaffold + tsconfig + one module per row.
				expect(dir.startsWith(root)).toBe(true);
				expect((await readdir(dir)).sort()).toEqual([
					'_sdk.d.ts',
					'_sdk.runtime.ts',
					'bad-sdk.ts',
					'bad-types.ts',
					'good-task.ts',
					'package.json',
					'tsconfig.json'
				]);
				const config = JSON.parse(await readFile(join(dir, 'tsconfig.json'), 'utf8'));
				expect(config.include).toEqual(['./**/*.ts']);
				// The runtime re-export is what would drag the repo graph in.
				expect(config.exclude).toContain('_sdk.runtime.ts');
			}
		});

		expect(summary.ok).toBe(false);
		expect(summary.fileCount).toBe(3);
		expect(summary.timedOut).toBe(false);
		expect(summary.runnerError).toBeNull();
		expect(summary.errorCount).toBeGreaterThanOrEqual(2);

		const typeIssue = summary.issues.find((issue) => issue.file === 'bad-types.ts');
		expect(typeIssue).toBeDefined();
		expect(typeIssue?.line).toBe(1);
		expect(typeIssue?.message).toContain('TS2322');

		const sdkIssue = summary.issues.find((issue) => issue.file === 'bad-sdk.ts');
		expect(sdkIssue).toBeDefined();
		expect(sdkIssue?.line).toBe(1);
		expect(sdkIssue?.message).toContain('TS2305');
		expect(sdkIssue?.message).toContain('notAnSdkExport');

		// Every diagnostic belongs to a user script; the facade (and the
		// repository graph behind the runtime re-export) never enters the
		// program, so no issue path can point at SDK sources.
		expect(summary.issues.map((issue) => issue.file).sort()).toEqual([
			'bad-sdk.ts',
			'bad-types.ts'
		]);
		for (const issue of summary.issues) {
			expect(issue.file).not.toMatch(/_sdk|jobs-sdk|src[\\/]lib/);
		}

		// The snapshot is gone once the run returns: no user source copy
		// survives in the temp tree.
		expect(snapshotDir).not.toBeNull();
		expect(existsSync(snapshotDir ?? '')).toBe(false);
		expect(await readdir(root)).toEqual([]);
	}, 120_000);

	it('reports a corrupt row as a runner error and leaves no snapshot', async () => {
		const root = await tempRoot();
		const corrupt: JobScriptRow = {
			name: 'corrupt-task',
			code: 'export default { run() {} };\n',
			contentHash: '0'.repeat(64)
		};

		const summary = await runJobsTypecheck({ scripts: [corrupt], snapshotRoot: root });

		expect(summary.ok).toBe(false);
		expect(summary.fileCount).toBe(1);
		expect(summary.errorCount).toBe(0);
		expect(summary.issues).toEqual([]);
		expect(summary.runnerError).toMatch(/integrity check/);
		expect(await readdir(root)).toEqual([]);
	});
});

describe('jobs.typecheck builtin wrapper (run-package coverage)', () => {
	it('reads job_scripts through ctx.db and maps the summary into the job result', async () => {
		const rows = [
			scriptRow(
				'good-task',
				"import { type JobContext } from '#jobs-sdk';\nexport default { run(ctx: JobContext): void { ctx.logger.info('ok'); } };\n"
			)
		];
		let selects = 0;
		const db = {
			select: () => {
				selects += 1;
				return { from: async () => rows };
			}
		} as unknown as JobsQueryable;

		const builtin = (await import('./builtin/jobs-typecheck')).default;
		const summaries: Record<string, unknown>[] = [];
		await builtin.run({
			job: 'jobs.typecheck',
			trigger: 'cli',
			db,
			logger: { info: () => {}, warn: () => {}, error: () => {} },
			summary: (data: Record<string, unknown>) =>
				Object.assign(summaries[0] ?? (summaries[0] = {}), data)
		} as never);

		// One good file: `files` and `errors` must map distinctly; the
		// all-zero fixture alone would let a files<->errors swap pass.
		expect(selects).toBe(1);
		expect(summaries[0]).toMatchObject({
			ok: true,
			files: 1,
			errors: 0,
			issues: [],
			timedOut: false,
			runnerError: null
		});
	}, 120_000);
});

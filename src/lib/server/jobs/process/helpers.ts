import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '$lib/server/db/schema';
import { repoRoot } from '../data-dir';

/**
 * Shared plumbing for the process-level suites.
 *
 * The four suites that need a database never talk to `local`/`local_e2e`:
 * every URL is checked against the disposable copy it was provisioned for
 * (`copyDatabaseUrl`). The check runs before the first statement, so a
 * mistyped env var is a loud failure instead of a delete against the dev
 * database.
 */

export type Sql = ReturnType<typeof postgres>;
export type Db = ReturnType<typeof drizzle<typeof schema>>;

/** Resolve `envVar` and refuse anything that is not the expected copy. */
export function copyDatabaseUrl(envVar: string, expectedDatabase: string): string {
	const raw = process.env[envVar];
	if (!raw) {
		throw new Error(
			`${envVar} is required and must point at the disposable copy "${expectedDatabase}" ` +
				'(provision a disposable copy before running this suite)'
		);
	}
	const url = new URL(raw);
	if (url.pathname !== `/${expectedDatabase}`) {
		throw new Error(
			`${envVar} targets ${url.pathname}, refusing to run: this suite only writes "${expectedDatabase}"`
		);
	}
	return raw;
}

/** postgres.js client tagged for `pg_stat_activity` assertions. */
export function connectJ10(url: string, applicationName: string, max = 4): Sql {
	return postgres(url, {
		max,
		onnotice: () => {},
		connection: { application_name: applicationName }
	});
}

export function createJ10Db(sql: Sql): Db {
	return drizzle(sql, { schema });
}

export interface NodeRun {
	code: number | null;
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
}

export interface NodeProcess {
	child: ChildProcess;
	readonly pid: number | undefined;
	readonly exited: boolean;
	stdout(): string;
	stderr(): string;
	/** Resolve once `needle` appears on stdout (already-seen counts). */
	waitForLine(needle: string, timeoutMs?: number): Promise<void>;
	waitExit(): Promise<NodeRun>;
}

/**
 * Start one real OS process running `file` with Node's native type stripping.
 * `cwd` is the repository root so `import.meta.url`-relative discovery in
 * `data-dir.ts` lands on the checkout the tests are running from.
 */
export function startNode(file: string, env: NodeJS.ProcessEnv, args: string[] = []): NodeProcess {
	const child = spawn(process.execPath, [file, ...args], {
		cwd: repoRoot,
		env: { ...process.env, ...env },
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let out = '';
	let err = '';
	let run: NodeRun | null = null;
	const closed = new Promise<NodeRun>((resolve) => {
		child.on('close', (code, signal) => {
			run = { code, signal, stdout: out, stderr: err };
			resolve(run);
		});
	});
	child.stdout?.setEncoding('utf8');
	child.stdout?.on('data', (chunk: string) => {
		out += chunk;
	});
	child.stderr?.setEncoding('utf8');
	child.stderr?.on('data', (chunk: string) => {
		err += chunk;
	});

	return {
		child,
		get pid() {
			return child.pid;
		},
		get exited() {
			return run !== null;
		},
		stdout: () => out,
		stderr: () => err,
		async waitForLine(needle, timeoutMs = 30_000) {
			const deadline = Date.now() + timeoutMs;
			while (!out.includes(needle)) {
				if (run) {
					throw new Error(
						`process exited (code=${run.code}, signal=${run.signal}) before "${needle}"\n` +
							`stdout:\n${out}\nstderr:\n${err}`
					);
				}
				if (Date.now() > deadline) {
					throw new Error(`timed out waiting for "${needle}"\nstdout:\n${out}\nstderr:\n${err}`);
				}
				await delay(20);
			}
		},
		waitExit() {
			return run ? Promise.resolve(run) : closed;
		}
	};
}

/** Run a process to completion and return its streams and exit status. */
export async function runNode(
	file: string,
	env: NodeJS.ProcessEnv,
	args: string[] = []
): Promise<NodeRun> {
	return startNode(file, env, args).waitExit();
}

/** Poll `probe` until `ready` is true; throws with `label` on timeout. */
export async function waitFor<T>(
	probe: () => Promise<T>,
	ready: (value: T) => boolean,
	timeoutMs: number,
	label: string
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let last: T | undefined;
	while (Date.now() <= deadline) {
		last = await probe();
		if (ready(last)) return last;
		await delay(100);
	}
	throw new Error(
		`timed out after ${timeoutMs}ms waiting for ${label} (last=${JSON.stringify(last)})`
	);
}

/** One stdout line matching the tagged result/error protocol; undefined when absent. */
export function parseTaggedJson<T>(stdout: string, tag: string): T | undefined {
	const line = stdout
		.split(/\r?\n/)
		.filter((entry) => entry.startsWith(`${tag} `))
		.at(-1);
	if (!line) return undefined;
	return JSON.parse(line.slice(tag.length + 1)) as T;
}

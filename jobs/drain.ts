// jobs/drain.ts — one-shot drain entry: the platform timer runs
// `node --env-file=.env jobs/drain.ts`
// once per minute. A tick = schedule -> queue -> delivery -> notification
// segments, then the process exits, so every tick picks up the latest code with
// no reload machinery.
// Environment: DATABASE_URL required (the app's `$lib/server/db` reads
// `$env/dynamic/private` and cannot load under plain Node, so this entry
// builds its own postgres.js client); DATA_DIR optional (jobs data dir,
// default <repo>/data); JOBS_HEARTBEAT_URL optional (one GET after each tick,
// Kuma push shape); JOBS_SCRIPTS_SOURCE optional (auto|db|fs, default auto -
// see `src/lib/server/jobs/script-source.ts`).
// Exit codes: 0 = tick completed (job failures land in `job_runs`); 1 = the
// tick itself broke (segment errors, database unreachable); 2 = configuration
// error; 3 = a job timeout aborts the tick — the process exits HARD so the
// stuck job dies with it (the platform must alert on this too).

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { runDrain, sanitizeErrorText } from '../src/lib/server/jobs/drain.ts';
import { createNotificationSink } from '../src/lib/server/notifications/outbox.ts';
import { setNotificationSink } from '../src/lib/server/notifications/notify.ts';
import { resolveDataDir } from '../src/lib/server/jobs/data-dir.ts';
import { createJobScriptsSource } from '../src/lib/server/jobs/script-source.ts';
import { ensureJobsScaffold } from '../src/lib/server/jobs/scaffold.ts';
import { jobLockKey } from '../src/lib/server/jobs/registry.ts';
import type { DrainSummary } from '../src/lib/server/jobs/drain.ts';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	console.error('[drain] DATABASE_URL is not set');
	process.exit(2);
}

// A webhook POST through an ambient HTTP proxy is a known-misdiagnosis trap:
// the proxy answers 502/504 for an unreachable receiver, and the delivery
// segment would record that as a RECEIVER failure (see deploy/RUNBOOK.md).
// We do NOT scrub the environment (an operator may genuinely
// need an egress proxy) - warn when the proxy trio is ambient without any
// NO_PROXY coverage.
if (
	process.env.NODE_USE_ENV_PROXY &&
	(process.env.HTTP_PROXY || process.env.HTTPS_PROXY) &&
	!process.env.NO_PROXY
) {
	console.warn(
		'[drain] NODE_USE_ENV_PROXY + HTTP(S)_PROXY are set without NO_PROXY: webhook deliveries may be routed through the proxy and a proxy 502 would be recorded as a receiver failure (deploy/RUNBOOK.md).'
	);
}

const client = postgres(databaseUrl, { max: 5, onnotice: () => {} });
const db = drizzle({ client: client });

// Install the outbox sink for the `notify()` seam. Without it every
// probe alert degrades to a log line; with it, alerts land in
// `notification_deliveries` and the fourth segment below delivers them.
// Installed once per process (the entry runs one tick and exits).
setNotificationSink(createNotificationSink(db));

// `JOBS_SCRIPTS_SOURCE` / `JOBS_SCRIPTS_SOURCE_REASON` are configuration: an
// invalid value exits 2 before a tick runs, exactly like a missing
// DATABASE_URL, instead of surfacing as a failed drain.
const dataDir = resolveDataDir();
const scripts = (() => {
	try {
		return createJobScriptsSource({
			db,
			dataDir,
			log: (line) => console.log(line)
		});
	} catch (error) {
		console.error(`[drain] ${sanitizeErrorText(error instanceof Error ? error.message : error)}`);
		process.exit(2);
	}
})();

async function tick(): Promise<DrainSummary> {
	// Session-level advisory locks must live on ONE connection for the whole
	// tick - reserve a connection instead of racing the pool.
	const lockConnection = await client.reserve();
	const acquireLock = async (job: string) => {
		const key = jobLockKey(job);
		const rows = await lockConnection`select pg_try_advisory_lock(hashtext(${key})) as ok`;
		if (rows[0]?.ok !== true) return null;
		return async () => {
			await lockConnection`select pg_advisory_unlock(hashtext(${key}))`;
		};
	};
	// Keep $DATA_DIR/jobs fresh before loading anything from it: the
	// scaffold is idempotent and self-healing, so a missing or stale data dir
	// is repaired here instead of failing the tick. It still matters in
	// `auto`/`fs` mode, where an unimported script is read from that layer.
	try {
		// Scaffold failures degrade instead of killing the tick: builtin
		// schedules and webhook deliveries do not need the user layer, and any
		// user job that cannot load is recorded per run.
		try {
			await ensureJobsScaffold(dataDir);
		} catch (error) {
			console.error(
				`[drain] scaffold ensure failed (user jobs may not load this tick): ${sanitizeErrorText(error instanceof Error ? error.message : error)}`
			);
		}
		return await runDrain({
			db,
			acquireLock,
			// Script reads go through one facade: `JOBS_SCRIPTS_SOURCE` decides
			// DB row -> FS fallback -> shipped builtin, and the facade logs the
			// `jobs.source=fs reason=fallback` line operators count for the fallback gate.
			loadJob: (name) => scripts.load(name),
			resolveJob: (name) => scripts.resolve(name),
			heartbeatUrl: process.env.JOBS_HEARTBEAT_URL ?? null,
			log: (line) => console.log(line)
		});
	} finally {
		await lockConnection.release();
	}
}

async function runTick(): Promise<number> {
	let summary: DrainSummary;
	try {
		summary = await tick();
	} catch (err) {
		// The tick failure may embed the DATABASE_URL (connect/parse errors):
		// sanitize before it reaches journald.
		console.error(
			`[drain] tick failed: ${sanitizeErrorText(err instanceof Error ? err.message : err)}`
		);
		await client.end({ timeout: 5 });
		return 1;
	}
	if (summary.aborted) {
		// A timed-out job is still running inside this process; only process
		// death stops it, so skip the graceful teardown on purpose.
		console.error('[drain] tick aborted by a job timeout - hard exit kills the stuck job');
		return 3;
	}
	await client.end({ timeout: 5 });
	return summary.segmentErrors.length > 0 ? 1 : 0;
}

const exitCode = await runTick();
if (exitCode === 3) {
	// Hard exit: bypasses pool teardown / pending timers held by the stuck job.
	process.exit(3);
}
process.exitCode = exitCode;

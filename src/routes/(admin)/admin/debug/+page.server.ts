import { sql } from 'drizzle-orm';
import { env } from '$env/dynamic/private';
import pkg from '../../../../../package.json';
import type { PageServerLoad } from './$types';
import { m } from '$lib/paraglide/messages';
import { db } from '$lib/server/db';
import { requireAdminRole } from '$lib/server/authz';
import { getOption } from '$lib/server/config/options-registry';
import { jobScripts } from '$lib/server/db/system/job-script.schema';
import { driverLabel, providerFingerprint } from '$lib/server/storage/provider';
import { readDatabaseStatus, readJournal } from '$lib/server/storage/db-status';
import {
	formatDatabaseHost,
	maskStorageFingerprint,
	summarizeJobRuns,
	type JobRunCounts,
	type JobRunStatusRow
} from './debug-facts';

/**
 * /admin/debug: a read-only diagnostics surface, deliberately small.
 *
 * Four facts answer "what is this deployment actually doing": the app
 * version it was built from, where DATABASE_URL points (masked, never the
 * password), whether the job queue has work stuck in it, and which storage
 * provider is live. Nothing here writes, nothing runs a probe, and no value
 * that reaches the page carries a credential or a full endpoint.
 *
 * Every section degrades instead of throwing: a diagnostics page that 500s
 * when a subsystem is down is useless exactly when it is needed. The admin
 * guard still runs first (it is the only call that redirects).
 */

interface DebugStorage {
	driver: string;
	providerType: string | null;
	/** Masked: short digest, never the raw fingerprint string. */
	fingerprint: string;
	activatedAt: string | null;
}

interface DebugJobs {
	/** Rows in `job_scripts` (owner forks) - not the builtin registry size. */
	scripts: number;
	runs: JobRunCounts;
}

export const load: PageServerLoad = async () => {
	await requireAdminRole();

	const [database, storage, jobs] = await Promise.all([
		readDatabaseStatus({
			url: env.DATABASE_URL,
			journal: readJournal(),
			readLedger: async () => {
				const rows = (await db.execute(sql`
					select count(*)::int as applied, max(created_at) as latest
					from drizzle.__drizzle_migrations
				`)) as unknown as Array<{ applied: number; latest: string | number | null }>;
				const row = rows[0];
				return {
					applied: row?.applied ?? 0,
					latestMs: row?.latest === null || row?.latest === undefined ? null : Number(row.latest)
				};
			}
		}),
		readStorage(),
		readJobs()
	]);

	return {
		headerTitle: m.admin_debug_title(),
		app: {
			version: pkg.version,
			runtime: `Node.js ${process.version}`
		},
		database: database && {
			...database,
			displayHost: formatDatabaseHost(database.host, database.port)
		},
		storage,
		jobs
	};
};

/** The live storage target, masked. A missing options row falls back to the default. */
async function readStorage(): Promise<DebugStorage | null> {
	try {
		const active = await getOption('storage.active');
		return {
			driver: driverLabel(active.config),
			providerType: active.config.providerType ?? null,
			fingerprint: maskStorageFingerprint(providerFingerprint(active.config)),
			activatedAt: active.activatedAt
		};
	} catch (error) {
		console.error('[admin/debug] storage status unavailable', error);
		return null;
	}
}

/** Queue counters; null when the tables cannot be read (e.g. migrations pending). */
async function readJobs(): Promise<DebugJobs | null> {
	try {
		const [scripts, rows] = await Promise.all([
			db.$count(jobScripts),
			db.execute(sql`
				select status, count(*)::int as count from job_runs group by status
			`) as unknown as Promise<JobRunStatusRow[]>
		]);
		return { scripts, runs: summarizeJobRuns(rows) };
	} catch (error) {
		console.error('[admin/debug] job counters unavailable', error);
		return null;
	}
}

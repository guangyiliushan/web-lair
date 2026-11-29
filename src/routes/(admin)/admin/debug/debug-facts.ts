import { createHash } from 'node:crypto';

/**
 * Formatting helpers for the /admin/debug diagnostics page.
 *
 * The page is read-only and admin-only, but its output is the kind of thing
 * that gets pasted into an issue: nothing here may echo a raw endpoint,
 * bucket or credential. `maskStorageFingerprint` keeps the identity property
 * used by the storage page (the same config yields the same digest) while
 * dropping the addressing details the raw `providerFingerprint` string joins.
 */

export interface JobRunCounts {
	total: number;
	queued: number;
	running: number;
	failed: number;
}

export interface JobRunStatusRow {
	status: string;
	count: number;
}

/** Short stable digest (12 hex chars) of a provider fingerprint. */
export function maskStorageFingerprint(fingerprint: string): string {
	return createHash('sha256').update(fingerprint).digest('hex').slice(0, 12);
}

/**
 * Folds `group by status` rows into the counters the page renders. Unknown
 * statuses still count toward the total, so a future status cannot make the
 * per-status numbers silently disagree with the run count.
 */
export function summarizeJobRuns(rows: JobRunStatusRow[]): JobRunCounts {
	const counts: JobRunCounts = { total: 0, queued: 0, running: 0, failed: 0 };
	for (const row of rows) {
		const count = Number.isFinite(row.count) ? row.count : 0;
		counts.total += count;
		if (row.status === 'queued') counts.queued = count;
		else if (row.status === 'running') counts.running = count;
		else if (row.status === 'failed') counts.failed = count;
	}
	return counts;
}

/** `host:port` as one display string; the port is optional in DATABASE_URL. */
export function formatDatabaseHost(host: string, port: string | null): string {
	return port ? `${host}:${port}` : host;
}

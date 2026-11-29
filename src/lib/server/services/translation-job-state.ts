import { desc, eq } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { jobRuns } from '$lib/server/db/system';
import { TRANSLATION_JOB } from './translations';

/**
 * Job-level liveness for the translation drawer. `job_runs` is the only
 * honest source today: a queued row older than a tick means no worker has
 * claimed the work (no drain in dev, a dead timer in prod).
 *
 * Shared by both editors so the post and note drawers explain a stall with
 * the same numbers.
 */
export type TranslationJobState = {
	/** How long the oldest queued run has been waiting, or null when idle. */
	queuedAgeSec: number | null;
	/** How long the drain has been executing this job, or null when idle. */
	runningSinceSec: number | null;
	lastStatus: string | null;
};

export async function translationJobState(now = Date.now()): Promise<TranslationJobState> {
	try {
		const rows = await db
			.select({
				status: jobRuns.status,
				createdAt: jobRuns.createdAt,
				startedAt: jobRuns.startedAt
			})
			.from(jobRuns)
			.where(eq(jobRuns.job, TRANSLATION_JOB))
			.orderBy(desc(jobRuns.createdAt))
			.limit(10);
		const queued = rows.find((row) => row.status === 'queued');
		const running = rows.find((row) => row.status === 'running');
		const age = (from: Date | null): number | null =>
			from === null ? null : Math.max(0, Math.round((now - from.getTime()) / 1000));
		return {
			queuedAgeSec: queued ? age(queued.createdAt) : null,
			runningSinceSec: running ? age(running.startedAt) : null,
			lastStatus: rows[0]?.status ?? null
		};
	} catch {
		// Liveness is an enhancement: a job_runs read failure must never take
		// the drawer's status endpoint down with it.
		return { queuedAgeSec: null, runningSinceSec: null, lastStatus: null };
	}
}

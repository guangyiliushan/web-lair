import { runJobsTypecheck, type JobContext } from '#jobs-sdk';

/**
 * jobs.typecheck: type-check the DB-backed user job scripts with the
 * repository's tsc. `runJobsTypecheck` materializes the `job_scripts` rows it
 * receives into a throwaway snapshot (facade + tsconfig + one file per row),
 * runs tsc, deletes the snapshot, and returns a bounded diagnostic summary.
 * The save gate does not type-check; this job is the on-demand verification
 * path, also usable as a schedule.
 */
export default {
	async run(ctx: JobContext): Promise<void> {
		const summary = await runJobsTypecheck({ db: ctx.db });
		ctx.summary({
			ok: summary.ok,
			files: summary.fileCount,
			errors: summary.errorCount,
			issues: summary.issues,
			timedOut: summary.timedOut,
			runnerError: summary.runnerError
		});
		ctx.logger.info(
			`typecheck ${summary.ok ? 'passed' : 'failed'}: ${summary.fileCount} file(s), ${summary.errorCount} error(s)` +
				(summary.timedOut ? ' (timed out)' : '') +
				(summary.runnerError ? ` (runner: ${summary.runnerError})` : '')
		);
	}
};

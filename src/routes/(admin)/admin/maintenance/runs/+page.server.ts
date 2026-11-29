import { fail } from '@sveltejs/kit';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { jobRuns } from '$lib/server/db/system';
import { requireAdminRole } from '$lib/server/authz';
import { recordActivity } from '$lib/server/audit';
import { getOption } from '$lib/server/config/options-registry';
import { formatDateTime } from '$lib/utils/i18n';
import { resolveDataDir } from '$lib/server/jobs/data-dir';
import { createJobScriptsSource } from '$lib/server/jobs/script-source';
import { enqueueJob } from '$lib/server/jobs/queue';
import { sanitizeErrorText } from '$lib/server/jobs/error-text';
import { RUN_STATUSES, maintenanceHeaderActions } from '../maintenance-form-utils';
import type { PageServerLoad, Actions } from './$types';
import { m } from '$lib/paraglide/messages';

/**
 * /admin/maintenance/runs: the run ledger. Owns the latest `jobs.typecheck`
 * summary and the "Run type check" enqueue, because both observe runs rather
 * than the script registry.
 */

const RUN_PAGE_SIZE = 100;

/** Shape `jobs.typecheck` stores into `job_runs.result` (bounded issues). */
interface TypecheckSummaryResult {
	ok?: boolean;
	files?: number;
	errors?: number;
	issues?: { file: string; line: number | null; column: number | null; message: string }[];
	timedOut?: boolean;
	runnerError?: string | null;
}

export const load: PageServerLoad = async ({ url }) => {
	await requireAdminRole();
	const dataDir = resolveDataDir();
	const scriptSource = createJobScriptsSource({ db, dataDir });
	const siteTz = await getOption('site.timezone');
	const jobFilter = (url.searchParams.get('job') ?? '').trim();
	const statusFilter = (url.searchParams.get('status') ?? '').trim();
	const statusIsValid = (RUN_STATUSES as readonly string[]).includes(statusFilter);

	const [scripts, runs, typecheckRows] = await Promise.all([
		// Names only: the filter lists every script, including the ones that
		// have never produced a run.
		scriptSource.list(),
		db
			.select({
				id: jobRuns.id,
				job: jobRuns.job,
				trigger: jobRuns.trigger,
				status: jobRuns.status,
				createdAt: jobRuns.createdAt,
				startedAt: jobRuns.startedAt,
				finishedAt: jobRuns.finishedAt,
				sourceHash: jobRuns.sourceHash,
				result: jobRuns.result,
				error: jobRuns.error
			})
			.from(jobRuns)
			.where(
				and(
					jobFilter ? eq(jobRuns.job, jobFilter) : undefined,
					statusIsValid ? eq(jobRuns.status, statusFilter) : undefined
				)
			)
			.orderBy(desc(jobRuns.createdAt))
			.limit(RUN_PAGE_SIZE + 1),
		db
			.select({
				id: jobRuns.id,
				status: jobRuns.status,
				createdAt: jobRuns.createdAt,
				error: jobRuns.error,
				result: jobRuns.result
			})
			.from(jobRuns)
			.where(eq(jobRuns.job, 'jobs.typecheck'))
			.orderBy(desc(jobRuns.createdAt))
			.limit(1)
	]);

	// N+1 probe surfaces truncation without a count query.
	const runsTruncated = runs.length > RUN_PAGE_SIZE;
	const visibleRuns = runsTruncated ? runs.slice(0, RUN_PAGE_SIZE) : runs;
	const typecheckRow = typecheckRows[0];

	return {
		headerTitle: m.admin_nav_maintenance(),
		headerActions: maintenanceHeaderActions('runs'),
		runsTruncated,
		runPageSize: RUN_PAGE_SIZE,
		filters: { job: jobFilter, status: statusIsValid ? statusFilter : '' },
		jobOptions: scripts.map((script) => script.name),
		runs: visibleRuns.map((row) => ({
			...row,
			createdLabel: formatDateTime(row.createdAt, { timeZone: siteTz })
		})),
		typecheck: typecheckRow
			? {
					id: typecheckRow.id,
					status: typecheckRow.status,
					createdLabel: formatDateTime(typecheckRow.createdAt, { timeZone: siteTz }),
					summary: (typecheckRow.result ?? null) as TypecheckSummaryResult | null,
					error: typecheckRow.error
				}
			: null
	};
};

export const actions: Actions = {
	/** Run the type check (enqueues `jobs.typecheck`). */
	typecheck: async ({ locals }) => {
		await requireAdminRole();
		let queued;
		try {
			queued = await enqueueJob(db, 'jobs.typecheck', 'manual');
		} catch (error) {
			// manual=false throws and a 23505 storm throws lastError - both must
			// answer 400, not a 500 form page; sanitized + logged.
			console.error('[jobs] manual enqueue failed', error);
			return fail(400, { error: sanitizeErrorText(error) });
		}
		await recordActivity(db, {
			event: 'job.run',
			actorId: locals.user?.id ?? null,
			payload: { name: 'jobs.typecheck', trigger: 'manual', deduplicated: queued.deduplicated }
		});
		return { queued: true, name: 'jobs.typecheck', deduplicated: queued.deduplicated };
	}
};

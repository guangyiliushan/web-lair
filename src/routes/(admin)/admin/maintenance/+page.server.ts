import { fail } from '@sveltejs/kit';
import { desc } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { jobRuns } from '$lib/server/db/system';
import { requireAdminRole } from '$lib/server/authz';
import { recordActivity } from '$lib/server/audit';
import { getOption } from '$lib/server/config/options-registry';
import { isUuid } from '$lib/utils/uuid';
import { formatDateTime, formatRelativeTime } from '$lib/utils/i18n';
import { resolveDataDir } from '$lib/server/jobs/data-dir';
import { createJobScriptsSource } from '$lib/server/jobs/script-source';
import {
	createSchedule,
	deleteSchedule,
	listSchedules,
	toggleSchedule,
	updateSchedule
} from '$lib/server/jobs/job-schedules';
import { enqueueJob } from '$lib/server/jobs/queue';
import { sanitizeErrorText } from '$lib/server/jobs/error-text';
import { maintenanceHeaderActions } from './maintenance-form-utils';
import type { PageServerLoad, Actions } from './$types';
import { m } from '$lib/paraglide/messages';

/**
 * /admin/maintenance: the scripts surface - the registry ∪ user layer
 * (see `script-source.ts`) with each card's schedules and its most recent
 * run. The run ledger (`runs/`) and the audit trail (`audit/`) are their own
 * routes: splitting them keeps every view short instead of stacking three
 * unrelated regions into one page where the ledger sat below ~1600px of cards.
 * The editor/fork/revert/save actions live on the [name] route (lazy import).
 */

export const load: PageServerLoad = async () => {
	await requireAdminRole();
	const dataDir = resolveDataDir();
	// One facade per load: listing and resolution read the same source.
	const scriptSource = createJobScriptsSource({ db, dataDir });
	const siteTz = await getOption('site.timezone');

	const [scripts, schedules, latestRuns] = await Promise.all([
		scriptSource.list(),
		listSchedules(db),
		// DISTINCT ON gives one row per job; the ORDER BY must start with the
		// same expression, then newest first.
		db
			.selectDistinctOn([jobRuns.job], {
				job: jobRuns.job,
				status: jobRuns.status,
				createdAt: jobRuns.createdAt
			})
			.from(jobRuns)
			.orderBy(jobRuns.job, desc(jobRuns.createdAt))
	]);

	const latestByJob = new Map(latestRuns.map((row) => [row.job, row]));

	return {
		headerTitle: m.admin_nav_maintenance(),
		headerActions: maintenanceHeaderActions('scripts'),
		siteTz,
		scripts: scripts.map((script) => {
			const lastRun = latestByJob.get(script.name);
			return {
				...script,
				lastRun: lastRun
					? {
							status: lastRun.status,
							createdLabel: formatDateTime(lastRun.createdAt, { timeZone: siteTz }),
							relativeLabel: formatRelativeTime(lastRun.createdAt)
						}
					: null
			};
		}),
		schedules: schedules.map((row) => ({
			...row,
			lastDueLabel: row.lastDueAt ? formatDateTime(row.lastDueAt, { timeZone: siteTz }) : null
		}))
	};
};

export const actions: Actions = {
	/** Queue one manual run (a try-a-run uses the same path; unique index dedupes). */
	run: async ({ request, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		const name = (form.get('name') ?? '').toString().trim();
		if (!name) return fail(400, { error: m.admin_maintenance_err_missing_name() });
		const dataDir = resolveDataDir();
		const definition = await createJobScriptsSource({ db, dataDir }).resolve(name);
		if (!definition) return fail(404, { error: m.admin_maintenance_err_unknown({ name: name }) });
		if (!definition.manual) return fail(400, { error: m.admin_maintenance_manual_blocked() });
		let queued;
		try {
			queued = await enqueueJob(db, name, 'manual', definition);
		} catch (error) {
			// manual=false and 23505 storms throw - answer 400 with a sanitized
			// message and keep the platform log entry: an unlogged echo left
			// failures invisible everywhere.
			console.error('[jobs] manual enqueue failed', error);
			return fail(400, { error: sanitizeErrorText(error) });
		}
		// Audit after the enqueue (same call path, not same transaction - a
		// gap a retry closes via 23505).
		await recordActivity(db, {
			event: 'job.run',
			actorId: locals.user?.id ?? null,
			payload: { name, trigger: 'manual', deduplicated: queued.deduplicated }
		});
		return { queued: true, name, deduplicated: queued.deduplicated };
	},

	scheduleCreate: async ({ request, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		const job = (form.get('job') ?? '').toString().trim();
		if (!job) return fail(400, { error: m.admin_maintenance_err_missing_name() });
		const cronExpr = (form.get('cron_expr') ?? '').toString();
		const tz = (form.get('tz') ?? '').toString().trim() || (await getOption('site.timezone'));
		const result = await createSchedule({
			db,
			dataDir: resolveDataDir(),
			job,
			cronExpr,
			tz,
			actorId: locals.user?.id ?? null
		});
		if (result.kind === 'invalid') return fail(400, { error: result.message });
		if (result.kind === 'unknown-job') return fail(404, { error: result.message });
		if (result.kind === 'duplicate')
			return fail(409, { error: m.admin_maintenance_err_dup_schedule() });
		return {
			scheduleChanged: true,
			scheduleAction: 'create' as const,
			scheduleSameJob: result.enabledForJob
		};
	},

	scheduleUpdate: async ({ request, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = (form.get('id') ?? '').toString();
		if (!id || !isUuid(id)) return fail(400, { error: m.admin_maintenance_err_bad_schedule_id() });
		const cronExpr = (form.get('cron_expr') ?? '').toString();
		const tz = (form.get('tz') ?? '').toString().trim() || (await getOption('site.timezone'));
		const result = await updateSchedule({ db, id, cronExpr, tz, actorId: locals.user?.id ?? null });
		if (result.kind === 'invalid') return fail(400, { error: result.message });
		if (result.kind === 'duplicate')
			return fail(409, { error: m.admin_maintenance_err_dup_schedule() });
		if (result.kind === 'not-found')
			return fail(404, { error: m.admin_maintenance_err_schedule_not_found() });
		return {
			scheduleChanged: true,
			scheduleAction: 'update' as const,
			watermarkReset: result.watermarkReset
		};
	},

	scheduleToggle: async ({ request, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = (form.get('id') ?? '').toString();
		if (!id || !isUuid(id)) return fail(400, { error: m.admin_maintenance_err_bad_schedule_id() });
		const enabledRaw = (form.get('enabled') ?? '').toString();
		if (enabledRaw !== 'true' && enabledRaw !== 'false')
			return fail(400, { error: m.admin_maintenance_err_bad_state() });
		const result = await toggleSchedule({
			db,
			id,
			enabled: enabledRaw === 'true',
			actorId: locals.user?.id ?? null
		});
		if (result.kind === 'not-found')
			return fail(404, { error: m.admin_maintenance_err_schedule_not_found() });
		if (result.kind === 'stale') return fail(409, { error: m.admin_maintenance_err_stale() });
		return { scheduleChanged: true, scheduleAction: 'toggle' as const, enabled: result.enabled };
	},

	scheduleDelete: async ({ request, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = (form.get('id') ?? '').toString();
		if (!id || !isUuid(id)) return fail(400, { error: m.admin_maintenance_err_bad_schedule_id() });
		const result = await deleteSchedule({ db, id, actorId: locals.user?.id ?? null });
		if (result.kind === 'not-found')
			return fail(404, { error: m.admin_maintenance_err_schedule_not_found() });
		return { scheduleChanged: true, scheduleAction: 'delete' as const };
	}
};

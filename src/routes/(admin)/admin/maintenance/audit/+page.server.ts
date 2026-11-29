import { desc, like, or } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { activities } from '$lib/server/db/system';
import { requireAdminRole } from '$lib/server/authz';
import { getOption } from '$lib/server/config/options-registry';
import { formatDateTime } from '$lib/utils/i18n';
import { maintenanceHeaderActions } from '../maintenance-form-utils';
import type { PageServerLoad } from './$types';
import { m } from '$lib/paraglide/messages';

/**
 * /admin/maintenance/audit: the job / schedule audit trail. A read-only
 * surface consulted when tracing who changed a script or a schedule, so it
 * gets its own route instead of sitting at the bottom of the scripts page.
 */

const AUDIT_PAGE_SIZE = 40;

export const load: PageServerLoad = async () => {
	await requireAdminRole();
	const siteTz = await getOption('site.timezone');

	const activityRows = await db
		.select({
			id: activities.id,
			createdAt: activities.createdAt,
			event: activities.event,
			payload: activities.payload
		})
		.from(activities)
		.where(or(like(activities.event, 'job.%'), like(activities.event, 'schedule.%')))
		.orderBy(desc(activities.createdAt))
		.limit(AUDIT_PAGE_SIZE + 1);

	// N+1 probe surfaces truncation without a count query.
	const auditTruncated = activityRows.length > AUDIT_PAGE_SIZE;
	const visibleActivities = auditTruncated ? activityRows.slice(0, AUDIT_PAGE_SIZE) : activityRows;

	return {
		headerTitle: m.admin_nav_maintenance(),
		headerActions: maintenanceHeaderActions('audit'),
		auditTruncated,
		auditPageSize: AUDIT_PAGE_SIZE,
		activities: visibleActivities.map((row) => ({
			...row,
			createdLabel: formatDateTime(row.createdAt, { timeZone: siteTz })
		}))
	};
};

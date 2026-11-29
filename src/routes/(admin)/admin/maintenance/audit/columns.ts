import { m } from '$lib/paraglide/messages';
import type { ListColumn } from '$lib/components/admin/list-table';

/**
 * Column set for the audit trail. The payload is the only flexible column;
 * the timestamp drops below `md`, where the event and its payload matter more
 * and the row would otherwise overrun the measured table budget.
 */
export const auditCols: Record<'created' | 'event' | 'payload', ListColumn> = {
	created: {
		id: 'created',
		label: m.admin_maintenance_col_time(),
		width: 'w-36',
		hideBelow: 'md'
	},
	event: { id: 'event', label: m.admin_maintenance_col_event(), width: 'w-32' },
	payload: { id: 'payload', label: m.admin_maintenance_col_payload(), width: 'min-w-32' }
};

export const auditColumns = Object.values(auditCols);

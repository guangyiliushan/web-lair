// Shared form-ingress helpers for the maintenance pages: the editor
// forms submit multipart bodies, which normalize line endings to CRLF (HTML
// spec; undici proves it in tests) while user files stay LF - fold back at
// the ingress. `baseHash` rides as '' for "no user file yet" (null).

import { m } from '$lib/paraglide/messages';

export function parseBaseHash(raw: FormDataEntryValue | null): string | null {
	const value = (raw ?? '').toString().trim();
	return value === '' ? null : value;
}

export function parseCode(form: FormData): string {
	const raw = (form.get('code') ?? '').toString();
	return raw.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

/** Ledger status whitelist - shared by the server load and the page, so the two
 * copies cannot drift. */
export const RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'skipped'] as const;

/** Shared run/typecheck status labels (lazy: resolved per call, never frozen). */
export const RUN_LABELS: Record<string, () => string> = {
	queued: () => m.admin_maintenance_status_queued(),
	running: () => m.admin_maintenance_status_running(),
	succeeded: () => m.admin_maintenance_status_succeeded(),
	failed: () => m.admin_maintenance_status_failed(),
	skipped: () => m.admin_maintenance_status_skipped()
};

/** Typecheck badge variant: a failed RUN is not a failed CHECK, and a
 * queued check must not render as a red failure. */
export function typecheckVariant(check: {
	status: string;
	summary: { ok?: boolean } | null;
}): 'default' | 'secondary' | 'destructive' | 'outline' {
	if (check.status === 'queued') return 'outline';
	if (check.status === 'running') return 'secondary';
	if (check.status === 'failed') return 'destructive';
	if (check.summary?.ok) return 'default';
	return 'destructive';
}

export function typecheckLabel(check: {
	status: string;
	summary: { ok?: boolean } | null;
}): string {
	if (check.status === 'failed') return m.admin_maintenance_status_failed();
	if (check.summary?.ok) return m.admin_maintenance_check_passed();
	if (check.status === 'succeeded') return m.admin_maintenance_check_not_passed();
	return RUN_LABELS[check.status]?.() ?? check.status;
}

/** Payload keys of the maintenance actions' fail() results. */
export interface MaintenanceFlashForm {
	error?: string;
	queued?: boolean;
	name?: string;
	deduplicated?: boolean;
	scheduleChanged?: boolean;
	scheduleAction?: string;
	enabled?: boolean;
	watermarkReset?: boolean;
	scheduleSameJob?: number;
}

/** Flash copy for the maintenance list page. Pure, so the wording and the action
 * dispatch are pinned by tests: `form.status` never exists, the payload keys are
 * the only signal. */
export function maintenanceFlash(
	form: MaintenanceFlashForm | null | undefined
): { kind: 'ok' | 'error'; text: string } | null {
	if (!form) return null;
	if (typeof form.error === 'string') return { kind: 'error', text: form.error };
	if (form.queued) {
		return {
			kind: 'ok',
			text: `${m.admin_maintenance_queued({ name: String(form.name) })}${form.deduplicated ? m.admin_maintenance_queued_dedup() : ''}${m.admin_maintenance_queued_suffix()}`
		};
	}
	if (form.scheduleChanged) {
		const action = form.scheduleAction;
		const text =
			action === 'create'
				? `${m.admin_maintenance_flash_added()}${
						form.scheduleSameJob && form.scheduleSameJob > 0
							? ` ${m.admin_maintenance_warn_same_job({ count: String(form.scheduleSameJob) })}`
							: ''
					}`
				: action === 'delete'
					? m.admin_maintenance_flash_deleted()
					: action === 'toggle'
						? form.enabled
							? m.admin_maintenance_flash_enabled()
							: m.admin_maintenance_flash_disabled()
						: form.watermarkReset
							? m.admin_maintenance_flash_updated_reset()
							: m.admin_maintenance_flash_updated();
		return { kind: 'ok', text };
	}
	return null;
}

/** Badge variant for a run status: shared by the ledger rows and the
 * per-script "last run" badge so the two can never disagree. */
export function runStatusVariant(
	status: string
): 'default' | 'secondary' | 'destructive' | 'outline' {
	if (status === 'failed') return 'destructive';
	if (status === 'succeeded') return 'default';
	if (status === 'running') return 'secondary';
	return 'outline';
}

/** Wall-clock duration of a finished run; an unfinished or clock-skewed row
 * reads '—' instead of a negative number. */
export function runDurationLabel(run: {
	startedAt: Date | string | null;
	finishedAt: Date | string | null;
}): string {
	if (!run.startedAt || !run.finishedAt) return '—';
	const ms = new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime();
	if (!Number.isFinite(ms) || ms < 0) return '—';
	return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** The three surfaces under /admin/maintenance, in tab order. */
export const MAINTENANCE_VIEWS = ['scripts', 'runs', 'audit'] as const;
export type MaintenanceView = (typeof MAINTENANCE_VIEWS)[number];

/**
 * Header tab strip: the three surfaces render as admin-header actions instead
 * of a page-level tab row, so the content gets that row's height back. Labels
 * are the short header form (the header action bar holds one-word verbs; the
 * page headings keep the long copy). `aria-current` marks the active surface,
 * and its `default` variant is the filled "you are here" chip.
 *
 * The editor (`/admin/maintenance/[name]`) and the create page keep their own
 * header actions - they are not tabs.
 */
export function maintenanceHeaderActions(
	active: MaintenanceView
): NonNullable<App.PageData['headerActions']> {
	const tabs: Record<MaintenanceView, { label: () => string; iconName: string; href: string }> = {
		scripts: {
			label: m.admin_maintenance_tab_scripts,
			iconName: 'tool',
			href: '/admin/maintenance'
		},
		runs: {
			label: m.admin_maintenance_tab_runs,
			iconName: 'chart-bar',
			href: '/admin/maintenance/runs'
		},
		audit: {
			label: m.admin_maintenance_tab_audit,
			iconName: 'file-text',
			href: '/admin/maintenance/audit'
		}
	};
	return MAINTENANCE_VIEWS.map((view) => {
		const tab = tabs[view];
		const current = view === active;
		return {
			label: tab.label(),
			iconName: tab.iconName,
			href: tab.href,
			variant: current ? ('default' as const) : ('outline' as const),
			ariaCurrent: current ? ('page' as const) : undefined
		};
	});
}

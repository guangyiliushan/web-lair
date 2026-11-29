import { describe, expect, it } from 'vitest';
import {
	maintenanceFlash,
	RUN_LABELS,
	RUN_STATUSES,
	runDurationLabel,
	runStatusVariant,
	typecheckLabel,
	typecheckVariant
} from './maintenance-form-utils';
import { overwriteGetLocale } from '$lib/paraglide/runtime';

// The flash copy and run labels come from the message catalog; pin the locale
// so assertions stay in sync with the zh-cn catalog (same convention as the
// e2e fixtures that assert Chinese copy).
overwriteGetLocale(() => 'zh-cn');

/**
 * Pure-function pins for the maintenance pages: the flash wording/action
 * dispatch, the payload-key failure signal, the shared run-status presentation
 * and the typecheck badge mapping (a queued check must not render as a red
 * failure).
 */

describe('run status presentation', () => {
	it('maps a status to the badge variant shared by the card and the ledger', () => {
		expect(runStatusVariant('failed')).toBe('destructive');
		expect(runStatusVariant('succeeded')).toBe('default');
		expect(runStatusVariant('running')).toBe('secondary');
		expect(runStatusVariant('queued')).toBe('outline');
		expect(runStatusVariant('skipped')).toBe('outline');
	});

	it('formats a finished duration and refuses unfinished or clock-skewed rows', () => {
		const start = new Date('2026-01-01T00:00:00Z');
		expect(
			runDurationLabel({ startedAt: start, finishedAt: new Date(start.getTime() + 850) })
		).toBe('850ms');
		expect(
			runDurationLabel({ startedAt: start, finishedAt: new Date(start.getTime() + 12_300) })
		).toBe('12.3s');
		expect(runDurationLabel({ startedAt: start, finishedAt: null })).toBe('—');
		expect(runDurationLabel({ startedAt: null, finishedAt: start })).toBe('—');
		expect(runDurationLabel({ startedAt: start, finishedAt: new Date(start.getTime() - 1) })).toBe(
			'—'
		);
	});
});

describe('maintenanceFlash', () => {
	it('is null without a form result', () => {
		expect(maintenanceFlash(null)).toBeNull();
		expect(maintenanceFlash(undefined)).toBeNull();
		expect(maintenanceFlash({})).toBeNull();
	});

	it('renders an error from the payload key, not a status field', () => {
		expect(maintenanceFlash({ error: '该任务已有一条相同 cron 的调度' })).toEqual({
			kind: 'error',
			text: '该任务已有一条相同 cron 的调度'
		});
	});

	it('renders the queued notice with and without dedup', () => {
		expect(maintenanceFlash({ queued: true, name: 'links.check' })).toEqual({
			kind: 'ok',
			text: '已排队：links.check——≤1 分钟内执行'
		});
		expect(maintenanceFlash({ queued: true, name: 'links.check', deduplicated: true })).toEqual({
			kind: 'ok',
			text: '已排队：links.check（已有同任务在队列，未重复入队）——≤1 分钟内执行'
		});
	});

	it('renders every schedule verb; the watermark suffix appears only when reset', () => {
		expect(maintenanceFlash({ scheduleChanged: true, scheduleAction: 'create' })).toEqual({
			kind: 'ok',
			text: '已添加调度'
		});
		expect(maintenanceFlash({ scheduleChanged: true, scheduleAction: 'delete' })).toEqual({
			kind: 'ok',
			text: '调度已删除'
		});
		expect(
			maintenanceFlash({ scheduleChanged: true, scheduleAction: 'toggle', enabled: true })
		).toEqual({ kind: 'ok', text: '调度已启用（水位已重置为当前时间）' });
		expect(
			maintenanceFlash({ scheduleChanged: true, scheduleAction: 'toggle', enabled: false })
		).toEqual({ kind: 'ok', text: '调度已停用' });
		expect(
			maintenanceFlash({ scheduleChanged: true, scheduleAction: 'update', watermarkReset: true })
		).toEqual({ kind: 'ok', text: '调度已更新（水位已重置为当前时间）' });
		expect(
			maintenanceFlash({ scheduleChanged: true, scheduleAction: 'update', watermarkReset: false })
		).toEqual({ kind: 'ok', text: '调度已更新' });
	});

	it('warns when the job already has an enabled schedule (F-9)', () => {
		// Multiple schedules per job are legal; the flash must say the job now
		// has two cadences instead of letting the operator find out later.
		expect(
			maintenanceFlash({ scheduleChanged: true, scheduleAction: 'create', scheduleSameJob: 1 })
		).toEqual({ kind: 'ok', text: '已添加调度 该任务另有 1 条启用调度，将按各自节奏分别执行。' });
		expect(
			maintenanceFlash({ scheduleChanged: true, scheduleAction: 'create', scheduleSameJob: 0 })
		).toEqual({ kind: 'ok', text: '已添加调度' });
	});
});

describe('typecheck badge mapping', () => {
	it('queued/running are not failures', () => {
		expect(typecheckVariant({ status: 'queued', summary: null })).toBe('outline');
		expect(typecheckLabel({ status: 'queued', summary: null })).toBe('排队中');
		expect(typecheckVariant({ status: 'running', summary: null })).toBe('secondary');
		expect(typecheckLabel({ status: 'running', summary: null })).toBe('运行中');
	});

	it('a failed RUN reads 失败; a completed check reads 通过/未通过', () => {
		expect(typecheckVariant({ status: 'failed', summary: null })).toBe('destructive');
		expect(typecheckLabel({ status: 'failed', summary: null })).toBe('失败');
		expect(typecheckVariant({ status: 'succeeded', summary: { ok: true } })).toBe('default');
		expect(typecheckLabel({ status: 'succeeded', summary: { ok: true } })).toBe('通过');
		expect(typecheckVariant({ status: 'succeeded', summary: { ok: false } })).toBe('destructive');
		expect(typecheckLabel({ status: 'succeeded', summary: { ok: false } })).toBe('未通过');
	});

	it('exposes Chinese run labels for the ledger and the filter select', () => {
		expect(RUN_LABELS.queued?.()).toBe('排队中');
		expect(RUN_LABELS.skipped?.()).toBe('跳过');
		expect(RUN_STATUSES).toContain('failed');
	});
});

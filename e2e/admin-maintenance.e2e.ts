import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { zhCnLocale } from './locale-fixture';
import { psql } from './support';

/**
 * Acceptance: the maintenance surface against the real database - list
 * render (registry ∪ job_scripts ∪ FS fallback), the create → editor → delete
 * lifecycle of a user-only job, the save gate's line-numbered rejection,
 * schedule CRUD, the save-and-run enqueue, and the webhook retry button. No
 * drain process runs here: a queued row staying queued IS the observable
 * evidence (tick semantics live in jobs verify).
 *
 * The live surface writes `job_scripts` only, so the storage
 * assertions are DB reads: a save must show up as a row (and in the editor),
 * a rejected save must leave `content_hash` untouched, and a delete must drop
 * the row. Everything is marker-prefixed (`e2e-jobs-*`): rows are deleted by
 * prefix and the legacy `$DATA_DIR/jobs` fixtures are still swept so an
 * `auto`-mode FS fallback cannot shadow the DB fixture under test.
 */

const JOB = 'e2e-jobs-task';
const CRON = '*/30 * * * *';
const HOOK = 'e2e-jobs-hook';
// Same resolver contract as the app : an explicit DATA_DIR
// wins (absolute or cwd-relative), otherwise the dev default <repo>/data.
const DATA_DIR = process.env.DATA_DIR?.trim()
	? resolve(process.cwd(), process.env.DATA_DIR.trim())
	: join(process.cwd(), 'data');
const JOBS_DIR = join(DATA_DIR, 'jobs');

/** sha256 of a source string - the digest `job_scripts.content_hash` holds. */
function scriptHash(code: string): string {
	return createHash('sha256').update(code, 'utf8').digest('hex');
}

/** Current `content_hash` of a stored script ('' when there is no row). */
function storedHash(name: string = JOB): string {
	return psql(`select content_hash from job_scripts where name = '${name}'`);
}

/** Rows in `job_scripts` for a name - the save/delete effect, without the FS. */
function storedRowCount(name: string = JOB): string {
	return psql(`select count(*) from job_scripts where name = '${name}'`);
}

/**
 * Insert or replace a script row directly: the "someone else changed it"
 * fixture the editor's optimistic lock has to notice. `code` is single-line
 * in practice; the quote escape keeps the spec safe if that changes.
 */
function writeScriptRow(name: string, code: string): void {
	psql(
		`insert into job_scripts (name, code, content_hash) values ('${name}', '${code.replace(/'/g, "''")}', '${scriptHash(code)}') ` +
			`on conflict (name) do update set code = excluded.code, content_hash = excluded.content_hash, updated_at = now()`
	);
}

/**
 * Open the card's "add schedule" disclosure only when it is closed. The form
 * submits through `use:enhance`, so the page no longer reloads and the
 * `<details>` stays open across a submit - an unconditional summary click
 * would collapse it and hide the fields the next assertion needs.
 */
async function openAddSchedule(card: Locator): Promise<void> {
	const cron = card.getByPlaceholder('0 4 * * *');
	if (!(await cron.isVisible())) {
		await card.locator('summary', { hasText: '添加调度…' }).click({ timeout: 5000 });
	}
	await expect(cron).toBeVisible({ timeout: 5000 });
}

function jobFilePath(): string {
	return join(JOBS_DIR, `${JOB}.ts`);
}

function jobSidecarPath(): string {
	return join(JOBS_DIR, '.meta', `${JOB}.json`);
}

// The builtin-fork fixture (test 9): a user copy of jobs.prune created and
// removed around the case.
function pruneFilePath(): string {
	return join(JOBS_DIR, 'jobs-prune.ts');
}

function pruneSidecarPath(): string {
	return join(JOBS_DIR, '.meta', 'jobs-prune.json');
}

/**
 * Legacy leftovers only: the live surface no longer writes this directory,
 * but an unimported file would still win `auto` mode's FS fallback when no
 * row exists (the fork fixture needs the SHIPPED builtin, not a stale copy).
 */
function cleanupFs(): void {
	rmSync(jobFilePath(), { force: true });
	rmSync(jobSidecarPath(), { force: true });
	rmSync(pruneFilePath(), { force: true });
	rmSync(pruneSidecarPath(), { force: true });
}

function cleanupDb(): void {
	psql(`delete from job_scripts where name like 'e2e-jobs-%' or name = 'jobs.prune'`);
	psql(`delete from job_schedules where job like 'e2e-jobs-%'`);
	psql(
		`delete from activities where payload->>'name' = 'jobs.prune' and created_at > now() - interval '2 hours'`
	);
	psql(`delete from job_runs where job like 'e2e-jobs-%'`);
	psql(
		`delete from activities where payload->>'name' like 'e2e-jobs-%' or payload->>'job' like 'e2e-jobs-%'`
	);
	psql(`delete from webhooks where name = '${HOOK}'`);
}

test.describe.configure({ mode: 'serial', timeout: 240_000 });
test.use(zhCnLocale);

test.beforeAll(() => {
	cleanupDb();
	cleanupFs();
	psql(
		`insert into webhooks (name, payload_url, events, secret, is_enabled) values ('${HOOK}', 'https://example.com/e2e-hook', '{comment.created}', 'e2e-secret', true)`
	);
	const hookId = psql(`select id from webhooks where name = '${HOOK}'`);
	psql(
		`insert into webhook_deliveries (webhook_id, event, payload, status, response_code, error) values ('${hookId}', 'comment.created', '{"e2e":true}', 'failed', 500, 'e2e 夹具：模拟投递失败')`
	);
});

test.afterAll(async () => {
	cleanupDb();
	cleanupFs();
	// A late-landing POST must not outlive the cleanup (observed once when a
	// cold save was abandoned mid-navigation): settle, then clean again.
	await new Promise((resolve) => setTimeout(resolve, 2000));
	cleanupDb();
	cleanupFs();
});

test.describe('maintenance (admin)', () => {
	test('the three surfaces are their own routes behind the header tabs', async ({ page }) => {
		await page.goto('/admin/maintenance');
		await expect(
			page.locator('[data-slot="script-card"]').filter({ hasText: 'jobs.prune' })
		).toBeVisible({
			timeout: 20_000
		});
		await expect(
			page.locator('[data-slot="script-card"]').filter({ hasText: 'system.resources' })
		).toBeVisible();

		// The tab strip lives in the admin header (it replaced the "visit site"
		// action here), so no page-level row costs vertical space. Each tab is a
		// real link and the active one carries aria-current.
		const header = page.locator('header');
		await expect(header.getByRole('link', { name: '脚本' })).toHaveAttribute(
			'aria-current',
			'page'
		);
		await header.getByRole('link', { name: '运行台账' }).click();
		await expect(page).toHaveURL(/\/admin\/maintenance\/runs$/);
		await expect(header.getByRole('link', { name: '运行台账' })).toHaveAttribute(
			'aria-current',
			'page'
		);
		await expect(page.getByRole('heading', { name: '运行台账' })).toBeVisible();

		await header.getByRole('link', { name: '审计' }).click();
		await expect(page).toHaveURL(/\/admin\/maintenance\/audit$/);
		await expect(page.getByRole('heading', { name: '审计' })).toBeVisible();
	});

	test('create a user job, land on its editor, then find it in the list', async ({ page }) => {
		await page.goto('/admin/maintenance/new');
		await page.getByLabel(/任务名/).fill(JOB);
		// The first save in a fresh server process runs the gate's cold module
		// init (~10s, longer under load): one click with a generous navigation
		// budget, then poll for the landing (never abandon the POST mid-navigation).
		await page.getByRole('button', { name: '保存', exact: true }).click({ timeout: 60_000 });
		// The POST is now fetch-based (use:enhance), so the click resolves
		// immediately and THIS poll carries the whole cold gate init (~10s
		// warm, minutes under load) - keep the budget generous.
		await expect
			.poll(() => new URL(page.url()).pathname, { timeout: 90_000 })
			.toBe(`/admin/maintenance/${JOB}`);
		// The row is the save's storage effect: one script with the template,
		// and the editor re-seeded from it (a DB-only write that the FS path
		// used to hide behind a file).
		expect(
			psql(
				`select count(*) from job_scripts where name = '${JOB}' and code like '%hello from a new job%'`
			)
		).toBe('1');
		await expect(page.locator('.cm-content')).toContainText('hello from a new job', {
			timeout: 20_000
		});
		// Then the list shows the user badge (source comes from the row).
		await page.goto('/admin/maintenance');
		await expect(
			page.locator('[data-slot="script-card"]').filter({ hasText: JOB }).getByText('用户')
		).toBeVisible({ timeout: 20_000 });
	});

	test('save gate rejects an enum with line info and keeps the stored script', async ({ page }) => {
		const hashBefore = storedHash();
		expect(hashBefore).toMatch(/^[0-9a-f]{64}$/);
		await page.goto(`/admin/maintenance/${JOB}`);
		await expect(async () => {
			await page.locator('.cm-content').click({ timeout: 5000 });
			await page.keyboard.press('ControlOrMeta+a');
			await page.keyboard.type('enum E { A }\n');
			await page.getByRole('button', { name: '保存', exact: true }).click({ timeout: 5000 });
			await expect(page.locator('[data-slot="gate-errors"]')).toBeVisible({ timeout: 5000 });
		}).toPass({ timeout: 30_000 });
		await expect(page.locator('[data-slot="gate-errors"]')).toContainText('1:6');
		// The rejected save wrote nothing: the row still carries the template
		// (content_hash unchanged, not just row existence).
		expect(storedHash()).toBe(hashBefore);
		expect(
			psql(
				`select count(*) from job_scripts where name = '${JOB}' and code like '%hello from a new job%'`
			)
		).toBe('1');
	});

	test('schedule CRUD: add → disable → delete through the card', async ({ page }) => {
		await page.goto('/admin/maintenance');
		const card = page.locator('[data-slot="script-card"]').filter({ hasText: JOB });
		await expect(async () => {
			await openAddSchedule(card);
			await card.getByPlaceholder('0 4 * * *').fill(CRON);
			await card.getByRole('button', { name: '添加' }).click({ timeout: 5000 });
			await expect(card.locator('[data-slot="schedule-row"]')).toContainText(CRON, {
				timeout: 5000
			});
		}).toPass({ timeout: 30_000 });
		expect(psql(`select count(*) from job_schedules where job = '${JOB}'`)).toBe('1');

		// A duplicate create answers 409 and the flash SHOWS it (failures
		// must be visible, not just returned).
		await expect(async () => {
			await openAddSchedule(card);
			await card.getByPlaceholder('0 4 * * *').fill(CRON);
			await card.getByRole('button', { name: '添加' }).click({ timeout: 5000 });
			await expect(page.locator('[data-slot="maintenance-flash"]')).toContainText(
				'该任务已有一条相同 cron 的调度',
				{ timeout: 5000 }
			);
		}).toPass({ timeout: 30_000 });
		expect(psql(`select count(*) from job_schedules where job = '${JOB}'`)).toBe('1');

		const row = card.locator('[data-slot="schedule-row"]').filter({ hasText: CRON });
		await expect(async () => {
			await row.getByRole('button', { name: '停用' }).click({ timeout: 5000 });
			// The toggle button flips to the "启用" label only once is_enabled=false; the
			// badge alone would also match the pre-click button text.
			await expect(row.getByRole('button', { name: '启用' })).toBeVisible({ timeout: 5000 });
		}).toPass({ timeout: 30_000 });
		expect(psql(`select is_enabled from job_schedules where job = '${JOB}'`)).toBe('f');

		await expect(async () => {
			await row.getByRole('button', { name: '删除' }).click({ timeout: 5000 });
			await expect(
				card.locator('[data-slot="schedule-row"]').filter({ hasText: CRON })
			).toHaveCount(0, {
				timeout: 5000
			});
		}).toPass({ timeout: 30_000 });
		expect(psql(`select count(*) from job_schedules where job = '${JOB}'`)).toBe('0');
	});

	test('保存并试运行 queues a manual run visible in the ledger', async ({ page }) => {
		await page.goto(`/admin/maintenance/${JOB}`);
		await page.getByRole('button', { name: '保存并试运行' }).click({ timeout: 30_000 });
		await expect
			.poll(() => new URL(page.url()).pathname, { timeout: 60_000 })
			.toBe('/admin/maintenance');
		expect(
			psql(`select status from job_runs where job = '${JOB}' order by created_at desc limit 1`)
		).toBe('queued');
		// The card answers "did it queue" in place — no ledger trip needed.
		const card = page.locator('[data-slot="script-card"]').filter({ hasText: JOB });
		await expect(card.getByText('上次运行')).toBeVisible({ timeout: 20_000 });
		await expect(card.getByText('排队中')).toBeVisible();
		// And the ledger is one URL away.
		await page.goto(`/admin/maintenance/runs?job=${JOB}`);
		await expect(page.locator('[data-slot="run-row"]').first()).toContainText(JOB, {
			timeout: 20_000
		});
	});

	test('delete lifecycle removes the row, its schedule and the queued row', async ({ page }) => {
		// Re-create a schedule so the delete cascade has something to clean.
		psql(
			`insert into job_schedules (job, cron_expr, tz, is_enabled, last_due_at) values ('${JOB}', '${CRON}', 'Etc/UTC', true, now())`
		);
		await page.goto(`/admin/maintenance/${JOB}`);
		await expect(async () => {
			await page.getByRole('button', { name: '删除', exact: true }).click({ timeout: 5000 });
			await page
				.getByRole('alertdialog')
				.getByRole('button', { name: '删除' })
				.click({ timeout: 5000 });
			await expect
				.poll(() => new URL(page.url()).pathname, { timeout: 5000 })
				.toBe('/admin/maintenance');
		}).toPass({ timeout: 60_000 });
		expect(storedRowCount()).toBe('0');
		expect(psql(`select count(*) from job_schedules where job = '${JOB}'`)).toBe('0');
		expect(psql(`select count(*) from job_runs where job = '${JOB}' and status = 'queued'`)).toBe(
			'0'
		);
		await expect(page.locator('[data-slot="script-card"]').filter({ hasText: JOB })).toHaveCount(
			0,
			{ timeout: 20_000 }
		);
	});

	test('webhook retry re-queues the same failed delivery row', async ({ page }) => {
		const failedId = psql(
			`select d.id from webhook_deliveries d join webhooks w on w.id = d.webhook_id where w.name = '${HOOK}' and d.status = 'failed' limit 1`
		);
		expect(failedId).toMatch(/^[0-9a-f-]{36}$/);
		await page.goto('/admin/settings/notifications');
		await expect(page.getByRole('heading', { name: 'Webhooks' })).toBeVisible({ timeout: 20_000 });
		const row = page
			.locator('[data-slot="delivery-row"]')
			// The settings shell renders mobile and desktop branches (one is
			// display:none); CSS selectors hit both - scope to the visible copy.
			.filter({ visible: true })
			.filter({ hasText: HOOK });
		await expect(row).toBeVisible({ timeout: 20_000 });
		await expect(async () => {
			await row.getByRole('button', { name: '重投' }).click({ timeout: 5000 });
			// Same double-render shadow: scope the flash to the visible copy.
			await expect(page.getByText(/已重投/).filter({ visible: true })).toBeVisible({
				timeout: 5000
			});
		}).toPass({ timeout: 30_000 });
		expect(
			psql(
				`select d.id from webhook_deliveries d join webhooks w on w.id = d.webhook_id where w.name = '${HOOK}' and d.status = 'queued'`
			)
		).toBe(failedId);
		// No copied row: the failed row itself was re-queued.
		expect(
			psql(
				`select count(*) from webhook_deliveries d join webhooks w on w.id = d.webhook_id where w.name = '${HOOK}'`
			)
		).toBe('1');
		// The fresh queued row renders without a retry button.
		const queuedRow = page
			.locator('[data-slot="delivery-row"]')
			.filter({ visible: true })
			.filter({ hasText: HOOK })
			.filter({ hasText: '排队' });
		await expect(queuedRow).toBeVisible({ timeout: 20_000 });
		await expect(queuedRow.getByRole('button', { name: '重投' })).toHaveCount(0);
	});
	test('a stale baseHash freezes the editor; 载入服务端最新 adopts the server state', async ({
		page
	}) => {
		// Fixture: the row exists as server-v1; the editor loads its hash. An
		// external write moves the ROW to server-v2 - the editor's save must
		// 409, freeze (no silent overwrite), and recover only through the
		// explicit reload (with use:enhance the buffer survives the rejected
		// save instead of a page reload adopting the new row). The external
		// write is a direct `job_scripts` update, the same "someone else
		// changed the script" shape the pre-DB spec staged with a second file
		// write.
		const v1 = 'export default { run() {} }; // server-v1\n';
		const v2 = 'export default { run() {} }; // server-v2\n';
		writeScriptRow(JOB, v1);
		await page.goto(`/admin/maintenance/${JOB}`);
		// .cm-content only exists after hydration + the editor's dynamic
		// import, so its visibility is also the hydration gate for the click.
		await expect(page.locator('.cm-content')).toContainText('server-v1', { timeout: 20_000 });
		writeScriptRow(JOB, v2);

		await page.getByRole('button', { name: '保存', exact: true }).click({ timeout: 10_000 });
		await expect(page.locator('[data-slot="maintenance-flash"]')).toContainText('保存已暂停', {
			timeout: 10_000
		});
		// The freeze disables both save buttons.
		await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
		// The buffer must NOT adopt the stored row.
		await expect(page.locator('.cm-content')).toContainText('server-v1');
		// The rejected save wrote nothing - the external v2 survives.
		expect(storedHash()).toBe(scriptHash(v2));
		expect(psql(`select code from job_scripts where name = '${JOB}'`)).toContain('server-v2');

		await page.getByRole('button', { name: /载入服务端最新/ }).click();
		await expect(page.locator('[data-slot="maintenance-flash"]')).toHaveCount(0, {
			timeout: 10_000
		});
		await expect(page.locator('.cm-content')).toContainText('server-v2', { timeout: 10_000 });
		await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
	});
	test('forking a builtin keeps the saved flash through the invalidation', async ({ page }) => {
		// No user copy of jobs.prune in either store: the editor shows the
		// shipped builtin, and the first save forks it (created+forked) - the
		// one path that triggers the created/forked invalidation, whose
		// ordering must preserve the flash. The FS sweep covers legacy
		// leftovers; the row delete is the fixture that matters now.
		rmSync(pruneFilePath(), { force: true });
		rmSync(pruneSidecarPath(), { force: true });
		psql(`delete from job_scripts where name = 'jobs.prune'`);
		await page.goto('/admin/maintenance/jobs.prune');
		// CodeMirror virtualizes: only the top viewport renders, so gate on
		// a line that is certainly visible (the #jobs-sdk import head).
		await expect(page.locator('.cm-content')).toContainText('jobs-sdk', {
			timeout: 20_000
		});

		await page.getByRole('button', { name: '保存', exact: true }).click({ timeout: 10_000 });
		await expect(page.locator('[data-slot="maintenance-flash"]')).toContainText('已保存', {
			timeout: 60_000
		});
		// The fork is a row that records the builtin it came from.
		expect(
			psql(
				`select count(*) from job_scripts where name = 'jobs.prune' and builtin_hash is not null`
			)
		).toBe('1');
		// A stale form would be cleared by the invalidation; after the settle
		// delay the flash must still be there (kit#13825 ordering).
		await page.waitForTimeout(1500);
		await expect(page.locator('[data-slot="maintenance-flash"]')).toContainText('已保存');
		await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
	});
});

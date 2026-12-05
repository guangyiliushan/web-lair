import { expect, test, type Page } from '@playwright/test';
import { expectNoCriticalAxe, psql } from './support';
import { zhCnLocale } from './locale-fixture';

/**
 * The post settings panel: every control keeps its accessible name after the
 * label moved beside it, the panel passes the project axe gate, and the related
 * posts picker keeps its ordered multi-select contract (select, keep the draft
 * across a close, save closes it).
 *
 * The localhost origin auto-authenticates as the site owner (TAILSCALE_ALLOW_LOOPBACK).
 */
const POST_ID = '00000000-0000-7000-8000-000000000060';
const CANDIDATE_A_ID = '00000000-0000-7000-8000-000000000061';
const CANDIDATE_B_ID = '00000000-0000-7000-8000-000000000062';
const CATEGORY_ID = '00000000-0000-7000-8000-00000000005f';
const CATEGORY_SLUG = 'e2e-settings-cat';

// Copy from messages/{nav,admin}/zh-cn.json — the spec pins zh-cn so the names are stable.
const NAME_GRID = '文章设置';
const NAME_CATEGORY = '分类';
const NAME_TAGS = '标签';
const NAME_AI_ORIGIN = 'AI 来源';
const NAME_AI_HELP = 'AI 参与';
const NAME_SUMMARY = '摘要';
const NAME_RELATED = '相关阅读';
const SAVE_RELATED = '保存相关阅读';
const UNSAVED = '未保存';

test.use(zhCnLocale);
test.describe.configure({ timeout: 120_000 });

/** Both edges cascade from `posts`, so dropping the rows is enough. */
function cleanup(): void {
	psql(`delete from posts where id in ('${POST_ID}', '${CANDIDATE_A_ID}', '${CANDIDATE_B_ID}')`);
	psql(`delete from categories where id = '${CATEGORY_ID}' or slug = '${CATEGORY_SLUG}'`);
}

test.beforeAll(() => {
	cleanup();
	psql(
		`insert into categories (id, name, slug) values ('${CATEGORY_ID}', 'E2E Settings Cat', '${CATEGORY_SLUG}')
		 on conflict (id) do update set name = excluded.name, slug = excluded.slug`
	);
	psql(
		`insert into posts (id, title, slug, category_id) values
		 ('${POST_ID}', 'E2E Settings Post', 'e2e-settings-post', '${CATEGORY_ID}'),
		 ('${CANDIDATE_A_ID}', 'E2E Related Alpha', 'e2e-related-alpha', '${CATEGORY_ID}'),
		 ('${CANDIDATE_B_ID}', 'E2E Related Beta', 'e2e-related-beta', '${CATEGORY_ID}')`
	);
});

test.afterAll(() => {
	cleanup();
});

async function openSettings(page: Page): Promise<void> {
	await page.goto(`/admin/posts/edit?id=${POST_ID}`);
	const toggle = page.getByTestId('post-settings-toggle');
	await expect(toggle).toBeVisible();
	// The first click can land before hydration attaches the handler, so retry
	// until the panel actually reports itself open.
	await expect(async () => {
		if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
		await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 1500 });
	}).toPass({ timeout: 15_000 });
	await expect(page.getByTestId('post-related-trigger')).toBeVisible();
}

test('the settings grid keeps every control named and passes axe', async ({ page }) => {
	await openSettings(page);

	const grid = page.getByRole('group', { name: NAME_GRID });
	await expect(grid).toBeVisible();
	await expect(grid.getByLabel(NAME_CATEGORY, { exact: true })).toBeVisible();
	await expect(grid.getByLabel(NAME_TAGS, { exact: true })).toBeVisible();
	await expect(grid.getByLabel(NAME_AI_ORIGIN, { exact: true })).toBeVisible();
	await expect(grid.getByLabel(NAME_AI_HELP, { exact: true })).toBeVisible();
	await expect(grid.getByLabel(NAME_SUMMARY, { exact: true })).toBeVisible();

	await expectNoCriticalAxe(page, 'admin-post-settings');
});

test('the license picker is a shadcn combobox, not a native select', async ({ page }) => {
	await openSettings(page);
	await page.getByTestId('post-license-trigger').click();

	const panel = page.locator('[data-slot="popover-content"]');
	await expect(panel).toBeVisible();
	await expect(panel.locator('select')).toHaveCount(0);

	const combobox = panel.locator('[data-slot="select-trigger"]');
	await expect(combobox).toHaveAttribute('role', 'combobox');
	await combobox.click();
	// inherit + off + 5 CC + CC0 + 8 SPDX + reserved
	await expect(page.locator('[data-slot="select-item"]')).toHaveCount(17);

	await expectNoCriticalAxe(page, 'admin-post-settings-license');
});

test('a long option list stays inside the viewport and its last row is reachable', async ({
	page
}) => {
	// Short viewport: the license list (17 rows) is taller than the space below
	// the trigger, which is exactly where it used to render past the edge.
	await page.setViewportSize({ width: 1280, height: 520 });
	await openSettings(page);
	await page.getByTestId('post-license-trigger').click();

	const panel = page.locator('[data-slot="popover-content"]');
	await expect(panel).toBeVisible();
	await panel.locator('[data-slot="select-trigger"]').click();

	const content = page.locator('[data-slot="select-content"]');
	await expect(content).toBeVisible();
	// The open transition (zoom-in-95) scales the box for ~100ms; measure after.
	await page.waitForTimeout(300);
	const viewport = page.viewportSize();
	const box = await content.boundingBox();
	expect(box).not.toBeNull();
	expect(box!.y).toBeGreaterThanOrEqual(0);
	expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);

	// Keyboard path: walking past the visible window must keep the highlighted
	// row on screen (bits-ui scrolls it with `scrollIntoView`, which reaches the
	// listbox that actually scrolls).
	for (let i = 0; i < 14; i++) await page.keyboard.press('ArrowDown');
	await page.waitForTimeout(300);
	const highlighted = await page.evaluate(() => {
		const c = document.querySelector('[data-slot="select-content"]');
		const hl = c?.querySelector('[data-highlighted]');
		if (!c || !hl) return null;
		const list = c.getBoundingClientRect();
		const row = hl.getBoundingClientRect();
		return {
			label: hl.textContent?.trim(),
			inside: row.top >= list.top - 1 && row.bottom <= list.bottom + 1,
			scrolled: c.scrollTop > 0
		};
	});
	expect(highlighted?.scrolled).toBe(true);
	expect(highlighted?.inside).toBe(true);

	await page.keyboard.press('Enter');
	await expect(page.locator('[data-slot="select-content"]')).toHaveCount(0);
	await expect(panel.locator('[data-slot="select-trigger"]')).toContainText(highlighted!.label!);

	// Pointer path: reopen and pick the last row, which only exists below the
	// fold. It must be reachable by scrolling and actually clickable (no
	// floating wrapper swallowing the click).
	await panel.locator('[data-slot="select-trigger"]').click();
	const last = page.locator('[data-slot="select-item"]').last();
	await expect(last).toContainText('保留所有权利');
	await last.click();
	await expect(page.locator('[data-slot="select-content"]')).toHaveCount(0);
	await expect(panel.locator('[data-slot="select-trigger"]')).toContainText('保留所有权利');
});

test('related posts: multi-select survives a close and saving closes the popover', async ({
	page
}) => {
	await openSettings(page);

	const trigger = page.getByTestId('post-related-trigger');
	await expect(trigger).toHaveAccessibleName(`${NAME_RELATED} 0/6`);

	await trigger.click();
	const dialog = page.getByRole('dialog', { name: NAME_RELATED });
	await expect(dialog).toBeVisible();
	await expectNoCriticalAxe(page, 'admin-post-settings-related');

	// `check()` would re-resolve after the pick moves the row into the ordered
	// list; clicking the candidate row is the stable interaction.
	await dialog.getByTestId('post-related-candidates').locator('label').first().click();
	await expect(trigger).toHaveAccessibleName(`${NAME_RELATED} 1/6 · ${UNSAVED}`);

	// Escape must not drop the draft: the unsaved marker follows it out.
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await expect(trigger).toHaveAccessibleName(`${NAME_RELATED} 1/6 · ${UNSAVED}`);

	await trigger.click();
	await dialog.getByRole('button', { name: SAVE_RELATED }).click();
	await expect(dialog).toBeHidden();
	await expect(trigger).toHaveAccessibleName(`${NAME_RELATED} 1/6`);

	expect(psql(`select count(*) from post_related_posts where post_id = '${POST_ID}'`)).toBe('1');
});

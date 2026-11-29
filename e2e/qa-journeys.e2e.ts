import { expect, test, type Page } from '@playwright/test';
import { bootstrapReader, ORIGIN, psql } from './support';
import { zhCnLocale } from './locale-fixture';

/**
 * QA harness — 15 core journeys against the production preview and the
 * `local_e2e` database.
 *
 * These are deliberately thinner than the feature specs: each journey proves
 * the chain a real visitor/owner walks (navigate → act → observable result)
 * and leaves a one-line evidence record, so the suite has a single smoke gate that
 * fails loudly when a surface breaks, without duplicating every feature spec's
 * deep assertions.
 *
 * Preconditions (documented in lanes/qa/STATUS.md):
 *   - preview on 4173 with DATABASE_URL=…/local_e2e and TAILSCALE_ALLOW_LOOPBACK=true
 *   - `web-lair-db-1`, `web-lair-valkey-1`, `web-lair-rustfs-1` up
 *   - `node e2e/qa-seed.ts` applied (fixed `qa-seed` fixtures)
 *
 * Writes are namespaced `qa-journey` and removed in beforeAll/afterAll; the
 * upload journey leaves one content-addressed 1×1 PNG object (dedup makes it a
 * no-op on rerun) and deletes its file row when unreferenced.
 */
const SEED_POST = '/posts/qa-seed-post';
const SEED_NOTE = '/notes/qa-seed-note';
const MARKER = 'qa-journey';
const PNG_B64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test.use(zhCnLocale);
test.describe.configure({ timeout: 180_000 }); // journeys are independent: one failure must not hide the rest

function cleanup() {
	psql(`delete from comments where text like '${MARKER}%'`);
	psql(`delete from subscriptions where email like '${MARKER}%'`);
	psql(
		`delete from file_references where ref_type = 'draft' and ref_id in (select id from drafts where title ilike '${MARKER}%')`
	);
	psql(`delete from drafts where title ilike '${MARKER}%'`);
	psql(`delete from slug_trackers where slug like '${MARKER}%'`);
	psql(
		`delete from file_references where ref_type = 'post' and ref_id in (select id from posts where slug like '${MARKER}%')`
	);
	psql(`delete from posts where slug like '${MARKER}%'`);
}

test.beforeAll(() => {
	cleanup();
	psql(`delete from comments where text = '${MARKER} 旅程评论'`);
});

test.afterAll(() => {
	cleanup();
});

/** A page counts as rendered when <main> exists and is visible. */
async function expectRendered(page: Page, path: string, status = 200) {
	const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
	expect(response?.status(), path).toBe(status);
	await expect(page.locator('main').first()).toBeVisible({ timeout: 20_000 });
}

test('1 首页：主导航与快捷入口', async ({ page }) => {
	await expectRendered(page, '/');
	await expect(page.locator('a[href*="/posts"]').first()).toBeVisible();
	await expect(page.locator('a[href*="/notes"]').first()).toBeVisible();
});

test('2 语言切换：zh-cn 前缀与 html lang', async ({ page }) => {
	// Bare `/{lang}` (e.g. /zh-cn) is a registered 404 by design: the language
	// root is not a de-localizable URL. Probe a real localized page instead.
	await expectRendered(page, '/zh-cn/about');
	await expect(page.locator('html')).toHaveAttribute('lang', /zh/i);
	await expectRendered(page, '/en/about');
	await expect(page.locator('html')).toHaveAttribute('lang', /en/i);
});

test('3 登录：管理员登录页渲染表单，受保护后台对可信回环身份自动放行', async ({ page }) => {
	// The login page is deliberately exempt from the loopback hand-off, so it
	// always renders the credential form (no silent auto-entry through 2FA).
	const login = await page.goto('/admin/secure-abc123/login', { waitUntil: 'domcontentloaded' });
	expect(login?.status()).toBe(200);
	await expect(page.locator('input[name="email"]')).toBeVisible({ timeout: 20_000 });
	await expect(page.locator('input[name="password"]')).toBeVisible();
	await expect(page.getByRole('button', { name: /建立管理员会话|Sign in/i })).toBeVisible();

	// Any other /admin path hands off to the tailscale plugin, which issues a
	// real session for the trusted loopback owner. That is the fixture-free
	// admin path every other admin journey relies on.
	const response = await page.goto('/admin', { waitUntil: 'domcontentloaded' });
	expect(response?.status()).toBe(200);
	await expect(page).toHaveURL(/\/admin(\/|$)/);
	await expect(page.locator('main').first()).toBeVisible({ timeout: 20_000 });
});

test('4 注册：缺少隐私同意时被前端校验拦下', async ({ page }) => {
	await expectRendered(page, '/register');
	const email = `${MARKER}-register@example.com`;
	await page.locator('input[name="name"]').fill('QA Journey');
	await page.locator('input[name="email"]').fill(email);
	await page.locator('input[name="password"]').fill('qa-journey-pass-1');
	await page.locator('input[name="confirmPassword"]').fill('qa-journey-pass-1');
	// The consent checkbox is `required`: Chromium blocks the submit natively
	// (no inline error node), so the observable contract is "still on the form,
	// no account row created".
	await expect(page.locator('input[name="privacyConsent"]')).toHaveAttribute('required', '');
	await page.getByRole('button', { name: /注册|创建账户|Create/i }).click();
	await page.waitForTimeout(800);
	expect(new URL(page.url()).pathname).toContain('/register');
	expect(psql(`select count(*) from "user" where email = '${email}'`)).toBe('0');
});

test('5 文章：列表 → 详情', async ({ page }) => {
	await expectRendered(page, '/posts');
	const link = page.locator(`a[href$="${SEED_POST}"]`).first();
	await expect(link).toBeVisible({ timeout: 20_000 });
	await link.click();
	await expect(page).toHaveURL(new RegExp(`${SEED_POST}$`));
	await expect(page.getByRole('heading', { name: 'QA seed 文章' }).first()).toBeVisible();
});

test('6 文章详情：正文与已通过评论', async ({ page }) => {
	await expectRendered(page, SEED_POST);
	await expect(page.getByRole('heading', { name: 'QA seed 文章' }).first()).toBeVisible();
	await expect(page.getByText('qa-seed 已通过评论').filter({ visible: true })).toBeVisible({
		timeout: 20_000
	});
});

test('7 评论：登录读者提交后写入评论行', async ({ browser }) => {
	// Site pages do not auto-sign-in (the loopback hand-off is an /admin seam),
	// so the composer needs a real verified reader session — the same
	// bootstrapReader path the comment specs use.
	const email = `${MARKER}-reader@example.com`;
	const password = 'qa-journey-pass-1';
	const context = await browser.newContext({ storageState: zhCnLocale.storageState });
	try {
		await bootstrapReader(context, email, password);
		const page = await context.newPage();
		await expectRendered(page, SEED_POST);
		const composer = page.locator('form[action="?/comment"] textarea[name="text"]').first();
		await expect(composer).toBeVisible({ timeout: 20_000 });
		await composer.fill(`${MARKER} 旅程评论`);
		await page
			.locator('form[action="?/comment"]')
			.first()
			.getByRole('button', { name: '发表', exact: true })
			.click();
		await expect(page.getByText(/已提交|已发表/).first()).toBeVisible({ timeout: 20_000 });
		await expect
			.poll(() => psql(`select count(*) from comments where text = '${MARKER} 旅程评论'`), {
				timeout: 20_000
			})
			.toBe('1');
	} finally {
		await context.close();
		psql(`delete from "user" where email = '${email}'`);
	}
});

test('8 审核：管理端待审队列显示 seed 待审评论', async ({ page }) => {
	await expectRendered(page, '/admin/comments');
	await expect(page.getByText('qa-seed 待审评论').filter({ visible: true })).toBeVisible({
		timeout: 20_000
	});
});

test('9 订阅：邮箱提交生成 pending 行', async ({ page }) => {
	await expectRendered(page, '/zh-cn/subscribe');
	await page.locator('#subscribe-email').fill(`${MARKER}-sub@example.com`);
	await page.getByRole('button', { name: '订阅', exact: true }).click();
	await expect(page.getByText(/请查收邮件/).first()).toBeVisible({ timeout: 20_000 });
	await expect
		.poll(
			() => psql(`select status from subscriptions where email = '${MARKER}-sub@example.com'`),
			{
				timeout: 20_000
			}
		)
		.toBe('pending');
});

test('10 退订：无效 token 显示错误而非 5xx', async ({ page }) => {
	await expectRendered(page, '/zh-cn/unsubscribe?token=qa-journey-invalid-token');
	await expect(page.getByRole('alert')).toBeVisible({ timeout: 20_000 });
});

test('11 发文：新建草稿 → 保存', async ({ page }) => {
	const response = await page.goto('/admin/posts/edit', { waitUntil: 'domcontentloaded' });
	expect(response?.status()).toBe(200);

	const titleInput = page.locator('input[name="title"]');
	// Hydration gate (house pattern): the slug chip reacts only once the
	// editor island is live.
	await expect(async () => {
		await titleInput.click();
		await page.keyboard.type('probe');
		await expect(page.getByText('/probe').filter({ visible: true })).toBeVisible({
			timeout: 1500
		});
	}).toPass({ timeout: 40_000 });
	await titleInput.click();
	await page.keyboard.press('Control+A');
	await page.keyboard.type(`${MARKER} 草稿`);

	// Category picker lives in the collapsible metadata bar.
	await expect(async () => {
		if (!(await page.locator('#post-category').isVisible())) {
			await page.getByRole('button', { name: '展开文章设置' }).click({ timeout: 2000 });
		}
		await expect(page.locator('#post-category')).toBeVisible({ timeout: 2000 });
	}).toPass({ timeout: 30_000 });
	await page.locator('#post-category').click();
	await page.locator('[data-slot="select-item"]').filter({ hasText: 'QA seed' }).first().click();
	await page.keyboard.press('Escape');

	const editor = page.getByRole('textbox', { name: '输入正文...' });
	await editor.click();
	await page.keyboard.type('M8 QA 旅程草稿正文');
	await page.getByRole('button', { name: '保存草稿' }).click();
	await expect(page.getByText(/已保存/).first()).toBeVisible({ timeout: 60_000 });
	await expect
		.poll(() => psql(`select count(*) from drafts where title ilike '${MARKER}%'`), {
			timeout: 20_000
		})
		.toBe('1');
});

test('12 笔记：列表 → seed 笔记详情', async ({ page }) => {
	await expectRendered(page, '/notes');
	await expect(page.locator(`a[href$="${SEED_NOTE}"]`).first()).toBeVisible({ timeout: 20_000 });
	await expectRendered(page, SEED_NOTE);
	await expect(page.getByRole('heading', { name: 'QA seed 笔记' }).first()).toBeVisible();
});

test('13 设置：个人资料保存并可恢复', async ({ page }) => {
	await expectRendered(page, '/admin/settings/profile');
	await expect(page.getByRole('heading', { name: '个人资料与偏好' }).first()).toBeVisible({
		timeout: 20_000
	});

	const input = page.locator('input[name="displayName"]');
	const original = await input.inputValue();
	const temporary = `${original || 'Owner'} QA`;
	await input.fill(temporary);
	await page.getByRole('button', { name: '保存', exact: true }).first().click();
	await expect(page.getByText(/资料已保存/).first()).toBeVisible({ timeout: 30_000 });
	expect(
		psql(
			`select count(*) from user_profiles where display_name = '${temporary.replace(/'/g, "''")}'`
		)
	).toBe('1');

	await page.locator('input[name="displayName"]').fill(original);
	await page.getByRole('button', { name: '保存', exact: true }).first().click();
	await expect(page.getByText(/资料已保存/).first()).toBeVisible({ timeout: 30_000 });
});

test('14 设置：站点与存储页面真实渲染', async ({ page }) => {
	await expectRendered(page, '/admin/settings/site');
	await expect(page.getByRole('heading', { name: '站点', exact: true }).first()).toBeVisible({
		timeout: 20_000
	});
	await expectRendered(page, '/admin/settings/storage');
	await expect(page.getByRole('heading', { name: '存储', exact: true }).first()).toBeVisible({
		timeout: 20_000
	});
});

test('15 上传：编辑器上传 1×1 PNG，匿名可取回', async ({ page }) => {
	await page.goto('/admin/posts/edit', { waitUntil: 'domcontentloaded' });
	const uploaded = await page.request.post('/admin/editor-uploads', {
		multipart: {
			file: {
				name: `${MARKER}-pixel.png`,
				mimeType: 'image/png',
				buffer: Buffer.from(PNG_B64, 'base64')
			}
		},
		headers: { origin: ORIGIN }
	});
	expect(uploaded.status()).toBe(200);
	const body = (await uploaded.json()) as { url: string; id: string; width: number };
	expect(body.url).toMatch(/^\/i\//);
	expect(body.width).toBe(1);

	const anon = await page.request.get(`${ORIGIN}${body.url}`);
	expect(anon.status()).toBe(200);
	expect(anon.headers()['content-type']).toContain('image/');

	// Best-effort row cleanup; the object is content-addressed and reused.
	psql(
		`update files set status = 'detached', detached_at = now() where id = '${body.id}' and not exists (select 1 from file_references where file_id = '${body.id}')`
	);
});

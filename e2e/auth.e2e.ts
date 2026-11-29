import { test, expect } from '@playwright/test';
import { zhCnLocale } from './locale-fixture';

// The app default is the project base locale (en). These assertions
// read the zh-cn message set, so this file pins it explicitly. Titles live in
// shadcn Card.Title - a div with data-slot="card-title", not an h2.
test.use(zhCnLocale);

test.describe('Auth pages', () => {
	test('login page renders', async ({ page }) => {
		await page.goto('/login');
		await expect(page.locator('[data-slot="card-title"]')).toHaveText('欢迎回来');
		await expect(page.locator('input[name="email"]')).toBeVisible();
		await expect(page.locator('input[name="password"]')).toBeVisible();
	});

	test('register page renders', async ({ page }) => {
		await page.goto('/register');
		await expect(page.locator('[data-slot="card-title"]')).toHaveText('创建账户');
		await expect(page.locator('input[name="name"]')).toBeVisible();
		await expect(page.locator('input[name="email"]')).toBeVisible();
		await expect(page.locator('input[name="password"]')).toBeVisible();
		await expect(page.locator('input[name="confirmPassword"]')).toBeVisible();
	});

	test('forgot-password page renders and shows success on submit', async ({ page }) => {
		await page.goto('/forgot-password');
		await expect(page.locator('[data-slot="card-title"]')).toHaveText('重置密码');
		await page.locator('input[name="email"]').fill('test@example.com');
		await page.locator('button[type="submit"]').click();
		// the action always returns success (anti-enumeration); zh-cn copy
		await expect(page.getByRole('status')).toContainText('重置链接');
	});

	test('reset-password shows a recovery state without a token', async ({ page }) => {
		const response = await page.goto('/reset-password');
		// The reset URL never answers 404; a bare visit gets the same
		// "link expired" card as an expired callback (?error=INVALID_TOKEN).
		expect(response?.status()).toBe(200);
		await expect(page.locator('[data-slot="card-title"]')).toHaveText('链接已失效');
	});

	test('verify-email page renders', async ({ page }) => {
		await page.goto('/verify-email');
		await expect(page.locator('[data-slot="card-title"]')).toHaveText('查收邮件');
	});

	test('verify-email resend reports a send without revealing the account', async ({ page }) => {
		await page.goto('/verify-email');
		await page.locator('input[name="email"]').fill('nobody@example.com');
		await page.getByRole('button', { name: '重新发送验证邮件' }).click();

		// The action answers { sent: true } whether or not the address exists
		// (anti-enumeration), so this pins the end-to-end path — form → rate
		// bucket → mail probe → success line — not the (absent) account. Mail is
		// unconfigured in the preview env, where the transport logs instead of
		// sending, so the probe still reports available.
		await expect(page.getByRole('status')).toContainText('新的验证链接已发出');
	});
});

test.describe('Route protection', () => {
	// localhost is the "local operator" identity source: hooks.server.ts hands
	// /admin to the better-auth tailscale-sign-in endpoint, which issues a real
	// session (TAILSCALE_ALLOW_LOOPBACK=true in the playwright webServer env).
	//
	// The untrusted branch no longer needs a spoofed x-real-ip header - that
	// header is not trusted at all any more. It is covered
	// by unit tests in src/lib/server/security/identity.test.ts.
	test('admin area auto-authenticates the trusted localhost origin', async ({ page }) => {
		await page.goto('/admin');
		await expect(page.getByRole('link', { name: '仪表盘' })).toBeVisible({ timeout: 10000 });
	});

	test('login page is accessible for unauthenticated users', async ({ page }) => {
		await page.goto('/login');
		await expect(page).toHaveURL('/login');
	});

	test('register page is accessible for unauthenticated users', async ({ page }) => {
		await page.goto('/register');
		await expect(page).toHaveURL('/register');
	});
});

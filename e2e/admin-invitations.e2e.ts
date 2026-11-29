import { expect, test, type Page } from '@playwright/test';
import { bootstrapReader, psql } from './support';
import { zhCnLocale } from './locale-fixture';

/**
 * Invitation acceptance: owner invites from /admin/readers → the
 * invitee verifies, accepts, and lands in the organization with the invited
 * role; revoke, resend and expiry each get one live case.
 *
 * The invitee is a real account: `bootstrapReader` signs up, marks the address
 * verified through SQL (the mail hop is dev-logged in the preview) and signs in
 * on a separate browser context. Only that context hits /invitation/<id> —
 * loopback auto-sign-in is scoped to /admin, so the invitee is never mistaken
 * for the owner.
 */
test.use(zhCnLocale);

const PASSWORD = 'e2e-invite-pass-1';
const MEMBER = 'e2e-invite-member@example.com';
const REVIEWER = 'e2e-invite-review@example.com';
const REVOKED = 'e2e-invite-revoked@example.com';

const jaLocale = {
	storageState: {
		cookies: zhCnLocale.storageState.cookies.map((cookie) => ({ ...cookie, value: 'ja' })),
		origins: [] as []
	}
};

function invitationId(email: string): string {
	const id = psql(
		`select id from invitation where email = '${email}' order by created_at desc limit 1`
	);
	expect(id, `no invitation row for ${email}`).not.toBe('');
	return id;
}

function invitationState(email: string): string {
	return psql(
		`select status || '|' || coalesce(role, '') from invitation where email = '${email}' order by created_at desc limit 1`
	);
}

function cleanup() {
	psql(`delete from invitation where email like 'e2e-invite-%@example.com'`);
	psql(`delete from "user" where email like 'e2e-invite-%@example.com'`);
}

async function inviteViaUi(page: Page, email: string, role: 'member' | 'reviewer' = 'member') {
	await page.goto('/admin/readers');
	await page.getByRole('button', { name: '邀请读者' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();
	await dialog.getByLabel('邮箱').fill(email);
	if (role !== 'member') {
		await dialog.getByRole('combobox').click();
		await page.getByRole('option', { name: '审阅者' }).click();
	}
	await dialog.getByRole('button', { name: '发送邀请' }).click();
	await expect(dialog).toBeHidden({ timeout: 20_000 });
	// The dialog switches the list to the pending tab on success.
	await expect(page.getByText(email).first()).toBeVisible({ timeout: 15_000 });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(cleanup);
test.afterAll(cleanup);

test('the invite dialog is keyboard operable and creates a 48-hour invitation', async ({
	page
}) => {
	test.setTimeout(90_000);

	await page.goto('/admin/readers');
	const invite = page.getByRole('button', { name: '邀请读者' });
	const dialog = page.getByRole('dialog');
	// The SSR button is visible before hydration, so a focused Enter can land
	// on a button with no handler yet (the house retry pattern); each attempt
	// re-focuses and re-presses until the dialog answers.
	await expect(async () => {
		await invite.focus();
		await page.keyboard.press('Enter');
		await expect(dialog).toBeVisible({ timeout: 2000 });
	}).toPass({ timeout: 30_000 });
	// Escape is the dialog's own dismissal; a trapped focus must not leak.
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();

	await invite.click();
	await dialog.getByLabel('邮箱').fill(MEMBER);
	await dialog.getByRole('button', { name: '发送邀请' }).click();
	await expect(dialog).toBeHidden({ timeout: 20_000 });
	await expect(page.getByText(MEMBER).first()).toBeVisible();

	expect(invitationState(MEMBER)).toBe('pending|member');
	const ttl = Number(
		psql(
			`select extract(epoch from expires_at - now())::int from invitation where email = '${MEMBER}'`
		)
	);
	expect(ttl).toBeGreaterThan(47 * 3600);
	expect(ttl).toBeLessThan(49 * 3600);
});

test('the invited reader accepts and becomes a member with that role', async ({ browser }) => {
	test.setTimeout(180_000);
	const id = invitationId(MEMBER);

	const context = await browser.newContext({ storageState: zhCnLocale.storageState });
	await bootstrapReader(context, MEMBER, PASSWORD);
	const page = await context.newPage();

	await page.goto(`/invitation/${id}`);
	await expect(page.locator('[data-slot="card-title"]')).toHaveText('接受邀请', {
		timeout: 20_000
	});
	await page.getByRole('button', { name: '接受邀请' }).click();
	await expect(page).toHaveURL('/');

	expect(psql(`select status from invitation where id = '${id}'`)).toBe('accepted');
	expect(
		psql(
			`select role from "member" where user_id = (select id from "user" where email = '${MEMBER}')`
		)
	).toBe('member');
	// The audit row carries the invitation id in the payload (the ref arc is
	// uuid-only and invitation ids are better-auth text ids).
	expect(
		Number(
			psql(
				`select count(*) from activities where event = 'invitation.accept' and payload->>'invitation_id' = '${id}'`
			)
		)
	).toBe(1);

	await context.close();
});

test('the owner revokes a pending invitation and the link says so', async ({ page, browser }) => {
	test.setTimeout(180_000);
	await inviteViaUi(page, REVOKED);
	const id = invitationId(REVOKED);

	await page.getByRole('button', { name: `撤销 ${REVOKED}` }).click();
	await expect(page.getByText(REVOKED)).toHaveCount(0, { timeout: 15_000 });
	expect(psql(`select status from invitation where id = '${id}'`)).toBe('canceled');

	// English (base locale) copy for the revoked state. `browser.newContext()`
	// inherits `test.use({ storageState })`, so the zh-cn cookie has to be
	// cleared explicitly or this asserts Chinese.
	const context = await browser.newContext({
		storageState: { cookies: [], origins: [] }
	});
	await bootstrapReader(context, REVOKED, PASSWORD);
	const invitee = await context.newPage();
	await invitee.goto(`/invitation/${id}`);
	await expect(invitee.locator('[data-slot="card-title"]')).toHaveText('Invitation revoked', {
		timeout: 20_000
	});
	await context.close();
});

test('an expired invitation can be resent, and the renewed link works with the invited role', async ({
	page,
	browser
}) => {
	test.setTimeout(240_000);
	await inviteViaUi(page, REVIEWER, 'reviewer');
	const id = invitationId(REVIEWER);
	expect(invitationState(REVIEWER)).toBe('pending|reviewer');

	// Expire it, then the owner sees the badge and the invitee the expired page.
	psql(`update invitation set expires_at = now() - interval '1 hour' where id = '${id}'`);

	const context = await browser.newContext({ storageState: jaLocale.storageState });
	await bootstrapReader(context, REVIEWER, PASSWORD);
	const invitee = await context.newPage();
	await invitee.goto(`/invitation/${id}`);
	await expect(invitee.locator('[data-slot="card-title"]')).toHaveText('招待の期限切れ', {
		timeout: 20_000
	});
	await expect(invitee.getByRole('button', { name: '招待を承諾する' })).toHaveCount(0);

	await page.goto('/admin/readers');
	await page.getByRole('radio', { name: /待处理/ }).click();
	await expect(page.getByText(REVIEWER).first()).toBeVisible();
	await expect(page.getByText('已过期').first()).toBeVisible();
	await page.getByRole('button', { name: `重发 ${REVIEWER}` }).click();
	await expect(page.getByText('邀请已重发')).toBeVisible({ timeout: 15_000 });

	const ttl = Number(
		psql(`select extract(epoch from expires_at - now())::int from invitation where id = '${id}'`)
	);
	expect(ttl).toBeGreaterThan(47 * 3600);
	expect(ttl).toBeLessThan(49 * 3600);

	// The same row (not a duplicate) is the renewed link the invitee now opens.
	expect(psql(`select count(*) from invitation where email = '${REVIEWER}'`)).toBe('1');
	await invitee.reload();
	await expect(invitee.locator('[data-slot="card-title"]')).toHaveText('招待を承諾', {
		timeout: 20_000
	});
	await invitee.getByRole('button', { name: '招待を承諾する' }).click();
	await expect(invitee).toHaveURL('/admin/comments');

	expect(psql(`select status from invitation where id = '${id}'`)).toBe('accepted');
	expect(
		psql(
			`select role from "member" where user_id = (select id from "user" where email = '${REVIEWER}')`
		)
	).toBe('reviewer');
	await context.close();
});

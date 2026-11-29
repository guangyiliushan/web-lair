import { expect, test, type Browser, type Page } from '@playwright/test';
import { psql } from './support';

/**
 * Acceptance: page (universal md route) segment comments are per-language.
 *
 * The page row carries every locale in one jsonb column, so the comment thread
 * is the place the language lives: page comments write the page locale, the
 * read side filters `lang = current OR NULL` (NULL = the legacy/uunlabelled row
 * that must never vanish on a language switch), and anchors resolve only
 * against the body of their own language. A stale or cross-language anchor is
 * folded with a readable reason instead of binding to a lookalike passage.
 *
 * Fixture namespace `e2e-w5`; ids are well-formed uuids (uuidv7 shape).
 */
const PAGE = '00000000-0000-7000-8000-0000000000e1';
const C_EN = '00000000-0000-7000-8000-0000000000e2';
const C_ZH = '00000000-0000-7000-8000-0000000000e3';
const C_JA = '00000000-0000-7000-8000-0000000000e4';
const C_LEGACY = '00000000-0000-7000-8000-0000000000e5';
const C_EN_ANCHOR = '00000000-0000-7000-8000-0000000000e6';
const C_ZH_ANCHOR = '00000000-0000-7000-8000-0000000000e7';
const C_ZH_STALE = '00000000-0000-7000-8000-0000000000e8';
const C_CROSS = '00000000-0000-7000-8000-0000000000e9';
const C_EN_REPLY = '00000000-0000-7000-8000-0000000000ea';

const SLUG = 'e2e-w5-pages';
const EN_PATH = `/en/${SLUG}`;
const ZH_PATH = `/zh-cn/${SLUG}`;
const JA_PATH = `/ja/${SLUG}`;

const T_EN = 'e2e-w5 en root';
const T_ZH = 'e2e-w5 zh root';
const T_JA = 'e2e-w5 ja root';
const T_LEGACY = 'e2e-w5 legacy root';
const T_EN_ANCHOR = 'e2e-w5 en anchor';
const T_ZH_ANCHOR = 'e2e-w5 zh anchor';
const T_ZH_STALE = 'e2e-w5 zh stale';
const T_CROSS = 'e2e-w5 cross anchor';
const T_EN_REPLY = 'e2e-w5 en reply';

const ORIGIN = process.env.E2E_ORIGIN ?? 'http://localhost:4173';

/** Stored anchor jsonb (hash/occ are fallback hints; ord+range+quote decide). */
function anchor(ord: number, start: number, end: number, exact: string, lang: string): string {
	return `{"v":1,"lang":"${lang}","block":{"hash":"0000000000","occ":0,"ord":${ord}},"range":{"start":${start},"end":${end}},"quote":{"exact":"${exact}","prefix":"","suffix":""}}`;
}

test.describe.configure({ mode: 'serial' });

function cleanup(): void {
	psql(`delete from comments where text like 'e2e-w5%'`);
	psql(`delete from comments where page_id = '${PAGE}'`);
	psql(`delete from pages where slug = '${SLUG}' or id = '${PAGE}'`);
	// The loopback owner session is seeded for the write-path cases only.
	psql(`delete from session where user_id = 'e2e-w5-owner'`);
	psql(`delete from "user" where id = 'e2e-w5-owner'`);
}

test.beforeAll(() => {
	cleanup();
	// The rebuilt e2e database has no admin; the loopback sign-in signs in as
	// the site owner, so a verified owner row is all the write path needs.
	psql(`insert into "user" (id, name, email, email_verified, role, created_at, updated_at)
		values ('e2e-w5-owner', 'E2E W5 Owner', 'e2e-w5-owner@example.com', true, 'owner', now(), now())`);
	psql(`insert into pages (id, slug, title, description, icon, external_url, status, sort_order, is_default, content, content_format)
		values ('${PAGE}', '${SLUG}',
		'{"en":"E2E W5 page","zh-cn":"E2E W5 页面","ja":"E2E W5 ページ"}'::jsonb,
		'{"en":"W5 language isolation"}'::jsonb, null, null, 'visible', 90, false,
		'{"en":"# W5 page\\n\\nEnglish body paragraph for anchors.\\n\\nSecond English paragraph.","zh-cn":"# W5 页面\\n\\n中文正文段落，用来做锚点。\\n\\n第二段中文。","ja":"# W5 ページ\\n\\n日本語の本文段落です。\\n\\n第二段日本語。"}'::jsonb,
		'markdown')`);

	psql(`insert into comments (id, page_id, lang, author, text, state, anchor, created_at) values
		('${C_EN}', '${PAGE}', 'en', 'e2e-w5', '${T_EN}', 'approved', null, now() - interval '10 minutes'),
		('${C_ZH}', '${PAGE}', 'zh-cn', 'e2e-w5', '${T_ZH}', 'approved', null, now() - interval '9 minutes'),
		('${C_JA}', '${PAGE}', 'ja', 'e2e-w5', '${T_JA}', 'approved', null, now() - interval '8 minutes'),
		('${C_LEGACY}', '${PAGE}', null, 'e2e-w5', '${T_LEGACY}', 'approved', null, now() - interval '7 minutes'),
		('${C_EN_ANCHOR}', '${PAGE}', 'en', 'e2e-w5', '${T_EN_ANCHOR}', 'approved', '${anchor(1, 8, 22, 'body paragraph', 'en')}'::jsonb, now() - interval '6 minutes'),
		('${C_ZH_ANCHOR}', '${PAGE}', 'zh-cn', 'e2e-w5', '${T_ZH_ANCHOR}', 'approved', '${anchor(1, 2, 6, '正文段落', 'zh-cn')}'::jsonb, now() - interval '5 minutes'),
		('${C_ZH_STALE}', '${PAGE}', 'zh-cn', 'e2e-w5', '${T_ZH_STALE}', 'approved', '${anchor(1, 0, 6, '不存在的文字', 'zh-cn')}'::jsonb, now() - interval '4 minutes'),
		('${C_CROSS}', '${PAGE}', null, 'e2e-w5', '${T_CROSS}', 'approved', '${anchor(1, 4, 8, '本文段落', 'ja')}'::jsonb, now() - interval '3 minutes')`);
	// A language-tagged reply under the unlabelled legacy root: it must only
	// appear on the language that wrote it, never beside another language.
	psql(`insert into comments (id, page_id, parent_comment_id, root_comment_id, lang, author, text, state, created_at)
		values ('${C_EN_REPLY}', '${PAGE}', '${C_LEGACY}', '${C_LEGACY}', 'en', 'e2e-w5', '${T_EN_REPLY}', 'approved', now() - interval '2 minutes')`);
});

test.afterAll(() => {
	cleanup();
});

/** Loopback owner session (auto sign-in) for the write-path cases. */
async function ownerPage(browser: Browser): Promise<Page> {
	const context = await browser.newContext();
	const page = await context.newPage();
	// The dashboard only needs the site owner role (the comment queue also
	// needs an organization capability, which this fixture DB does not seed).
	// Reaching it proves the loopback session cookie is in place.
	await page.goto('/admin/dashboard');
	await expect(page).toHaveURL(/\/admin\/dashboard/, { timeout: 20_000 });
	return page;
}

/** Post a SvelteKit form action and read the JSON protocol reply. */
async function actionPost(
	page: Page,
	path: string,
	fields: Record<string, string>
): Promise<{
	status: number;
	body: { type?: string; status?: number; data?: unknown };
}> {
	const response = await page.request.post(path, {
		form: fields,
		headers: { 'x-sveltekit-action': 'true', origin: ORIGIN },
		maxRedirects: 0
	});
	return { status: response.status(), body: await response.json() };
}

test('three languages stay isolated on the same page row', async ({ page }) => {
	await page.goto(EN_PATH);
	await expect(page.getByText(T_EN)).toBeVisible();
	await expect(page.getByText(T_LEGACY)).toBeVisible();
	// The en reply belongs to the legacy root, but only the en page shows it.
	await expect(page.getByText(T_EN_REPLY)).toBeVisible();
	await expect(page.getByText(T_ZH)).toHaveCount(0);
	await expect(page.getByText(T_JA)).toHaveCount(0);
	await expect(page.getByText(T_ZH_ANCHOR)).toHaveCount(0);

	await page.goto(ZH_PATH);
	await expect(page.getByText(T_ZH)).toBeVisible();
	await expect(page.getByText(T_LEGACY)).toBeVisible();
	await expect(page.getByText(T_EN)).toHaveCount(0);
	await expect(page.getByText(T_JA)).toHaveCount(0);
	// A language-tagged reply never leaks into another language's thread.
	await expect(page.getByText(T_EN_REPLY)).toHaveCount(0);

	await page.goto(JA_PATH);
	await expect(page.getByText(T_JA)).toBeVisible();
	await expect(page.getByText(T_LEGACY)).toBeVisible();
	await expect(page.getByText(T_EN)).toHaveCount(0);
	await expect(page.getByText(T_ZH)).toHaveCount(0);
	await expect(page.getByText(T_EN_REPLY)).toHaveCount(0);
});

test('switching languages on one page never mixes threads', async ({ page }) => {
	const seen: string[] = [];
	for (const [path, own, foreign] of [
		[EN_PATH, T_EN, T_ZH],
		[ZH_PATH, T_ZH, T_JA],
		[JA_PATH, T_JA, T_EN],
		[EN_PATH, T_EN, T_JA]
	] as const) {
		await page.goto(path);
		await expect(page.getByText(own)).toBeVisible();
		await expect(page.getByText(foreign)).toHaveCount(0);
		seen.push(own);
	}
	expect(seen).toHaveLength(4);
});

test('segment anchors render only in the page language they belong to', async ({ page }) => {
	await page.goto(EN_PATH);
	const enMark = page.locator(`[id="c-${C_EN_ANCHOR}"]`);
	await expect(enMark).toBeVisible();
	await expect(enMark).toHaveText('body paragraph');
	// The zh anchor is a comment of another language: neither the mark nor the
	// row may appear here.
	await expect(page.locator(`[id="c-${C_ZH_ANCHOR}"]`)).toHaveCount(0);
	await expect(page.getByText(T_ZH_ANCHOR)).toHaveCount(0);

	await page.goto(ZH_PATH);
	const zhMark = page.locator(`[id="c-${C_ZH_ANCHOR}"]`);
	await expect(zhMark).toBeVisible();
	await expect(zhMark).toHaveText('正文段落');
	await expect(page.locator(`[id="c-${C_EN_ANCHOR}"]`)).toHaveCount(0);
	await expect(page.getByText(T_EN_ANCHOR)).toHaveCount(0);

	// The deep link lands on the marked passage.
	await page.goto(`${ZH_PATH}#c-${C_ZH_ANCHOR}`);
	await expect(page.locator(`[id="c-${C_ZH_ANCHOR}"]`)).toBeVisible();
	expect(await page.evaluate(() => window.location.hash)).toBe(`#c-${C_ZH_ANCHOR}`);
});

test('stale and cross-language anchors fold with a readable reason', async ({ page }) => {
	await page.goto(ZH_PATH);
	const fold = page.locator('[data-slot="comment-orphans"]');
	await expect(fold).toBeVisible();
	// Closed by default: the fold is a courtesy, not a second main list.
	expect(await fold.evaluate((node) => (node as HTMLDetailsElement).open)).toBe(false);
	await expect(fold).toContainText(T_ZH_STALE);
	await expect(fold).toContainText(T_CROSS);
	await expect(fold).toContainText('不存在的文字');
	await expect(fold).toContainText('本文段落');
	// The cross-language row says WHY it is folded.
	await expect(fold.locator('[data-slot="comment-orphan-reason"]')).toContainText(
		'来自另一语言版本'
	);
	// No dead jump links for either folded thread.
	await expect(fold.locator('a[href^="#c-"]')).toHaveCount(0);

	// A #comment- deep link into the fold opens it before scrolling.
	await page.goto(`${ZH_PATH}#comment-${C_CROSS}`);
	await expect(fold).toBeVisible();
	await expect.poll(() => fold.evaluate((node) => (node as HTMLDetailsElement).open)).toBe(true);
	await expect(page.locator(`[id="comment-${C_CROSS}"]`)).toBeVisible();
});

test('a selection submits an anchored page comment in the current language', async ({
	browser
}) => {
	test.setTimeout(120_000);
	const page = await ownerPage(browser);
	await page.goto(EN_PATH);

	// The layer marks readiness inside the effect that also registers the
	// selection listeners (same contract as comment-p3b-selection).
	await page.waitForFunction(
		() =>
			document.querySelector('[data-slot="segment-layer"]')?.getAttribute('data-ready') === 'true',
		undefined,
		{ timeout: 30_000 }
	);
	await page.evaluate(() => {
		const el = [...document.querySelectorAll('p')].find((candidate) =>
			(candidate.textContent ?? '').includes('English body paragraph')
		);
		if (!el?.firstChild || el.firstChild.nodeType !== Node.TEXT_NODE) {
			throw new Error('english paragraph missing');
		}
		// The seeded anchor mark already splits this paragraph, so select a
		// run inside the first text node instead of assuming one node.
		const text = el.firstChild as Text;
		const range = document.createRange();
		range.setStart(text, 0);
		range.setEnd(text, 7);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
		document.dispatchEvent(new Event('selectionchange'));
		el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
	});
	const action = page.getByRole('button', { name: 'Comment on selection' });
	await expect(action).toBeVisible({ timeout: 8000 });
	await action.click();
	const panel = page.getByRole('dialog', { name: 'Comment on selection' });
	await expect(panel).toBeVisible();
	await expect(panel.getByText('Selected: English')).toBeVisible();
	await panel.getByRole('textbox').fill('e2e-w5 written anchor');
	await panel.getByRole('button', { name: 'Post' }).click();

	// Owner comments auto-approve: the anchor becomes a mark on this load.
	await expect(page.locator('.wl-cm', { hasText: 'English' })).toHaveCount(1, {
		timeout: 20_000
	});
	const row = psql(
		`select lang || ':' || (anchor is not null) from comments where text = 'e2e-w5 written anchor'`
	);
	expect(row).toBe('en:true');
	await page.context().close();
});

test('a forged anchor is rejected and stores nothing', async ({ browser }) => {
	test.setTimeout(90_000);
	const page = await ownerPage(browser);
	await page.goto(EN_PATH);

	const forged = await actionPost(page, `${EN_PATH}?/comment`, {
		text: 'e2e-w5 forged anchor',
		anchorOrd: '1',
		anchorStart: '8',
		anchorEnd: '22',
		anchorExact: '伪造的文字',
		anchorLength: '30',
		anchorFingerprint: 'deadbeef'
	});
	// SvelteKit's enhanced-action protocol answers HTTP 200 with the failure in
	// the JSON envelope; the status that matters is the envelope's own.
	expect(forged.body).toMatchObject({ type: 'failure', status: 400 });
	expect(JSON.stringify(forged.body)).toContain('The article changed');
	expect(psql(`select count(*) from comments where text = 'e2e-w5 forged anchor'`)).toBe('0');
	await page.context().close();
});

test('writes and replies stamp the current language; cross-language replies are refused', async ({
	browser
}) => {
	test.setTimeout(90_000);
	const page = await ownerPage(browser);
	await page.goto(JA_PATH);

	// A root written on the ja page is stamped 'ja' and only reads back there.
	const written = await actionPost(page, `${JA_PATH}?/comment`, {
		text: 'e2e-w5 ja written root'
	});
	expect(written.body.type).toBe('success');
	expect(psql(`select lang from comments where text = 'e2e-w5 ja written root'`)).toBe('ja');
	await page.goto(JA_PATH);
	await expect(page.getByText('e2e-w5 ja written root')).toBeVisible();
	await page.goto(EN_PATH);
	await expect(page.getByText('e2e-w5 ja written root')).toHaveCount(0);

	// A reply to a zh thread is stamped with the page language.
	await page.goto(ZH_PATH);
	const reply = await actionPost(page, `${ZH_PATH}?/reply`, {
		text: 'e2e-w5 zh written reply',
		parentId: C_ZH
	});
	expect(reply.body.type).toBe('success');
	expect(psql(`select lang from comments where text = 'e2e-w5 zh written reply'`)).toBe('zh-cn');

	// The same parent from the en page is a hidden thread: refused like any
	// other unavailable parent, and nothing is stored.
	await page.goto(EN_PATH);
	const refused = await actionPost(page, `${EN_PATH}?/reply`, {
		text: 'e2e-w5 cross-language reply',
		parentId: C_ZH
	});
	expect(refused.body).toMatchObject({ type: 'failure', status: 400 });
	expect(JSON.stringify(refused.body)).toContain('This comment can no longer be replied to.');
	expect(psql(`select count(*) from comments where text = 'e2e-w5 cross-language reply'`)).toBe(
		'0'
	);
	await page.context().close();
});

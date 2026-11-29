import { expect, test, type Locator, type Page } from '@playwright/test';
import { psql } from './support';
import { zhCnLocale } from './locale-fixture';

test.use(zhCnLocale);

/**
 * Admin notes chain - owner flow against the real notes editor, the
 * real database and the real publish transaction:
 *
 *   autosave -> reload restore -> publish -> front page renders -> list row
 *   -> topics CRUD (create / edit / reorder / attribution refusal / delete)
 *   -> row-level settings (pin / password / emotions) -> trash 404 + restore.
 *
 * The localhost origin auto-authenticates as the site owner (see auth.e2e.ts /
 * TAILSCALE_ALLOW_LOOPBACK). Notes draft saves share the posts throttle (one
 * write per 30s per draft), so steps wait for the visible save indicator.
 */
const TOPIC = '00000000-0000-7000-8000-000000000030';
const TOPIC_NAME = 'E2E Topic';
const TOPIC2_NAME = 'E2E Topic 2';
const TOPIC2_SLUG = 'e2e-topic-2';
const TITLE = 'e2e note alpha';
const SLUG = 'e2e-note-alpha';

function byText(page: Page, text: string | RegExp): Locator {
	return page.getByText(text).filter({ visible: true });
}

/**
 * The public /en/ surface persists `en` into the PARAGLIDE_LOCALE cookie (the
 * locale strategy resolves url first, then cookie, and persists what it
 * resolved). Restore this spec's zh-cn pin before returning to admin
 * locators, or the admin chrome renders English and zh locators hang.
 */
async function repinLocale(page: Page) {
	await page.context().addCookies(zhCnLocale.storageState.cookies);
}

/**
 * A visit to an /en/-prefixed page leaves a late client navigation in flight,
 * whose server responses persist `en` into the cookie *after* repinLocale ran
 * (server-set cookies are invisible to document.cookie watchers). Wait the
 * network out, repin, then hard-reload so the editor SSRs the pinned zh set
 * on a fresh document with no strays.
 */
async function reloadOnPinnedLocale(page: Page, url: string) {
	await page.waitForLoadState('networkidle');
	await repinLocale(page);
	await page.goto(url);
	await repinLocale(page);
	await page.reload();
}

function cleanup() {
	psql(`delete from drafts where slug like 'e2e-note%'`);
	psql(`delete from drafts where ref_id in (select id from notes where slug like 'e2e-note%')`);
	psql(`delete from slug_trackers where slug like 'e2e-note%'`);
	psql(`delete from notes where slug like 'e2e-note%' or title ilike 'e2e note%'`);
	psql(`delete from topics where slug like 'e2e-topic%'`);
}

test.describe.configure({ mode: 'serial', timeout: 300_000 });

test.beforeAll(() => {
	cleanup();
	// Idempotent fixture topic (mirrors the posts e2e category fixture).
	psql(
		`insert into topics (id, name, slug, sort_order) values ('${TOPIC}', '${TOPIC_NAME}', 'e2e-topic', 0) on conflict (id) do update set name = excluded.name, slug = excluded.slug`
	);
});

test.afterAll(() => {
	cleanup();
});

/**
 * Open the inline settings card (idempotent across enhance reloads). The card
 * replaces the old right-hand sheet; its trigger stays at the top of the
 * document column.
 */
async function openSettings(page: Page) {
	await expect(async () => {
		if (!(await page.locator('#settings-topic').isVisible())) {
			await page.getByTestId('note-settings-toggle').click();
		}
		await expect(page.locator('#settings-topic')).toBeVisible({ timeout: 10000 });
	}).toPass({ timeout: 20000 });
}

/** Pick the fixture topic inside the settings card (retry under load). */
async function pickTopic(page: Page) {
	await openSettings(page);
	await expect(async () => {
		await page.locator('#settings-topic').click();
		await page
			.locator('[data-slot="select-item"]')
			.filter({ hasText: TOPIC_NAME })
			.first()
			.click({ timeout: 3000 });
		await expect(page.locator('#settings-topic')).toContainText(TOPIC_NAME, {
			timeout: 2000
		});
	}).toPass({ timeout: 25000 });
	await page.keyboard.press('Escape');
}

async function typeIntoEditor(page: Page, text: string) {
	const editor = page.getByRole('textbox', { name: '输入正文...' });
	await expect(editor).toBeVisible({ timeout: 10000 });
	const probe = text.trim().split(/\s+/)[0];
	await expect(async () => {
		const current = await editor.innerText();
		if (!current.includes(probe)) {
			await editor.click();
			await page.keyboard.press('Control+End');
			await page.keyboard.type(text);
		}
		await expect(editor).toContainText(probe, { timeout: 2000 });
	}).toPass({ timeout: 25000 });
}

async function fillTitle(page: Page, value: string) {
	const titleInput = page.locator('input[name="title"]');
	// Hydration gate: type a probe until a state-derived signal (the slug
	// chip) reacts (same finding as the posts editor spec).
	await expect(async () => {
		await titleInput.click();
		await page.keyboard.press('Control+A');
		await page.keyboard.type('probe');
		await expect(byText(page, '/probe')).toBeVisible({ timeout: 1500 });
	}).toPass({ timeout: 30000 });
	await titleInput.click();
	await page.keyboard.press('Control+A');
	await page.keyboard.type(value);
	await expect(titleInput).toHaveValue(value, { timeout: 5000 });
}

function noteId(): string {
	// Before publish the real slug lives on the DRAFT row (the notes row is a
	// draft-xxxx placeholder); after publish the draft is gone and the slug is
	// on the notes row. Read whichever side currently owns it.
	//
	// Scoped to the EN source: a translation inherits the same slug (one slug
	// per family), so an unscoped lookup would start returning the zh-cn
	// sibling's draft row once the translation spec has run.
	return psql(
		`select coalesce(
			(select d.ref_id from drafts d join notes n on n.id = d.ref_id where d.slug = '${SLUG}' and n.lang = 'en'),
			(select id from notes where slug = '${SLUG}' and lang = 'en')
		)`
	);
}

test('autosaves a new note and restores it after a reload', async ({ page }) => {
	await page.goto('/admin/notes/edit');
	await fillTitle(page, TITLE);
	// CJK-safe slug rule: the latin title derives kebab-cased.
	await expect(byText(page, `/${SLUG}`)).toBeVisible({ timeout: 10000 });

	// Pick the topic first so the first autosave carries it (the 30s throttle
	// would otherwise stage the topic change a second save window later).
	await pickTopic(page);
	await typeIntoEditor(page, 'Hello notes body');
	// The visible "已保存" can belong to an earlier autosave (the first one
	// fires while the title is still the hydration probe); poll the database
	// for the final working copy instead of racing the indicator.
	await expect
		.poll(() => psql(`select count(*) from drafts where slug = '${SLUG}'`), { timeout: 90000 })
		.toBe('1');
	expect(
		psql(
			`select n.lang || '/' || n.status from notes n join drafts d on d.ref_id = n.id where d.slug = '${SLUG}'`
		)
	).toBe('en/draft');
	// Metadata (topic / mood / weather...) lives on the draft row until the
	// publish transaction copies it onto the note (the editor model).
	expect(psql(`select topic_id = '${TOPIC}' from drafts where slug = '${SLUG}'`)).toBe('t');

	await expect.poll(() => page.url()).toContain('id=');
	await page.reload();
	await expect(page.locator('input[name="title"]')).toHaveValue(TITLE, { timeout: 10000 });
	await expect(page.getByRole('textbox', { name: '输入正文...' })).toContainText(
		'Hello notes body'
	);
});

test('publishes the draft: notes row, front page and admin list', async ({ page }) => {
	const id = noteId();
	await page.goto(`/admin/notes/edit?id=${id}`);
	await expect(page.locator('input[name="title"]')).toHaveValue(TITLE, { timeout: 10000 });

	// Hydration gate: the Lexical body renders its markdown only after the
	// client mounts, so waiting on the text proves the click handlers are
	// attached. A click before that is a silent no-op (the state bar still
	// read "草稿" with no error banner).
	await expect(page.getByRole('textbox', { name: '输入正文...' })).toContainText(
		'Hello notes body',
		{ timeout: 15000 }
	);

	// Publish is ONE request (save->publish in the same action).
	// Click once and assert the outcome - the old `toPass` around the click
	// is what let a first click that only ever saved slip through.
	await page.getByRole('button', { name: '发布' }).click();
	await expect(byText(page, /已发布/).first()).toBeVisible({ timeout: 25000 });

	expect(psql(`select status from notes where slug = '${SLUG}'`)).toBe('published');
	expect(psql(`select count(*) from drafts where ref_id = '${id}'`)).toBe('0');
	expect(psql(`select content ilike '%Hello notes body%' from notes where slug = '${SLUG}'`)).toBe(
		't'
	);

	// Front page renders the published note.
	await page.goto(`/en/notes/${SLUG}`);
	await expect(page.getByRole('heading', { name: TITLE })).toBeVisible({ timeout: 15000 });
	await repinLocale(page); // the /en/ visit persisted the cookie to en

	// Admin list shows the row.
	await page.goto('/admin/notes');
	await expect(byText(page, TITLE)).toBeVisible({ timeout: 15000 });
});

test('topics CRUD: create, edit, reorder, attribution refusal, delete', async ({ page }) => {
	await page.goto('/admin/notes/topics');

	// Create (retry the click until the dialog actually opens - a
	// pre-hydration click is a silent no-op under full-suite load).
	await expect(async () => {
		if (!(await page.locator('#new-topic-name').isVisible())) {
			await page.getByRole('button', { name: '新建' }).filter({ visible: true }).first().click();
		}
		await expect(page.locator('#new-topic-name')).toBeVisible({ timeout: 2000 });
	}).toPass({ timeout: 30000 });
	await page.locator('#new-topic-name').fill(TOPIC2_NAME);
	// The create form does not derive the slug from the name (no oninput
	// handler on `new-topic-slug`), so it is typed here; the psql assertion
	// below is what pins the stored value.
	await page.locator('#new-topic-slug').fill(TOPIC2_SLUG);
	await page.getByRole('button', { name: '创建' }).click();
	// The name shows up in both the list row and the detail header.
	await expect(byText(page, TOPIC2_NAME).first()).toBeVisible({ timeout: 10000 });
	expect(psql(`select count(*) from topics where slug = '${TOPIC2_SLUG}'`)).toBe('1');

	// Edit the description on the detail pane. That form posts `?/update` and
	// auto-saves on input (`oninput={scheduleSave}`) - there is no separate
	// edit/confirm step to click through.
	await byText(page, TOPIC2_NAME).first().click();
	await page.locator('#topic-desc').fill('e2e description');
	await expect
		.poll(() => psql(`select description from topics where slug = '${TOPIC2_SLUG}'`), {
			timeout: 20000
		})
		.toBe('e2e description');

	// Reorder: one ▲ moves it one slot earlier; ▼ returns it. One click each,
	// then poll the DB - the old `toPass` loop re-read the order before the
	// previous click had settled and could double-apply the move.
	const slugOrder = () =>
		psql(`select string_agg(slug, ',' order by sort_order, name) from topics`);
	const indexBefore = slugOrder().split(',').indexOf(TOPIC2_SLUG);
	await page.getByRole('button', { name: '上移' }).click();
	await expect
		.poll(() => slugOrder().split(',').indexOf(TOPIC2_SLUG), { timeout: 20000 })
		.toBe(indexBefore - 1);
	await page.getByRole('button', { name: '下移' }).click();
	await expect
		.poll(() => slugOrder().split(',').indexOf(TOPIC2_SLUG), { timeout: 20000 })
		.toBe(indexBefore);

	// Delete refusal: the fixture topic still owns the published note. The
	// header action only OPENS the confirm dialog - the refusal comes back
	// after that dialog's destructive submit.
	await page.getByText(TOPIC_NAME, { exact: true }).filter({ visible: true }).first().click();
	await confirmTopicDelete(page);
	// This submit has no auto-close (it is a plain button, not Alert.Action),
	// so dismiss the dialog before asserting the message in the detail pane.
	await page.keyboard.press('Escape');
	await expect(byText(page, /仍有/)).toBeVisible({ timeout: 10000 });
	expect(psql(`select count(*) from topics where slug = 'e2e-topic'`)).toBe('1');

	// Delete the note-free topic.
	await page.getByText(TOPIC2_NAME, { exact: true }).filter({ visible: true }).first().click();
	await confirmTopicDelete(page);
	await expect
		.poll(() => psql(`select count(*) from topics where slug = '${TOPIC2_SLUG}'`), {
			timeout: 20000
		})
		.toBe('0');
});

/**
 * Open the topic detail's delete confirmation and press its destructive
 * action. The header click is a pre-hydration no-op under full-suite load
 * (the same finding the new-topic and drawer steps already handle), so the
 * open is retried instead of clicked once.
 */
async function confirmTopicDelete(page: Page) {
	await expect(async () => {
		if (await page.getByRole('alertdialog').isVisible()) return;
		await page
			.getByRole('button', { name: '删除' })
			.filter({ visible: true })
			.first()
			.click({ timeout: 2000 });
		await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: 2000 });
	}).toPass({ timeout: 30000 });
	await page.getByRole('alertdialog').getByRole('button', { name: '删除' }).click();
}

/**
 * Pre-hydration clicks are silent no-ops (the finding this spec already
 * documents for the settings card and the drawer). Every menu/dialog entry
 * point therefore retries until the surface it should open is visible.
 */
async function openNoteActions(page: Page) {
	await expect(async () => {
		if (await page.getByRole('menu').isVisible()) return;
		await page.getByTestId('note-actions-menu').click({ timeout: 2000 });
		await expect(page.getByRole('menu')).toBeVisible({ timeout: 2000 });
	}).toPass({ timeout: 30000 });
}

async function pickNoteAction(page: Page, name: string) {
	await expect(async () => {
		await openNoteActions(page);
		await page.getByRole('menuitem', { name }).click({ timeout: 2000 });
	}).toPass({ timeout: 30000 });
}

test('row-level settings: pin, password and emotions', async ({ page }) => {
	const id = noteId();
	await page.goto(`/admin/notes/edit?id=${id}`);

	// Pin: a row-level action inside the actions menu.
	await pickNoteAction(page, '置顶');
	await expect
		.poll(() => psql(`select pin_at is not null from notes where slug = '${SLUG}'`), {
			timeout: 20000
		})
		.toBe('t');
	await openNoteActions(page);
	await expect(page.getByRole('menuitem', { name: '取消置顶' })).toBeVisible({ timeout: 10000 });
	await page.keyboard.press('Escape');

	// Password gate arm: the password editor is a dialog behind the menu.
	await pickNoteAction(page, '设置密码');
	await expect(page.getByRole('dialog')).toBeVisible({ timeout: 10000 });
	await page.locator('input[name="password"]').fill('e2e-pass-4567');
	await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();
	await expect(byText(page, /已设置密码/)).toBeVisible({ timeout: 10000 });
	expect(psql(`select password_hash is not null from notes where slug = '${SLUG}'`)).toBe('t');

	// Emotions stay in the settings card (a popover over the metadata grid).
	const emotionForm = page.locator('form[action="?/emotions"]');
	await expect(async () => {
		await openSettings(page);
		if (await emotionForm.isVisible()) return;
		await page.getByTestId('note-emotions-trigger').click({ timeout: 2000 });
		await expect(emotionForm).toBeVisible({ timeout: 2000 });
	}).toPass({ timeout: 30000 });
	await emotionForm.locator('input[type="checkbox"]').first().check();
	await page.getByRole('button', { name: '保存情绪选择' }).click();
	await expect
		.poll(() =>
			psql(
				`select coalesce(jsonb_array_length(meta -> 'emotions'), 0) from notes where slug = '${SLUG}'`
			)
		)
		.toBe('1');
});

test('creates a translation draft from the language ruler (copy prefill)', async ({ page }) => {
	const id = noteId();
	const group = psql(`select translation_group from notes where id = '${id}'`);
	await page.goto(`/admin/notes/edit?id=${id}`);

	// The missing-language chip opens the drawer; the copy verb lives there.
	const chip = page.getByRole('button', { name: 'zh-cn\u00b7\u672a\u8bd1' });
	await expect(chip).toBeVisible({ timeout: 10000 });
	const drawer = page.getByRole('dialog');
	// SSR chip is clickable before hydration; retry the click-pair.
	await expect(async () => {
		if (await drawer.isVisible()) return;
		await chip.click({ timeout: 2000 });
		await expect(drawer).toBeVisible({ timeout: 2000 });
	}).toPass({ timeout: 30_000 });
	await drawer.getByRole('button', { name: '\u590d\u5236\u6e90\u6587' }).click();

	await page.waitForURL(/translation=1/, { timeout: 15000 });
	await expect(byText(page, '\u7ffb\u8bd1\u8349\u7a3f\u5df2\u521b\u5efa')).toBeVisible();

	const translatedId = psql(
		`select id from notes where translated_from_note_id = '${id}' and lang = 'zh-cn'`
	);
	expect(translatedId).not.toBe('');
	expect(
		psql(`select translation_group = '${group}' from notes where id = '${translatedId}'`)
	).toBe('t');
	expect(psql(`select status from notes where id = '${translatedId}'`)).toBe('draft');
	// One slug per family: the translation inherits the source's.
	expect(psql(`select slug from drafts where ref_id = '${translatedId}'`)).toBe(
		psql(`select slug from notes where id = '${id}'`)
	);
	// The working copy carries the body and the language-neutral cover.
	expect(
		psql(
			`select (content like '%Hello notes body%')::text || '/' || coalesce(cover_image, 'none') from drafts where ref_id = '${translatedId}'`
		)
	).toBe(psql(`select 'true/' || coalesce(cover_image, 'none') from notes where id = '${id}'`));

	// The editor opens on the pre-translated copy.
	await expect(page.getByRole('textbox', { name: '\u8f93\u5165\u6b63\u6587...' })).toContainText(
		'Hello notes body',
		{
			timeout: 15000
		}
	);
});

/** Type a title until the input truly holds it (pre-hydration keystrokes are lost). */ async function setTitle(
	page: Page,
	value: string
) {
	const titleInput = page.locator('input[name="title"]');
	await expect(async () => {
		await titleInput.click();
		await page.keyboard.press('Control+A');
		await page.keyboard.type(value);
		await expect(titleInput).toHaveValue(value, { timeout: 1500 });
	}).toPass({ timeout: 30000 });
}

/** Manual save + wait for the saved indicator (manual saves bypass the throttle). */
async function saveDraft(page: Page) {
	await page.getByRole('button', { name: '保存草稿' }).click();
	await expect(byText(page, /已保存/).first()).toBeVisible({ timeout: 30000 });
}

test('trash removes the note from the front; restore brings it back', async ({ page }) => {
	const id = noteId();

	await page.goto(`/admin/notes/edit?id=${id}`);
	await pickNoteAction(page, '移入回收站');
	// Destructive row actions confirm in an alert dialog now that they live in
	// the actions menu instead of the removed settings sheet. The confirm is
	// retried against the DB: a landed click navigates away (the redirect), so
	// the row status - not the dialog's visibility - is the durable signal.
	await expect(async () => {
		if (psql(`select status from notes where id = '${id}'`) === 'trash') return;
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: '移入回收站' })
			.click({ timeout: 2000 });
		await expect
			.poll(() => psql(`select status from notes where id = '${id}'`), { timeout: 5000 })
			.toBe('trash');
	}).toPass({ timeout: 45000 });
	// The status action posts from a dialog and redirects; under a production
	// build with cold route compilation 5s is not always enough.
	await expect
		.poll(() => psql(`select status from notes where id = '${id}'`), { timeout: 30000 })
		.toBe('trash');

	const trashed = await page.goto(`/en/notes/${SLUG}`);
	expect(trashed?.status()).toBe(404);

	await reloadOnPinnedLocale(page, `/admin/notes/edit?id=${id}`);
	await pickNoteAction(page, '从回收站恢复');
	await expect(byText(page, '已从回收站恢复')).toBeVisible({ timeout: 15000 });
	await expect
		.poll(() => psql(`select status from notes where id = '${id}'`), { timeout: 30000 })
		.toBe('published');

	const live = await page.goto(`/en/notes/${SLUG}`);
	expect(live?.status()).toBe(200);
});

test('a stale tab hits the 409 conflict banner and can reload the server state', async ({
	context
}) => {
	const id = noteId();
	const tabA = await context.newPage();
	const tabB = await context.newPage();
	await tabA.goto(`/admin/notes/edit?id=${id}`);
	await tabB.goto(`/admin/notes/edit?id=${id}`);
	await expect(tabA.locator('input[name="title"]')).toHaveValue(/.+/, { timeout: 10000 });
	await expect(tabB.locator('input[name="title"]')).toHaveValue(/.+/, { timeout: 10000 });

	// Tab A saves first (creates/advances the draft); tab B reloads to hold it.
	await setTitle(tabA, 'e2e note alpha v1');
	await saveDraft(tabA);
	await tabB.goto(`/admin/notes/edit?id=${id}`);
	await expect(tabB.locator('input[name="title"]')).toHaveValue('e2e note alpha v1');

	// Tab A advances the draft; tab B's stale version must NOT overwrite it.
	await setTitle(tabA, 'e2e note alpha v2');
	await saveDraft(tabA);
	await setTitle(tabB, 'e2e note alpha v3');
	await tabB.getByRole('button', { name: '保存草稿' }).click();
	await expect(byText(tabB, /内容已在其他窗口更新/).first()).toBeVisible({ timeout: 30000 });

	// The banner's reload adopts the server copy (tab A's write survives).
	await tabB.getByRole('button', { name: '载入服务端最新' }).click();
	await expect(tabB.locator('input[name="title"]')).toHaveValue('e2e note alpha v2', {
		timeout: 10000
	});
	expect(psql(`select title from drafts where ref_id = '${id}'`)).toBe('e2e note alpha v2');
	await tabA.close();
	await tabB.close();
});

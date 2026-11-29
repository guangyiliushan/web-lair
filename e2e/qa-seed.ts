/**
 * QA seed — deterministic, repeatable, local_e2e only.
 *
 * Purpose: give the QA route/journey specs a stable content set (post + note
 * + comment states + quote/thought/moment/project/topic) without depending on
 * whatever rows a previous lane happened to leave in `local_e2e`.
 *
 * Contract:
 *   - refuses to run unless the connected database is exactly `local_e2e`;
 *   - every row uses a fixed UUID / `qa-seed` marker, so reruns are idempotent
 *     (`on conflict (id) do update`, except append-only tables which use
 *     `on conflict (id) do nothing`);
 *   - `--clean` removes exactly those rows (FK order), never anything else;
 *   - touching another database is a hard exit 2 before the first write.
 *
 * Usage:
 *   node --env-file=.env e2e/qa-seed.ts            # apply
 *   node --env-file=.env e2e/qa-seed.ts --clean    # remove seed rows
 *   node --env-file=.env e2e/qa-seed.ts --status   # print counts only
 *
 * Photo fixture (`/photos/e2e-refs`, I-12): bytes must live in object storage,
 * so one extra step precedes apply on a cold database —
 *   pnpm exec tsx scripts/media-import.ts <dir named "data" holding e2e-refs.png>
 * The import owns sniffing/variants/the files row and reuses the `data` tag
 * this seed creates; `--clean` removes the photo, the files row and the tag.
 *
 * Pages are NOT in this seed: `/about` is the `ensure-pages` default row that
 * the pages specs assert on (`scripts/ensure-pages.ts`), so run that instead
 * of writing a page row here — a second `about` row would shadow it.
 */
import postgres from 'postgres';

const DATABASE = 'local_e2e';
const MARKER = 'qa-seed';

const ID = {
	category: '00000000-0000-7000-8000-0000000a0001',
	post: '00000000-0000-7000-8000-0000000a0002',
	postDraft: '00000000-0000-7000-8000-0000000a0003',
	note: '00000000-0000-7000-8000-0000000a0004',
	topic: '00000000-0000-7000-8000-0000000a0005',
	quote: '00000000-0000-7000-8000-0000000a0006',
	thought: '00000000-0000-7000-8000-0000000a0007',
	moment: '00000000-0000-7000-8000-0000000a0008',
	commentApproved: '00000000-0000-7000-8000-0000000a0009',
	commentPending: '00000000-0000-7000-8000-0000000a000a',
	project: '00000000-0000-7000-8000-0000000a000b',
	// I-12/I-13 concrete samples: the QA route inventory points at these exact
	// rows (ids and slugs), so they are FIXED here rather than derived.
	// Pages are NOT seeded here: `/about` + `/about-site` belong to
	// `scripts/ensure-pages.ts` (defaults with is_default=true that the
	// pages specs assert on).
	categoryTech: '01a154c5-b120-77f0-b98c-972f02e77e9b',
	tagData: '01a154ca-7774-7945-a19b-c231f435aa15',
	topicAdmin: '01a17619-3ed9-7e4e-b1d7-e1177da67826',
	reader: 'h1p8qs44HcCQy9ynW8SNH8LgCPy9UiEM'
} as const;

/** File the media import step must create (see `--media` in the header). */
const PHOTO_SLUG = 'e2e-refs';
const PHOTO_FILE_NAME = 'e2e-refs.png';

const args = new Set(process.argv.slice(2));
const clean = args.has('--clean');
const status = args.has('--status');

const url = process.env.DATABASE_URL ?? '';
if (!url) {
	console.error('[qa-seed] DATABASE_URL is not set');
	process.exit(2);
}

const dbName = (() => {
	try {
		return new URL(url).pathname.replace(/^\//, '');
	} catch {
		return '';
	}
})();
if (dbName !== DATABASE) {
	console.error(`[qa-seed] refusing: connected database is "${dbName}", expected "${DATABASE}"`);
	process.exit(2);
}

const sql = postgres(url, { max: 1 });

async function counts() {
	const rows = await sql`
		select
			(select count(*) from posts where slug like ${MARKER + '%'})::int as posts,
			(select count(*) from notes where slug like ${MARKER + '%'})::int as notes,
			(select count(*) from comments where text like ${MARKER + '%'})::int as comments,
			(select count(*) from quotes where content like ${MARKER + '%'})::int as quotes,
			(select count(*) from thoughts where content like ${MARKER + '%'})::int as thoughts,
			(select count(*) from moments where content like ${MARKER + '%'})::int as moments,
			(select count(*) from projects where name like ${MARKER + '%'})::int as projects,
			(select count(*) from topics where slug like ${MARKER + '%'})::int as topics,
			(select count(*) from categories where slug in (${MARKER + '-category'}, 'tech-notes'))::int as categories,
			(select count(*) from tags where slug = 'data')::int as tags,
			(select count(*) from pages where slug in ('about', 'about-site'))::int as pages,
			(select count(*) from photos where slug = ${PHOTO_SLUG})::int as photos,
			(select count(*) from "user" where id = ${ID.reader})::int as readers
	`;
	return rows[0];
}

async function remove(q: postgres.ISql = sql) {
	await q`delete from comments where id in (${ID.commentApproved}, ${ID.commentPending})`;
	await q`delete from post_tags where post_id in (${ID.post}, ${ID.postDraft})`;
	await q`delete from posts where id in (${ID.post}, ${ID.postDraft})`;
	await q`delete from notes where id = ${ID.note}`;
	await q`delete from quotes where id = ${ID.quote}`;
	await q`delete from thoughts where id = ${ID.thought}`;
	await q`delete from moments where id = ${ID.moment}`;
	await q`delete from projects where id = ${ID.project}`;
	// Photo → file → tag: photo_tags cascades off the photo row, and the file
	// row must go before its tag because the media import attached them.
	await q`delete from photos where slug = ${PHOTO_SLUG}`;
	await q`delete from files where file_name = ${PHOTO_FILE_NAME}`;
	await q`delete from tags where id = ${ID.tagData}`;
	await q`delete from topics where id in (${ID.topic}, ${ID.topicAdmin})`;
	await q`delete from categories where id in (${ID.category}, ${ID.categoryTech})`;
	await q`delete from "user" where id = ${ID.reader}`;
}

async function apply(q: postgres.ISql = sql) {
	await q`
		insert into categories (id, name, slug)
		values (${ID.category}, 'QA seed', ${MARKER + '-category'})
		on conflict (id) do update set name = excluded.name, slug = excluded.slug
	`;
	// I-12: `/posts/categories/tech-notes` (public) and
	// `/admin/posts/categories/<id>` (admin) point at ONE row.
	await q`
		insert into categories (id, name, slug, source_lang, name_i18n)
		values (${ID.categoryTech}, 'Tech Notes', 'tech-notes', 'en', '{"zh-cn":"技术笔记"}'::jsonb)
		on conflict (id) do update set name = excluded.name, slug = excluded.slug
	`;
	// I-12: `/posts/tags/data` + `/admin/posts/tags/<id>`; the media import
	// attaches this same tag to the seeded photo (lookup is by slug).
	await q`
		insert into tags (id, slug, name, description)
		values (${ID.tagData}, 'data', 'data', 'M8 QA 冒烟用标签。')
		on conflict (id) do update set slug = excluded.slug, name = excluded.name
	`;
	await q`
		insert into posts (id, title, slug, lang, content, content_format, summary, category_id, status, published_at, allow_comment)
		values
			(${ID.post}, 'QA seed 文章', ${MARKER + '-post'}, 'zh-cn', '# QA seed\\n\\n用于 M8 QA 冒烟与旅程。', 'markdown', 'M8 QA 冒烟用固定文章。', ${ID.category}, 'published', now() - interval '2 hours', true),
			(${ID.postDraft}, 'QA seed 草稿', ${MARKER + '-draft'}, 'zh-cn', '草稿正文', 'markdown', '草稿。', ${ID.category}, 'draft', null, true)
		on conflict (id) do update set
			title = excluded.title, content = excluded.content, status = excluded.status,
			category_id = excluded.category_id
	`;
	await q`
		insert into notes (id, lang, title, slug, status, content, published_at)
		values (${ID.note}, 'zh-cn', 'QA seed 笔记', ${MARKER + '-note'}, 'published', '笔记正文', now() - interval '2 hours')
		on conflict (id) do update set title = excluded.title, content = excluded.content
	`;
	await q`
		insert into topics (id, name, slug, description, source_lang)
		values (${ID.topic}, 'QA seed 话题', ${MARKER + '-topic'}, 'M8 QA 冒烟用话题。', 'zh-cn')
		on conflict (id) do update set name = excluded.name, slug = excluded.slug
	`;
	await q`
		insert into quotes (id, content, source, author)
		values (${ID.quote}, ${MARKER + ' 引用'}, 'QA', 'QA Harness')
		on conflict (id) do update set content = excluded.content
	`;
	await q`
		insert into thoughts (id, content)
		values (${ID.thought}, ${MARKER + ' 想法'})
		on conflict (id) do update set content = excluded.content
	`;
	await q`
		insert into moments (id, content, type)
		values (${ID.moment}, ${MARKER + ' 动态'}, 'tech')
		on conflict (id) do update set content = excluded.content
	`;
	await q`
		insert into projects (id, name, description, provider, external_id, project_url, status, sort_order)
		values (${ID.project}, ${MARKER + ' 项目'}, 'M8 QA 冒烟用项目。', 'github', 'qa-seed-project', 'https://github.com/example/qa-seed', 'published', 999)
		on conflict (id) do update set name = excluded.name, status = excluded.status
	`;
	await q`
		insert into comments (id, post_id, author, text, state, pin, is_owner_reply)
		values (${ID.commentApproved}, ${ID.post}, 'QA Owner', ${MARKER + ' 已通过评论'}, 'approved', false, true)
		on conflict (id) do update set text = excluded.text, state = excluded.state
	`;
	await q`
		insert into comments (id, post_id, author, text, state)
		values (${ID.commentPending}, ${ID.post}, 'QA Guest', ${MARKER + ' 待审评论'}, 'pending')
		on conflict (id) do update set text = excluded.text, state = excluded.state
	`;
	// I-12: a second topic carries the admin detail sample id; the public
	// `/notes/topics/qa-seed-topic` sample keeps using the first row.
	await q`
		insert into topics (id, name, slug, description, source_lang)
		values (${ID.topicAdmin}, 'QA seed topic admin', 'qa-seed-topic-admin', 'M8 QA 管理端话题。', 'zh-cn')
		on conflict (id) do update set name = excluded.name, slug = excluded.slug
	`;
	// I-12: `/admin/readers/<id>` — better-auth public id (text key).
	await q`
		insert into "user" (id, name, email, email_verified)
		values (${ID.reader}, 'QA Seed Reader', ${MARKER + '-reader@example.com'}, true)
		on conflict (id) do update set name = excluded.name, email = excluded.email
	`;
	// I-12: `/photos/e2e-refs`. The BYTES come from the media import step
	// (`scripts/media-import.ts`), which owns sniffing, variants and the
	// files row; a hand-written files row would 404 every variant through
	// `/i`. This insert only backfills the gallery row when the import ran.
	await q`
		insert into photos (file_id, slug, title, description, taken_at, is_visible)
		select f.id, ${PHOTO_SLUG},
			'{"zh-cn":"QA seed 照片","en":"QA seed photo"}'::jsonb, null,
			now() - interval '3 hours', true
		from files f
		where f.file_name = ${PHOTO_FILE_NAME}
		on conflict (slug) do nothing
	`;
}

try {
	if (status) {
		console.log('[qa-seed] status', JSON.stringify(await counts()));
	} else if (clean) {
		await sql.begin((tx) => remove(tx));
		console.log('[qa-seed] cleaned', JSON.stringify(await counts()));
	} else {
		await sql.begin((tx) => apply(tx));
		console.log('[qa-seed] applied', JSON.stringify(await counts()));
	}
} finally {
	await sql.end({ timeout: 5 });
}

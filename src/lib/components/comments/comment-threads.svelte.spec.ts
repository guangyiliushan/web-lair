import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import { formatDateTime } from '$lib/utils/i18n';
import CommentsSection from './CommentsSection.svelte';
import type { ThreadReply, ThreadRoot, ThreadsPage } from './types';

// Pin the UI locale for copy assertions (official paraglide escape hatch,
// mirrors toolbar-formats.svelte.spec.ts).
overwriteGetLocale(() => 'zh-cn');

function root(overrides: Partial<ThreadRoot> = {}): ThreadRoot {
	return {
		id: 'root-1',
		text: '你好',
		author: 'Alice',
		avatar: null,
		isOwner: false,
		isPending: false,
		createdAt: new Date('2026-09-29T12:00:00Z'),
		editedAt: null,
		isMine: false,
		pin: false,
		isDeleted: false,
		anchor: null,
		replies: [],
		...overrides
	};
}

function reply(overrides: Partial<ThreadReply> = {}): ThreadReply {
	return {
		id: 'reply-1',
		text: '收到',
		author: 'Bob',
		avatar: null,
		isOwner: false,
		isPending: false,
		createdAt: new Date('2026-09-29T13:00:00Z'),
		editedAt: null,
		isMine: false,
		replyToAuthor: null,
		...overrides
	};
}

function threadsPage(roots: ThreadRoot[], overrides: Partial<ThreadsPage> = {}): ThreadsPage {
	return {
		roots,
		orphans: [],
		visibleCount: roots.reduce((sum, item) => sum + 1 + item.replies.length, 0),
		orphanCount: 0,
		truncated: false,
		...overrides
	};
}

const BASE = {
	targetType: 'post' as const,
	canComment: true,
	emailVerified: true,
	loginUrl: null,
	form: null
};

const clickBySelector = async (selector: string) => {
	const element = document.querySelector(selector);
	if (!element) throw new Error(`${selector} not found`);
	await page.elementLocator(element).click();
};

describe('CommentsSection', () => {
	it('renders title with count, empty state and the composer', async () => {
		await render(CommentsSection, { ...BASE, threads: threadsPage([]) });
		await expect.element(page.getByRole('heading', { name: /评论/ })).toBeInTheDocument();
		await expect.element(page.getByText('还没有评论，来说点什么吧。')).toBeInTheDocument();
		await expect.element(page.getByRole('textbox', { name: '评论内容' })).toBeInTheDocument();
		expect(document.querySelector('#comments')?.getAttribute('data-comment-target')).toBe('post');
	});

	it('guides guests to sign in instead of showing the composer', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([]),
			canComment: false,
			emailVerified: false,
			loginUrl: '/login?redirectTo=%2Fposts%2Fx'
		});
		await expect.element(page.getByText('登录后参与讨论。')).toBeInTheDocument();
		const link = page.getByRole('link', { name: '登录' });
		await expect.element(link).toBeInTheDocument();
		await expect.element(link).toHaveAttribute('href', '/login?redirectTo=%2Fposts%2Fx');
		expect(document.querySelectorAll('textarea').length).toBe(0);
	});

	it('shows the verify-email hint for signed-in unverified readers', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([]),
			canComment: false,
			emailVerified: false
		});
		await expect.element(page.getByText('验证邮箱后即可发表评论。')).toBeInTheDocument();
		expect(document.querySelectorAll('textarea').length).toBe(0);
	});

	it('renders owner, pending and pin badges plus the thread count', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ isOwner: true, isPending: true, pin: true })])
		});
		await expect.element(page.getByText('站长')).toBeInTheDocument();
		await expect.element(page.getByText('审核中')).toBeInTheDocument();
		await expect.element(page.getByText('置顶')).toBeInTheDocument();
		await expect.element(page.getByRole('heading', { name: /评论/ })).toHaveTextContent('(1)');
	});

	it('renders owner/pending badges on replies too', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ replies: [reply({ isOwner: true, isPending: true })] })])
		});
		const item = document.querySelector('[data-comment-id="reply-1"]');
		expect(item?.textContent).toContain('站长');
		expect(item?.textContent).toContain('审核中');
	});

	it('hides the reply entry on pending rows (the server would refuse them)', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ isPending: true })])
		});
		expect(document.querySelector('[data-reply-target="root-1"]')).toBeNull();
	});

	it('keeps the floor for a deleted root while its replies stay visible', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ isDeleted: true, text: '', author: null, replies: [reply()] })])
		});
		await expect.element(page.getByText('该评论已删除。')).toBeInTheDocument();
		await expect.element(page.getByText('收到')).toBeInTheDocument();
		expect(document.body.textContent).not.toContain('Alice');
	});

	it('resolves the reply chip only for nested replies', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([
				root({
					replies: [
						reply({ id: 'reply-1', author: 'Bob' }),
						reply({ id: 'reply-2', author: 'Cara', replyToAuthor: 'Bob' })
					]
				})
			])
		});
		await expect.element(page.getByText('回复 Bob')).toBeInTheDocument();
		expect(document.querySelectorAll('[data-comment-id="root-1"] time').length).toBe(3);
	});

	it('autolinks http(s) URLs with the hardened rel set and keeps exact text', async () => {
		// Typed without the trailing slash: display keeps the typed text while
		// the href carries the normalised form - a discriminator so swapping
		// `segment.href` for `segment.text` cannot stay green.
		const text = '看这个 https://example.com 吧';
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ text })])
		});
		const anchor = document.querySelector('[data-comment-id="root-1"] a');
		expect(anchor?.getAttribute('href')).toBe('https://example.com/');
		expect(anchor?.getAttribute('target')).toBe('_blank');
		const rel = anchor?.getAttribute('rel') ?? '';
		for (const value of ['nofollow', 'ugc', 'noopener', 'noreferrer']) {
			expect(rel).toContain(value);
		}
		// Whitespace nail: the segment template must not inject stray nodes.
		const body = document.querySelector('[data-comment-id="root-1"] [data-comment-body]');
		expect(body?.textContent).toBe(text);
	});

	it('toggles one inline reply composer at a time with the right parent id', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ replies: [reply()] })])
		});
		const clickReplyTarget = async (id: string) => {
			const button = document.querySelector(`[data-reply-target="${id}"]`);
			if (!button) throw new Error(`reply button for ${id} not found`);
			await page.elementLocator(button).click();
		};
		expect(document.querySelectorAll('textarea').length).toBe(1);

		await clickReplyTarget('root-1');
		await expect.poll(() => document.querySelectorAll('textarea').length).toBe(2);
		expect(document.querySelector('input[name="parentId"]')?.getAttribute('value')).toBe('root-1');
		expect(
			document.querySelector('input[name="parentId"]')?.closest('form')?.getAttribute('action')
		).toBe('?/reply');
		expect(
			document.querySelector('[data-reply-target="root-1"]')?.getAttribute('aria-expanded')
		).toBe('true');

		await clickReplyTarget('reply-1');
		await expect
			.poll(() => document.querySelector('input[name="parentId"]')?.getAttribute('value'))
			.toBe('reply-1');
		expect(document.querySelectorAll('textarea').length).toBe(2);

		await page.getByRole('button', { name: '取消' }).click();
		await expect.poll(() => document.querySelectorAll('textarea').length).toBe(1);
	});

	it('nails the success flash and the error alert', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([]),
			form: { submitted: 'pending' }
		});
		await expect.element(page.getByText('已提交，待审核。')).toBeInTheDocument();
	});

	it('flashes the soft-delete notice from the form result', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root()]),
			form: { deleted: true }
		});
		await expect.element(page.getByText('该评论已删除。')).toBeInTheDocument();
	});

	it('renders a failed submission as an alert', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([]),
			form: { message: '提交失败' }
		});
		const alert = document.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain('提交失败');
		// The section pulls focus to the alert so the failure is not missed.
		await expect.poll(() => document.activeElement === alert).toBe(true);
	});

	it('shows the truncation note when the page was capped', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root()], { truncated: true })
		});
		await expect.element(page.getByText('评论过多，仅显示前一部分。')).toBeInTheDocument();
	});

	it('shows edit and delete entries only on the viewers own comments', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([
				root({ id: 'root-1', isMine: true, replies: [reply({ id: 'reply-1', isMine: true })] }),
				root({ id: 'root-2' })
			])
		});
		expect(document.querySelector('[data-edit-target="root-1"]')).not.toBeNull();
		expect(document.querySelector('[data-delete-target="root-1"]')).not.toBeNull();
		expect(document.querySelector('[data-edit-target="reply-1"]')).not.toBeNull();
		expect(document.querySelector('[data-edit-target="root-2"]')).toBeNull();
		expect(document.querySelector('[data-delete-target="root-2"]')).toBeNull();
		// Row-scoped accessible names: N threads must not surface N identically
		// named edit/delete buttons.
		expect(
			document.querySelector('[data-edit-target="root-1"]')?.getAttribute('aria-label')
		).toContain('Alice');
		expect(
			document.querySelector('[data-delete-target="root-1"]')?.getAttribute('aria-label')
		).toContain('Alice');
		expect(document.querySelector('[data-reply-target="root-1"]')?.getAttribute('aria-label')).toBe(
			'回复 Alice'
		);
	});

	it('renders the edited marker as a time element with the edit stamp', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([
				root({ editedAt: new Date('2026-10-09T12:00:00Z') }),
				root({ id: 'root-2' })
			])
		});
		const marker = [...document.querySelectorAll('[data-comment-id="root-1"] time')].find(
			(el) => el.textContent?.trim() === '已编辑'
		);
		expect(marker).toBeTruthy();
		expect(marker?.getAttribute('datetime')).toBe('2026-10-09T12:00:00.000Z');
		// The tooltip pins the human-readable stamp itself, not just its presence.
		expect(marker?.getAttribute('title')).toBe(formatDateTime(new Date('2026-10-09T12:00:00Z')));
		// A never-edited row carries no marker at all.
		expect(
			[...document.querySelectorAll('[data-comment-id="root-2"] time')].some(
				(el) => el.textContent?.trim() === '已编辑'
			)
		).toBe(false);
	});

	it('opens the edit composer pre-filled with the row id and the ?/edit action', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ isMine: true })])
		});
		const editButton = document.querySelector('[data-edit-target="root-1"]');
		if (!editButton) throw new Error('edit button not found');
		await page.elementLocator(editButton).click();
		await expect.poll(() => document.querySelectorAll('textarea').length).toBe(2);
		const form = document.querySelector('form[action="?/edit"]');
		expect(form).not.toBeNull();
		expect(form?.querySelector('input[name="id"]')?.getAttribute('value')).toBe('root-1');
		const textarea = form?.querySelector('textarea') as HTMLTextAreaElement | null;
		expect(textarea?.value).toBe('你好');
		expect(form?.textContent).toContain('修改后需重新审核。');
		expect(form?.textContent).toContain('保存');
		// The open path focuses the textarea through an explicit ref.focus()
		// (the native autofocus attribute is a no-op here).
		await expect.poll(() => document.activeElement === textarea).toBe(true);

		// The edit trigger toggles like reply/delete.
		const again = document.querySelector('[data-edit-target="root-1"]');
		if (!again) throw new Error('edit button lost');
		await page.elementLocator(again).click();
		await expect.poll(() => document.querySelector('form[action="?/edit"]')).toBeNull();
	});

	it('asks for confirmation before posting a delete', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ isMine: true })])
		});
		const deleteButton = document.querySelector('[data-delete-target="root-1"]');
		if (!deleteButton) throw new Error('delete button not found');
		await page.elementLocator(deleteButton).click();
		await expect
			.poll(() => document.querySelector('[data-slot="comment-delete-confirm"]') !== null)
			.toBe(true);
		const confirm = document.querySelector('[data-slot="comment-delete-confirm"]');
		expect(confirm?.getAttribute('action')).toBe('?/delete');
		expect(confirm?.querySelector('input[name="id"]')?.getAttribute('value')).toBe('root-1');
		expect(confirm?.textContent).toContain('确定删除这条评论吗？');
		// The action label is distinct from the trigger's (SR disambiguation).
		expect(confirm?.textContent).toContain('确认删除');
		expect(
			document.querySelector('[data-delete-target="root-1"]')?.getAttribute('aria-expanded')
		).toBe('true');
		const question = confirm?.querySelector('[data-delete-confirm-text]');
		expect(question?.id).toBeTruthy();
		// The action button points at the question, which carries no live region.
		expect(confirm?.querySelector('button[type="submit"]')?.getAttribute('aria-describedby')).toBe(
			question?.id
		);
		expect(question?.getAttribute('aria-live')).toBeNull();
		const cancel = confirm?.querySelector('button[type="button"]');
		if (!cancel) throw new Error('cancel button not found');
		await page.elementLocator(cancel).click();
		await expect
			.poll(() => document.querySelector('[data-slot="comment-delete-confirm"]'))
			.toBeNull();
		expect(document.querySelector('[data-edit-target="root-1"]')).not.toBeNull();
	});

	it('keeps the delete confirmation and the other surfaces mutually exclusive', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ isMine: true })])
		});
		const confirmVisible = () =>
			document.querySelector('[data-slot="comment-delete-confirm"]') !== null;

		await clickBySelector('[data-delete-target="root-1"]');
		await expect.poll(confirmVisible).toBe(true);
		await clickBySelector('[data-edit-target="root-1"]');
		await expect.poll(() => document.querySelector('form[action="?/edit"]') !== null).toBe(true);
		expect(confirmVisible()).toBe(false);

		// The delete trigger is a real toggle.
		await clickBySelector('[data-delete-target="root-1"]');
		await expect.poll(confirmVisible).toBe(true);
		expect(document.querySelector('form[action="?/edit"]')).toBeNull();
		await clickBySelector('[data-delete-target="root-1"]');
		await expect.poll(confirmVisible).toBe(false);
	});

	it('keeps reply and edit mutually exclusive per comment', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ isMine: true })])
		});
		await clickBySelector('[data-reply-target="root-1"]');
		await expect.poll(() => document.querySelectorAll('textarea').length).toBe(2);
		await clickBySelector('[data-edit-target="root-1"]');
		await expect.poll(() => document.querySelector('form[action="?/edit"]') !== null).toBe(true);
		expect(document.querySelector('form[action="?/reply"]')).toBeNull();
		expect(document.querySelectorAll('textarea').length).toBe(2);
	});
});

describe('CommentsSection segment anchors', () => {
	it('renders the quote chip and the jump link for a resolved anchor', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([
				root({ anchor: { quote: '被选中的文字', orphaned: false, targetId: 'c-root-1' } })
			])
		});
		const chip = document.querySelector('[data-slot="comment-anchor"]');
		expect(chip?.textContent).toContain('被选中的文字');
		const link = page.getByRole('link', { name: '跳至原文' });
		await expect.element(link).toBeInTheDocument();
		await expect.element(link).toHaveAttribute('href', '#c-root-1');
	});

	it('folds orphaned anchors away from the main list and keeps them countable', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([], {
				orphans: [
					root({
						id: 'orphan-1',
						anchor: { quote: '已消失的文字', orphaned: true, targetId: null }
					})
				],
				orphanCount: 1
			})
		});

		// The count sits next to the main one (never silently hidden).
		const count = document.querySelector('[data-slot="comment-orphan-count"]');
		expect(count?.textContent).toContain('条评论无法对应正文');

		// Folded by default, with the quote inside and no jump link (no target).
		const fold = document.querySelector(
			'[data-slot="comment-orphans"]'
		) as HTMLDetailsElement | null;
		expect(fold).not.toBeNull();
		expect(fold?.open).toBe(false);
		expect(fold?.textContent).toContain('已消失的文字');
		expect(fold?.querySelector('a[href^="#c-"]')).toBeNull();
	});

	it('does not claim "no comments" while orphaned threads exist', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([], {
				orphans: [
					root({ id: 'orphan-1', anchor: { quote: '旧文', orphaned: true, targetId: null } })
				],
				orphanCount: 1
			})
		});
		// The empty state and the fold must never contradict each other.
		expect(document.body.textContent).not.toContain('还没有评论');
		await expect.element(page.getByRole('heading', { name: /评论/ })).toHaveTextContent('(0)');
		const fold = document.querySelector('[data-slot="comment-orphans"]');
		expect(fold?.textContent).toContain('原文已修改');
		expect(fold?.querySelector('summary')?.textContent).toContain('(1)');
	});

	it('renders no chip for an article-level comment', async () => {
		await render(CommentsSection, { ...BASE, threads: threadsPage([root()]) });
		expect(document.querySelector('[data-slot="comment-anchor"]')).toBeNull();
	});

	it('labels a cross-language fold with its own readable reason (W5)', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([], {
				orphans: [
					root({
						id: 'orphan-x',
						anchor: {
							quote: '別の言語の引用',
							orphaned: true,
							orphanReason: 'cross-language',
							targetId: null
						}
					})
				],
				orphanCount: 1
			})
		});

		const fold = document.querySelector('[data-slot="comment-orphans"]');
		expect(fold?.textContent).toContain('来自另一语言版本');
		// The quote stays visible inside the fold; there is no dead jump link.
		expect(fold?.textContent).toContain('別の言語の引用');
		expect(fold?.querySelector('a[href^="#c-"]')).toBeNull();
	});

	it('gives every list row a #comment-<id> deep-link target', async () => {
		await render(CommentsSection, {
			...BASE,
			threads: threadsPage([root({ id: 'root-9', replies: [reply({ id: 'reply-9' })] })])
		});
		expect(document.getElementById('comment-root-9')).not.toBeNull();
		expect(document.getElementById('comment-reply-9')).not.toBeNull();
		// tabindex -1 makes the deep-link focus land on the row, not the body.
		expect(document.getElementById('comment-root-9')?.getAttribute('tabindex')).toBe('-1');
	});
});

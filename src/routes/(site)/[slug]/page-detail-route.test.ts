import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The universal md-page route: strict language
 * serving (missing locale → 404 with an ordered hint, never a fallback),
 * external / contentless rows as plain 404s, hidden rows directly reachable,
 * display-field fallback for the head, and the content-locales hreflang set.
 * The db module is mocked with a queue of select results; the pages service
 * runs for real on top of it.
 */
const { dbMock, state, service } = vi.hoisted(() => ({
	dbMock: {} as Record<string, unknown>,
	state: { selectResults: [] as unknown[][] },
	service: {
		renderDiscussion: vi.fn(),
		resolveCommentPageTarget: vi.fn(),
		submitComment: vi.fn(),
		commentEditAction: vi.fn(),
		commentDeleteAction: vi.fn(),
		requireUser: vi.fn()
	}
}));

vi.mock('$lib/server/db', () => ({ db: dbMock }));
vi.mock('$lib/server/services/comment-render', () => ({
	renderDiscussion: service.renderDiscussion
}));
vi.mock('$lib/server/services/comments', () => ({
	resolveCommentPageTarget: service.resolveCommentPageTarget,
	submitComment: service.submitComment,
	// Imported by the real comments-actions adapter below; never called here
	// (its handlers are mocked) but the binding must exist.
	editComment: vi.fn(),
	deleteComment: vi.fn()
}));
vi.mock('$lib/server/services/comments-actions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/services/comments-actions')>();
	return {
		commentEditAction: service.commentEditAction,
		commentDeleteAction: service.commentDeleteAction,
		// The real mapping: the route's submit path rides on it, so the mock must
		// not fake it away.
		commentSubmitResponse: actual.commentSubmitResponse,
		readCommentAnchorDraft: actual.readCommentAnchorDraft
	};
});
vi.mock('$lib/server/authz', () => ({ requireUser: service.requireUser }));
vi.mock('$lib/paraglide/runtime', () => ({
	getLocale: () => 'en',
	localizeHref: (href: string, options?: { locale?: string }) =>
		`/${options?.locale ?? 'en'}${href}`,
	locales: ['en', 'zh-cn', 'ja']
}));
vi.mock('$lib/paraglide/messages', () => ({
	m: new Proxy({}, { get: (_target, prop) => () => String(prop) })
}));

import { actions, load } from './+page.server';

function makeChain(result: unknown[]) {
	const self: unknown = new Proxy(
		{},
		{
			get(_target, prop) {
				if (prop === 'then') {
					return (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
				}
				return () => self;
			}
		}
	);
	return self;
}

const pageRow = {
	id: 'p-1',
	slug: 'about',
	title: { en: 'About Me', 'zh-cn': '关于我' },
	description: { en: 'About desc' },
	content: { en: '# About\n\nBody', 'zh-cn': '# 关于' },
	externalUrl: null,
	status: 'visible',
	icon: null,
	isDefault: false,
	sortOrder: 1
};

const threads = { roots: [], visibleCount: 0, truncated: false };

function makeEvent(slug = 'about', overrides: Record<string, unknown> = {}) {
	return {
		params: { slug },
		url: new URL('http://localhost/en/about'),
		locals: { user: null, profile: null },
		...overrides
	} as never;
}

beforeEach(() => {
	state.selectResults = [];
	for (const fn of Object.values(service)) fn.mockReset?.();
	service.renderDiscussion.mockResolvedValue({
		html: '<rendered># About\n\nBody</rendered>',
		discussion: threads,
		headings: []
	});
	service.resolveCommentPageTarget.mockResolvedValue(null);
	service.submitComment.mockResolvedValue({ kind: 'created', id: 'c-1', state: 'pending' });
	service.requireUser.mockReturnValue({ id: 'u-1', name: 'Reader', emailVerified: true });
	Object.assign(dbMock, {
		select: vi.fn(() => makeChain(state.selectResults.shift() ?? []))
	});
});

describe('(site)/[slug] load — universal md page', () => {
	it('serves the current-locale body with the content-locales hreflang set', async () => {
		state.selectResults = [[pageRow]];

		const data = (await load(makeEvent())) as {
			seo: { path: string; alternates: { lang: string; path: string }[] };
			page: { slug: string; title: string; description: string | null };
			html: string;
			viewer: { emailVerified: boolean; canComment: boolean; loginUrl: string | null };
			discussion: unknown;
		};

		expect(service.renderDiscussion).toHaveBeenCalledWith({
			markdown: '# About\n\nBody',
			targetType: 'page',
			targetId: 'p-1',
			viewerId: null,
			lang: 'en',
			showCountry: false
		});
		expect(data.html).toContain('rendered');
		expect(data.seo.path).toBe('/about');
		expect(data.seo.alternates).toEqual([
			{ lang: 'en', path: '/about' },
			{ lang: 'zh-cn', path: '/about' }
		]);
		expect(data.page).toEqual({ slug: 'about', title: 'About Me', description: 'About desc' });
		// Guests get the login link; threads always load (pages have no per-row switch).
		expect(data.viewer).toEqual({
			emailVerified: false,
			canComment: false,
			loginUrl: '/login?redirectTo=%2Fen%2Fabout',
			privacyNotice: true,
			commentsClosed: false,
			countryOptIn: false
		});
		expect(data.discussion).toEqual(threads);
	});

	it('404s with an ordered language hint when the body lacks the locale (strict serving)', async () => {
		state.selectResults = [[{ ...pageRow, content: { 'zh-cn': '# 关于', ja: '# 情報' } }]];

		await expect(load(makeEvent())).rejects.toMatchObject({
			status: 404,
			body: {
				message: 'error_page_language_hint',
				available: [
					{ lang: 'zh-cn', href: '/zh-cn/about' },
					{ lang: 'ja', href: '/ja/about' }
				]
			}
		});
		expect(service.renderDiscussion).not.toHaveBeenCalled();
	});

	it('404s for unknown slugs, external rows and rows without content', async () => {
		state.selectResults = [
			[],
			[{ ...pageRow, externalUrl: 'https://example.com' }],
			[{ ...pageRow, content: null }]
		];

		for (let i = 0; i < 3; i += 1) {
			await expect(load(makeEvent())).rejects.toMatchObject({ status: 404 });
		}
	});

	it('serves hidden rows directly (hiding is a menu-level concern)', async () => {
		state.selectResults = [[{ ...pageRow, status: 'hidden' }]];

		const data = (await load(makeEvent())) as { html: string };

		expect(data.html).toContain('rendered');
	});

	it('404s without a hint when the content object carries no usable locale', async () => {
		state.selectResults = [[{ ...pageRow, content: {} }]];

		await expect(load(makeEvent())).rejects.toMatchObject({
			status: 404,
			body: { message: 'Not found' }
		});
	});

	it('falls display fields back through the chain while the body stays strict', async () => {
		state.selectResults = [[{ ...pageRow, title: { 'zh-cn': '关于我' }, description: null }]];

		const data = (await load(makeEvent())) as {
			page: { title: string; description: string | null };
		};

		expect(data.page.title).toBe('关于我');
		expect(data.page.description).toBeNull();
	});

	it('404s locale-shaped slugs before touching the registry', async () => {
		await expect(load(makeEvent('en'))).rejects.toMatchObject({ status: 404 });
		await expect(load(makeEvent('zh-cn'))).rejects.toMatchObject({ status: 404 });
		await expect(load(makeEvent('ja'))).rejects.toMatchObject({ status: 404 });
		expect(dbMock.select).not.toHaveBeenCalled();
	});

	it('hints only locales that truly carry content (blank and unknown keys excluded)', async () => {
		state.selectResults = [[{ ...pageRow, content: { en: '   ', 'zh-cn': '# 关于', fr: 'x' } }]];

		await expect(load(makeEvent())).rejects.toMatchObject({
			status: 404,
			body: {
				message: 'error_page_language_hint',
				available: [{ lang: 'zh-cn', href: '/zh-cn/about' }]
			}
		});
	});

	it('passes the viewer through: signed-in readers load their own threads', async () => {
		state.selectResults = [[pageRow]];

		const data = (await load(
			makeEvent('about', {
				locals: { user: { id: 'u-9', emailVerified: true }, profile: null }
			})
		)) as { viewer: { emailVerified: boolean; canComment: boolean; loginUrl: string | null } };

		expect(data.viewer).toEqual({
			emailVerified: true,
			canComment: true,
			loginUrl: null,
			privacyNotice: true,
			commentsClosed: false,
			countryOptIn: false
		});
		expect(service.renderDiscussion).toHaveBeenCalledWith(
			expect.objectContaining({ viewerId: 'u-9', lang: 'en', targetType: 'page' })
		);
	});
});

describe('(site)/[slug] comment actions', () => {
	it('submits through the slug-resolved page target', async () => {
		service.resolveCommentPageTarget.mockResolvedValue('p-1');
		const fd = new FormData();
		fd.set('text', 'hello page');

		const result = await actions.comment(
			makeEvent('about', { request: { formData: vi.fn(async () => fd) } })
		);

		expect(result).toEqual({ submitted: 'pending' });
		expect(service.resolveCommentPageTarget).toHaveBeenCalledWith('en', 'about');
		expect(service.submitComment).toHaveBeenCalledWith({
			targetType: 'page',
			targetId: 'p-1',
			lang: 'en',
			parentId: null,
			anchor: null,
			text: 'hello page',
			user: { id: 'u-1', name: 'Reader', emailVerified: true },
			author: 'Reader',
			avatar: null,
			ip: null,
			geo: { country: null, region: null },
			showCountry: false,
			now: expect.any(Date)
		});
	});

	it('forwards a segment anchor draft from the shared parser', async () => {
		service.resolveCommentPageTarget.mockResolvedValue('p-1');
		const fd = new FormData();
		fd.set('text', 'anchored');
		fd.set('anchorOrd', '1');
		fd.set('anchorStart', '0');
		fd.set('anchorEnd', '4');
		fd.set('anchorExact', 'text');
		fd.set('anchorLength', '100');
		fd.set('anchorFingerprint', 'deadbeef');

		await actions.comment(makeEvent('about', { request: { formData: vi.fn(async () => fd) } }));

		expect(service.submitComment).toHaveBeenCalledWith(
			expect.objectContaining({
				anchor: {
					ord: 1,
					start: 0,
					end: 4,
					exact: 'text',
					blockLength: 100,
					blockFingerprint: 'deadbeef'
				}
			})
		);
	});

	it('rejects a partial anchor payload instead of degrading to an article comment', async () => {
		service.resolveCommentPageTarget.mockResolvedValue('p-1');
		const fd = new FormData();
		fd.set('text', 'anchored');
		fd.set('anchorOrd', '1');

		const result = await actions.comment(
			makeEvent('about', { request: { formData: vi.fn(async () => fd) } })
		);

		expect(result).toMatchObject({ status: 400, data: { message: 'comment_error_generic' } });
		expect(service.submitComment).not.toHaveBeenCalled();
	});

	it('maps the service failures onto the localized responses', async () => {
		service.resolveCommentPageTarget.mockResolvedValue('p-1');
		const cases: Array<[string, number, string]> = [
			['throttled', 429, 'comment_throttled'],
			['unverified', 403, 'comment_verify_hint'],
			['parent-unavailable', 400, 'comment_error_parent'],
			['target-unavailable', 404, 'comment_error_unavailable'],
			['empty', 400, 'comment_error_generic'],
			['too-long', 400, 'comment_error_generic']
		];
		for (const [kind, status, message] of cases) {
			service.submitComment.mockResolvedValue({ kind });
			const fd = new FormData();
			fd.set('text', 'x');
			const result = await actions.comment(
				makeEvent('about', { request: { formData: vi.fn(async () => fd) } })
			);
			expect(result, kind).toMatchObject({ status, data: { message } });
		}
	});

	it('reads the parentId for replies only, mirroring the posts host', async () => {
		service.resolveCommentPageTarget.mockResolvedValue('p-1');
		const fd = new FormData();
		fd.set('text', 'r');
		fd.set('parentId', 'aaaaaaaa-1111-1111-1111-111111111111');
		const request = { request: { formData: vi.fn(async () => fd) } };

		await actions.comment(makeEvent('about', request));
		expect(service.submitComment).toHaveBeenCalledWith(expect.objectContaining({ parentId: null }));

		await actions.reply(makeEvent('about', request));
		expect(service.submitComment).toHaveBeenLastCalledWith(
			expect.objectContaining({ parentId: 'aaaaaaaa-1111-1111-1111-111111111111' })
		);
	});

	it('blocks unverified readers before resolution or submit (posts twin)', async () => {
		service.requireUser.mockReturnValue({ id: 'u-1', name: 'Reader', emailVerified: false });
		const fd = new FormData();
		fd.set('text', 'hi');
		const result = await actions.comment(
			makeEvent('about', { request: { formData: vi.fn(async () => fd) } })
		);
		expect(result).toMatchObject({ status: 403, data: { message: 'comment_verify_hint' } });
		expect(service.resolveCommentPageTarget).not.toHaveBeenCalled();
		expect(service.submitComment).not.toHaveBeenCalled();
	});

	it('404s when the slug no longer resolves to a commentable page', async () => {
		const fd = new FormData();
		fd.set('text', 'x');

		const result = await actions.comment(
			makeEvent('about', { request: { formData: vi.fn(async () => fd) } })
		);

		expect(result).toMatchObject({ status: 404, data: { message: 'comment_error_unavailable' } });
		expect(service.submitComment).not.toHaveBeenCalled();
	});

	it('wires edit and delete onto the shared handlers (single home)', () => {
		expect(actions.edit).toBe(service.commentEditAction);
		expect(actions.delete).toBe(service.commentDeleteAction);
	});
});

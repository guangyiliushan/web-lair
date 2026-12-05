import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Route-level tests for the public note detail page: open rows render
 * and load their threads, gated rows ship the public shell only (body and
 * metadata withheld, no discussion) until the unlock cookie verifies, the
 * slug fallback 301s exactly once, missing languages 404 with an ordered
 * hint, and the unlock action verifies → signs → sets the row cookie while
 * counting only FAILED attempts against the limiter.
 */
const { dbMock, state, service } = vi.hoisted(() => {
	const dbMock: Record<string, unknown> = {};
	const state = { selectQueue: [] as unknown[][] };
	const service = {
		findVisibleNote: vi.fn(),
		getNoteBody: vi.fn(),
		getNoteGateRecord: vi.fn(),
		listVisibleGroupVersions: vi.fn(),
		listVisibleNoteLanguages: vi.fn(),
		findSlugTargetId: vi.fn(),
		loadThreads: vi.fn(),
		getNoteMeta: vi.fn(),
		submitComment: vi.fn(),
		editComment: vi.fn(),
		deleteComment: vi.fn(),
		verifyNotePassword: vi.fn(),
		verifyNoteUnlockToken: vi.fn(),
		signNoteUnlockToken: vi.fn(),
		noteGateTtlSeconds: vi.fn(),
		renderMarkdownToHtml: vi.fn(),
		getOption: vi.fn(),
		requireUser: vi.fn(),
		rateLimit: vi.fn(),
		getCache: vi.fn(),
		noteDateLabel: vi.fn()
	};
	return { dbMock, state, service };
});

vi.mock('$lib/server/db', () => ({ db: dbMock }));
vi.mock('$lib/server/services/notes', () => ({
	findVisibleNote: service.findVisibleNote,
	getNoteBody: service.getNoteBody,
	getNoteGateRecord: service.getNoteGateRecord,
	getNoteMeta: service.getNoteMeta,
	listVisibleGroupVersions: service.listVisibleGroupVersions,
	listVisibleNoteLanguages: service.listVisibleNoteLanguages
}));
vi.mock('$lib/server/services/note-gate', () => ({
	verifyNotePassword: service.verifyNotePassword,
	verifyNoteUnlockToken: service.verifyNoteUnlockToken,
	signNoteUnlockToken: service.signNoteUnlockToken,
	noteGateTtlSeconds: service.noteGateTtlSeconds,
	noteUnlockCookieName: (id: string) => `wl_note_${id}`,
	NOTE_GATE_RATE_LIMIT: { limit: 5, windowSeconds: 60 }
}));
vi.mock('$lib/server/services/comments', () => ({
	loadThreads: service.loadThreads,
	submitComment: service.submitComment,
	editComment: service.editComment,
	deleteComment: service.deleteComment
}));
vi.mock('$lib/server/services/slug-resolver', () => ({
	findSlugTargetId: service.findSlugTargetId
}));
vi.mock('$lib/server/config/options-registry', () => ({
	getOption: service.getOption
}));
vi.mock('$lib/server/markdown', () => ({
	renderMarkdownToHtml: service.renderMarkdownToHtml
}));
// The route renders through the comment read entry; pass the
// input through so the existing `loadThreads` / renderer assertions stay the
// contract under test.
vi.mock('$lib/server/services/comment-render', () => ({
	renderDiscussion: vi.fn(async (input: { markdown: string } & Record<string, unknown>) => {
		const { markdown, ...rest } = input;
		return {
			html: await service.renderMarkdownToHtml(markdown),
			discussion: await service.loadThreads(rest),
			headings: []
		};
	})
}));
vi.mock('$lib/server/authz', () => ({
	requireUser: service.requireUser
}));
vi.mock('$lib/server/cache', () => ({ getCache: service.getCache }));
vi.mock('$lib/server/cache/store', () => ({ rateLimit: service.rateLimit }));
vi.mock('$lib/utils/note-date', () => ({
	noteDateLabel: service.noteDateLabel
}));
vi.mock('$lib/paraglide/runtime', () => ({
	getLocale: () => 'en',
	localizeHref: (href: string) => href,
	locales: ['en', 'zh-cn', 'ja']
}));
vi.mock('$lib/paraglide/messages', () => ({
	m: new Proxy({}, { get: (_t, key) => () => String(key) })
}));

import { actions, load } from './+page.server';

const NOTE_ID = '11111111-1111-1111-1111-111111111111';
const PUBLISHED = new Date('2026-10-01T10:00:00Z');

const openNote = {
	id: NOTE_ID,
	nid: 1,
	slug: 'hello',
	title: 'Hello',
	content: 'Diary **body**',
	lang: 'en',
	tz: null,
	mood: 'good',
	emotions: ['happy', 'calm'],
	weatherCode: 61,
	temperatureC: '21.5',
	coordinates: { latitude: 25.03, longitude: 121.56 },
	location: 'Taipei',
	coverImage: '/i/cover.png' as string | null,
	coverAlt: 'Cover' as string | null,
	publishedAt: PUBLISHED,
	pinAt: null,
	allowComment: true,
	locked: false,
	translationGroup: 'group-1',
	topic: { name: 'Travel', slug: 'travel', icon: 'plane' }
};

const lockedNote = {
	...openNote,
	content: null,
	tz: null,
	mood: null,
	emotions: null,
	weatherCode: null,
	temperatureC: null,
	coordinates: null,
	location: null,
	coverImage: null,
	coverAlt: null,
	locked: true
};

const threads = { roots: [], visibleCount: 0, truncated: false };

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

function makeEvent(overrides: Record<string, unknown> = {}) {
	return {
		params: { slug: 'hello' },
		url: new URL('http://localhost/en/notes/hello'),
		cookies: { get: vi.fn(() => null), set: vi.fn() },
		locals: { user: null, profile: null },
		request: { formData: vi.fn(async () => new FormData()) },
		getClientAddress: vi.fn(() => '1.2.3.4'),
		...overrides
	} as never;
}

beforeEach(() => {
	state.selectQueue = [];
	Object.assign(dbMock, { select: vi.fn(() => makeChain(state.selectQueue.shift() ?? [])) });
	for (const fn of Object.values(service)) fn.mockReset?.();
	service.findVisibleNote.mockResolvedValue(openNote);
	service.getOption.mockImplementation(async (key: string) =>
		key === 'site.timezone' ? 'UTC' : { ttlDays: 30 }
	);
	service.getNoteBody.mockResolvedValue('Diary **body**');
	service.getNoteMeta.mockResolvedValue({
		tz: 'Asia/Taipei',
		mood: 'calm',
		emotions: ['happy'],
		weatherCode: 61,
		temperatureC: '21.5',
		coordinates: { latitude: 25.03, longitude: 121.56 },
		location: 'Taipei',
		coverImage: '/i/cover.png',
		coverAlt: 'Cover'
	});
	service.getNoteGateRecord.mockResolvedValue({ id: NOTE_ID, passwordHash: 'phc' });
	service.listVisibleGroupVersions.mockResolvedValue([
		{ id: NOTE_ID, lang: 'en', slug: 'hello', isSource: true },
		{ id: 'note-zh', lang: 'zh-cn', slug: 'hello-zh', isSource: false }
	]);
	service.listVisibleNoteLanguages.mockResolvedValue([]);
	service.findSlugTargetId.mockResolvedValue(null);
	service.loadThreads.mockResolvedValue(threads);
	service.renderMarkdownToHtml.mockImplementation(async (md: string) => `rendered:${md}`);
	service.noteDateLabel.mockReturnValue('October 1, 2026');
	service.verifyNoteUnlockToken.mockReturnValue(false);
	service.verifyNotePassword.mockResolvedValue(false);
	service.signNoteUnlockToken.mockReturnValue('123.sig');
	service.noteGateTtlSeconds.mockResolvedValue(30 * 86400);
	service.rateLimit.mockResolvedValue({ allowed: true, count: 1 });
	service.requireUser.mockReturnValue({ id: 'u-1', name: 'Reader', emailVerified: true });
	service.submitComment.mockResolvedValue({ kind: 'created', id: 'c-1', state: 'pending' });
	service.editComment.mockResolvedValue({ kind: 'updated', state: 'pending' });
	service.deleteComment.mockResolvedValue({ kind: 'deleted' });
});

describe('note detail load', () => {
	it('renders an open note with threads and hreflang alternates', async () => {
		const data = (await load(makeEvent())) as {
			html: string;
			gate: { locked: boolean; unlocked: boolean };
			discussion: unknown;
			seo: { path: string; alternates: unknown[] };
			translations: { lang: string; path: string; isSource: boolean }[];
			note: { title: string; mood: string };
		};
		expect(data.html).toBe('rendered:Diary **body**');
		expect(data.gate).toEqual({ locked: false, unlocked: false });
		expect(data.discussion).toEqual(threads);
		expect(data.seo.path).toBe('/notes/hello');
		expect(data.seo.alternates).toEqual([
			{ lang: 'en', path: '/notes/hello' },
			{ lang: 'zh-cn', path: '/notes/hello-zh' }
		]);
		// The switcher reads the same family and marks only the group source.
		expect(data.translations).toEqual([
			{ lang: 'en', path: '/notes/hello', isSource: true },
			{ lang: 'zh-cn', path: '/notes/hello-zh', isSource: false }
		]);
		expect(data.note.mood).toBe('good');
		expect(service.loadThreads).toHaveBeenCalledWith({
			targetType: 'note',
			targetId: NOTE_ID,
			viewerId: null
		});
	});

	it('inherits the group source license only when the note has no override', async () => {
		service.findVisibleNote.mockResolvedValue({
			...openNote,
			license: null,
			sourceLicense: { kind: 'spdx', id: 'MIT' }
		});
		const inherited = (await load(makeEvent())) as { license: unknown };
		expect(inherited.license).toEqual({ kind: 'spdx', id: 'MIT' });

		service.findVisibleNote.mockResolvedValue({
			...openNote,
			license: { kind: 'none' },
			sourceLicense: { kind: 'spdx', id: 'MIT' }
		});
		const suppressed = (await load(makeEvent())) as { license: unknown };
		expect(suppressed.license).toBeNull();
	});

	it('ships the explicit cover and its og:image for open notes', async () => {
		const data = (await load(makeEvent())) as {
			seo: { image: string | null; imageAlt: string | null };
			note: { coverImage: string | null; coverAlt: string | null };
		};
		expect(data.note).toMatchObject({ coverImage: '/i/cover.png', coverAlt: 'Cover' });
		expect(data.seo).toMatchObject({ image: '/i/cover.png', imageAlt: 'Cover' });
	});

	it('does not duplicate a cover that already leads the body', async () => {
		service.findVisibleNote.mockResolvedValue({
			...openNote,
			content: '![cat](/i/cover.png)\n\nDiary',
			coverImage: '/i/cover.png'
		});
		const data = (await load(makeEvent())) as {
			seo: { image: string | null };
			note: { coverImage: string | null };
		};
		expect(data.note.coverImage).toBeNull();
		expect(data.seo.image).toBeNull();
	});

	it('keeps the cover out of the gated shell and re-reads it on unlock', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		const closed = (await load(makeEvent())) as { note: { coverImage: string | null } };
		expect(closed.note.coverImage).toBeNull();

		service.verifyNoteUnlockToken.mockReturnValue(true);
		const open = (await load(
			makeEvent({ cookies: { get: vi.fn(() => '123.sig'), set: vi.fn() } })
		)) as { note: { coverImage: string | null } };
		expect(open.note.coverImage).toBe('/i/cover.png');
	});

	it('keeps a gated note closed without a valid cookie: no body, no metadata, no discussion', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		const data = (await load(makeEvent())) as {
			html: string;
			gate: { locked: boolean; unlocked: boolean };
			discussion: unknown;
			note: { mood: string | null; location: string | null };
		};
		expect(data.gate).toEqual({ locked: true, unlocked: false });
		expect(data.html).toBe('');
		expect(data.discussion).toBeNull();
		expect(data.note.mood).toBeNull();
		expect(data.note.location).toBeNull();
		expect(service.getNoteBody).not.toHaveBeenCalled();
		expect(service.getNoteMeta).not.toHaveBeenCalled();
	});

	it('unlocks a gated note when the cookie token verifies (body AND metadata)', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		service.verifyNoteUnlockToken.mockReturnValue(true);
		const data = (await load(
			makeEvent({ cookies: { get: vi.fn(() => '123.sig'), set: vi.fn() } })
		)) as {
			html: string;
			gate: { locked: boolean; unlocked: boolean };
			discussion: unknown;
			note: {
				mood: string | null;
				emotions: string[] | null;
				weatherCode: number | null;
				location: string | null;
			};
		};
		expect(data.gate).toEqual({ locked: true, unlocked: true });
		expect(service.getNoteBody).toHaveBeenCalledWith(NOTE_ID);
		expect(service.getNoteMeta).toHaveBeenCalledWith(NOTE_ID);
		expect(data.html).toBe('rendered:Diary **body**');
		expect(data.discussion).toEqual(threads);
		// The diary metadata returns with the unlock; re-reading only the body would
		// leave it null forever.
		expect(data.note).toMatchObject({
			mood: 'calm',
			emotions: ['happy'],
			weatherCode: 61,
			location: 'Taipei'
		});
		expect(service.noteDateLabel).toHaveBeenCalledWith(
			lockedNote.publishedAt,
			'Asia/Taipei',
			'UTC'
		);
	});

	it('404s with no hint when the note does not exist anywhere', async () => {
		service.findVisibleNote.mockResolvedValue(null);
		await expect(load(makeEvent())).rejects.toMatchObject({ status: 404 });
	});

	it('404s with an ordered language hint when other locales have the slug', async () => {
		service.findVisibleNote.mockResolvedValue(null);
		service.listVisibleNoteLanguages.mockResolvedValue(['ja', 'zh-cn']);
		await expect(load(makeEvent())).rejects.toMatchObject({
			status: 404,
			body: {
				message: 'error_note_language_hint',
				available: [
					{ lang: 'zh-cn', href: '/notes/hello' },
					{ lang: 'ja', href: '/notes/hello' }
				]
			}
		});
	});

	it('301s a retired slug to its visible target, preserving the query string', async () => {
		service.findVisibleNote.mockResolvedValue(null);
		service.findSlugTargetId.mockResolvedValue(NOTE_ID);
		state.selectQueue = [[{ slug: 'hello-new' }]];
		await expect(
			load(makeEvent({ url: new URL('http://localhost/en/notes/hello?ref=x') }))
		).rejects.toMatchObject({ status: 301, location: '/notes/hello-new?ref=x' });
	});

	it('does not redirect a retired slug whose target row is gone', async () => {
		service.findVisibleNote.mockResolvedValue(null);
		service.findSlugTargetId.mockResolvedValue(NOTE_ID);
		state.selectQueue = [[]];
		await expect(load(makeEvent())).rejects.toMatchObject({ status: 404 });
	});
});

describe('note unlock action', () => {
	it('sets the row cookie and redirects on a correct password (clean URL)', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		service.verifyNotePassword.mockResolvedValue(true);
		const set = vi.fn();
		await expect(
			actions.unlock(
				makeEvent({
					// The browser replaces the document query with the action
					// suffix; the redirect must NOT carry `?/unlock` forward.
					url: new URL('http://localhost/en/notes/hello?/unlock'),
					cookies: { get: vi.fn(), set }
				}) as never
			)
		).rejects.toMatchObject({ status: 303, location: '/notes/hello' });
		expect(set).toHaveBeenCalledWith(
			'wl_note_11111111-1111-1111-1111-111111111111',
			'123.sig',
			expect.objectContaining({
				httpOnly: true,
				sameSite: 'lax',
				maxAge: 30 * 86400,
				secure: false
			})
		);
		// A correct password never charges the limiter.
		expect(service.rateLimit).not.toHaveBeenCalled();
	});

	it('fails 403 on a wrong password and charges the limiter', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		const result = await actions.unlock(makeEvent() as never);
		expect(result).toMatchObject({ status: 403, data: { message: 'notes_unlock_wrong' } });
		expect(service.rateLimit).toHaveBeenCalledWith(undefined, 'limits:note-gate:1.2.3.4', 5, 60);
	});

	it('fails 429 once the failure budget is spent', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		service.rateLimit.mockResolvedValue({ allowed: false, count: 5 });
		const result = await actions.unlock(makeEvent() as never);
		expect(result).toMatchObject({ status: 429, data: { message: 'notes_unlock_limited' } });
	});

	it('fails 403 with a warning when the limiter store is unavailable (fail-open)', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		service.rateLimit.mockResolvedValue({ allowed: true, count: 0 });
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const result = await actions.unlock(makeEvent() as never);
		expect(result).toMatchObject({ status: 403, data: { message: 'notes_unlock_wrong' } });
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('failing open'));
		warn.mockRestore();
	});

	it('fails 404 for a note that is not gated', async () => {
		service.findVisibleNote.mockResolvedValue(openNote);
		const result = await actions.unlock(makeEvent() as never);
		expect(result).toMatchObject({ status: 404, data: { message: 'notes_unlock_unavailable' } });
		expect(service.verifyNotePassword).not.toHaveBeenCalled();
	});

	it('fails 403 when the stored gate record is missing', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		service.getNoteGateRecord.mockResolvedValue(null);
		const result = await actions.unlock(makeEvent() as never);
		expect(result).toMatchObject({ status: 403 });
	});
});

describe('note comment actions', () => {
	it('submits an open note comment through the shared service', async () => {
		const result = await actions.comment(makeEvent() as never);
		expect(result).toEqual({ submitted: 'pending' });
		expect(service.submitComment).toHaveBeenCalledWith(
			expect.objectContaining({
				targetType: 'note',
				targetId: NOTE_ID,
				parentId: null,
				unlockVerified: true
			})
		);
	});

	it('fails 404 when no visible note matches the slug', async () => {
		service.findVisibleNote.mockResolvedValue(null);
		const result = await actions.comment(makeEvent() as never);
		expect(result).toMatchObject({ status: 404, data: { message: 'comment_error_unavailable' } });
		expect(service.submitComment).not.toHaveBeenCalled();
	});

	it('keeps a gated note fail-closed without the unlock cookie', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		const result = await actions.comment(makeEvent() as never);
		expect(result).toMatchObject({ status: 404, data: { message: 'comment_error_unavailable' } });
		expect(service.submitComment).not.toHaveBeenCalled();
	});

	it('lets a verified unlock session comment on the gated note', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		service.verifyNoteUnlockToken.mockReturnValue(true);
		const result = await actions.comment(
			makeEvent({ cookies: { get: vi.fn(() => '123.sig'), set: vi.fn() } }) as never
		);
		expect(result).toEqual({ submitted: 'pending' });
		expect(service.submitComment).toHaveBeenCalledWith(
			expect.objectContaining({ targetType: 'note', targetId: NOTE_ID, unlockVerified: true })
		);
	});

	it('rejects a gated note whose unlock cookie fails verification', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		service.verifyNoteUnlockToken.mockReturnValue(false);
		const result = await actions.comment(
			makeEvent({ cookies: { get: vi.fn(() => 'stale.sig'), set: vi.fn() } }) as never
		);
		expect(result).toMatchObject({ status: 404 });
		expect(service.submitComment).not.toHaveBeenCalled();
	});

	it('passes the reply parentId through to the service and rejects a cross-note parent', async () => {
		const fd = new FormData();
		fd.set('text', 'a reply');
		fd.set('parentId', 'aaaa1111-1111-1111-1111-111111111111');
		const result = await actions.reply(
			makeEvent({ request: { formData: vi.fn(async () => fd) } }) as never
		);
		expect(result).toEqual({ submitted: 'pending' });
		expect(service.submitComment).toHaveBeenCalledWith(
			expect.objectContaining({
				targetType: 'note',
				targetId: NOTE_ID,
				parentId: 'aaaa1111-1111-1111-1111-111111111111'
			})
		);

		// The service owns the authoritative parent check (parent-unavailable
		// also covers a parent on another note - pinned server-side).
		service.submitComment.mockResolvedValue({ kind: 'parent-unavailable' });
		const rejected = await actions.reply(
			makeEvent({ request: { formData: vi.fn(async () => fd) } }) as never
		);
		expect(rejected).toMatchObject({ status: 400, data: { message: 'comment_error_parent' } });
	});

	it('fails 403 for a signed-in reader without a verified email', async () => {
		service.requireUser.mockReturnValue({ id: 'u-1', name: 'Reader', emailVerified: false });
		const result = await actions.comment(makeEvent() as never);
		expect(result).toMatchObject({ status: 403, data: { message: 'comment_verify_hint' } });
	});

	it('edits and deletes own comments through the shared handlers on an open note', async () => {
		const fd = new FormData();
		fd.set('id', 'cccc1111-1111-1111-1111-111111111111');
		fd.set('text', 'edited text');
		const request = { request: { formData: vi.fn(async () => fd) } };

		const edited = await actions.edit(makeEvent(request) as never);
		expect(edited).toEqual({ submitted: 'pending' });
		expect(service.editComment).toHaveBeenCalledWith({
			commentId: 'cccc1111-1111-1111-1111-111111111111',
			text: 'edited text',
			user: expect.objectContaining({ id: 'u-1' })
		});

		const deleted = await actions.delete(makeEvent(request) as never);
		expect(deleted).toEqual({ deleted: true });
		expect(service.deleteComment).toHaveBeenCalledWith({
			commentId: 'cccc1111-1111-1111-1111-111111111111',
			user: expect.objectContaining({ id: 'u-1' })
		});
	});

	it('keeps edit and delete fail-closed on a gated note without the unlock session', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		const fd = new FormData();
		fd.set('id', 'cccc1111-1111-1111-1111-111111111111');
		fd.set('text', 'edited text');
		const request = { request: { formData: vi.fn(async () => fd) } };

		expect(await actions.edit(makeEvent(request) as never)).toMatchObject({
			status: 404,
			data: { message: 'comment_error_unavailable' }
		});
		expect(await actions.delete(makeEvent(request) as never)).toMatchObject({
			status: 404,
			data: { message: 'comment_error_unavailable' }
		});
		expect(service.editComment).not.toHaveBeenCalled();
		expect(service.deleteComment).not.toHaveBeenCalled();
	});

	it('lets a verified unlock session edit on the gated note', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		service.verifyNoteUnlockToken.mockReturnValue(true);
		const fd = new FormData();
		fd.set('id', 'cccc1111-1111-1111-1111-111111111111');
		fd.set('text', 'edited text');

		const result = await actions.edit(
			makeEvent({
				cookies: { get: vi.fn(() => '123.sig'), set: vi.fn() },
				request: { formData: vi.fn(async () => fd) }
			}) as never
		);

		expect(result).toEqual({ submitted: 'pending' });
		expect(service.editComment).toHaveBeenCalled();
	});

	it('rejects malformed ids before the service (shared guard)', async () => {
		const fd = new FormData();
		fd.set('id', 'not-a-uuid');
		fd.set('text', 'x');

		const result = await actions.edit(
			makeEvent({ request: { formData: vi.fn(async () => fd) } }) as never
		);

		expect(result).toMatchObject({ status: 400, data: { message: 'comment_error_generic' } });
		expect(service.editComment).not.toHaveBeenCalled();
	});

	it('lets a verified unlock session delete on the gated note', async () => {
		service.findVisibleNote.mockResolvedValue(lockedNote);
		service.verifyNoteUnlockToken.mockReturnValue(true);
		const fd = new FormData();
		fd.set('id', 'cccc1111-1111-1111-1111-111111111111');

		const result = await actions.delete(
			makeEvent({
				cookies: { get: vi.fn(() => '123.sig'), set: vi.fn() },
				request: { formData: vi.fn(async () => fd) }
			}) as never
		);

		expect(result).toEqual({ deleted: true });
		expect(service.deleteComment).toHaveBeenCalled();
	});

	it('asks anonymous writers to sign in before the gate (order mirrors submit)', async () => {
		service.requireUser.mockImplementation(() => {
			throw Object.assign(new Error('redirect'), {
				status: 303,
				location: '/login?redirectTo=%2Fen%2Fnotes%2Fhello'
			});
		});
		const fd = new FormData();
		fd.set('id', 'cccc1111-1111-1111-1111-111111111111');
		fd.set('text', 'x');

		await expect(
			actions.edit(makeEvent({ request: { formData: vi.fn(async () => fd) } }) as never)
		).rejects.toMatchObject({ status: 303 });
		// The note was never even resolved: auth precedes the page gate.
		expect(service.findVisibleNote).not.toHaveBeenCalled();
	});
});

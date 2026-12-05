import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Route-level tests for the notes editor: form-value guards
 * (uuid / mood vocabulary / version parsing) run BEFORE any service call,
 * publish/discard/status answer redirects exactly as the plan specifies,
 * and row-level actions (pin / comments / emotions / password) pass
 * normalized parameters through the action-parameter contract.
 */
const { dbMock, state, service } = vi.hoisted(() => {
	const dbMock: Record<string, unknown> = {};
	const state = { selectQueue: [] as unknown[][], saveCalls: [] as unknown[] };
	const service = {
		saveNoteDraftWork: vi.fn(),
		publishNoteDraft: vi.fn(),
		discardNoteDraft: vi.fn(),
		loadNoteDraftByNoteId: vi.fn(),
		setNoteStatus: vi.fn(),
		setNotePin: vi.fn(),
		setNoteAllowComment: vi.fn(),
		setNoteEmotions: vi.fn(),
		setNotePassword: vi.fn(),
		setNoteLicense: vi.fn(async () => true),
		recordActivity: vi.fn(),
		isNotePlaceholderSlug: vi.fn((slug: string) => slug.startsWith('draft-')),
		createNoteTranslationDraft: vi.fn(),
		requireAdminRole: vi.fn(),
		listCandidatesForGroup: vi.fn(async () => []),
		translationPresenceForGroup: vi.fn(
			async (): Promise<
				Record<string, { targetId: string; status: string; hasContent: boolean }>
			> => ({})
		),
		translationJobState: vi.fn(async () => ({
			queuedAgeSec: null,
			runningSinceSec: null,
			lastStatus: null
		})),
		requestTranslation: vi.fn(),
		requestRetranslation: vi.fn(),
		acceptTranslation: vi.fn(),
		retryTranslation: vi.fn(),
		discardTranslation: vi.fn(),
		resyncTranslation: vi.fn(),
		enqueueTranslationsAfterPublish: vi.fn(),
		readBudgetState: vi.fn(async () => null),
		computeReadiness: vi.fn(() => ({ translation: { status: 'ready' } }))
	};
	return { dbMock, state, service };
});

vi.mock('$lib/server/db', () => ({ db: dbMock }));
vi.mock('$lib/server/audit', () => ({ recordActivity: service.recordActivity }));
vi.mock('$lib/server/authz', () => ({ requireAdminRole: service.requireAdminRole }));
vi.mock('$lib/server/services/note-drafts', () => ({
	saveNoteDraftWork: service.saveNoteDraftWork,
	publishNoteDraft: service.publishNoteDraft,
	discardNoteDraft: service.discardNoteDraft,
	loadNoteDraftByNoteId: service.loadNoteDraftByNoteId,
	setNoteStatus: service.setNoteStatus,
	setNotePin: service.setNotePin,
	setNoteAllowComment: service.setNoteAllowComment,
	setNoteEmotions: service.setNoteEmotions,
	setNotePassword: service.setNotePassword,
	isNotePlaceholderSlug: service.isNotePlaceholderSlug,
	createNoteTranslationDraft: service.createNoteTranslationDraft
}));
vi.mock('$lib/server/services/translations', () => ({
	listCandidatesForGroup: service.listCandidatesForGroup,
	requestTranslation: service.requestTranslation,
	requestRetranslation: service.requestRetranslation,
	acceptTranslation: service.acceptTranslation,
	retryTranslation: service.retryTranslation,
	discardTranslation: service.discardTranslation,
	resyncTranslation: service.resyncTranslation,
	enqueueTranslationsAfterPublish: service.enqueueTranslationsAfterPublish
}));
vi.mock('$lib/server/services/translation-presence', () => ({
	translationPresenceForGroup: service.translationPresenceForGroup
}));
vi.mock('$lib/server/services/translation-job-state', () => ({
	translationJobState: service.translationJobState
}));
vi.mock('$lib/server/services/translation-error-messages', () => ({
	acceptMessage: () => 'accept-error',
	requestMessage: () => 'request-error'
}));
vi.mock('$lib/server/services/ai-readiness', () => ({
	aiReadiness: service.computeReadiness
}));
vi.mock('$lib/server/services/content-license', () => ({
	setNoteLicense: service.setNoteLicense
}));
vi.mock('$lib/server/ai/budget', () => ({ readBudgetState: service.readBudgetState }));
vi.mock('$lib/server/db/ai', () => ({ aiProviders: {} }));
vi.mock('$lib/server/config/options-registry', () => ({
	getOption: vi.fn(async () => 'en'),
	OPTION_LANGS: ['en', 'zh-cn', 'ja']
}));

import { actions, load } from './+page.server';

const NOTE_ID = '11111111-1111-1111-1111-111111111111';
const DRAFT_ID = '22222222-2222-2222-2222-222222222222';
const TOPIC_ID = '33333333-3333-3333-3333-333333333333';

function chain(): Record<string, unknown> {
	const c: Record<string, unknown> = {};
	const ret = () => c;
	Object.assign(c, {
		from: ret,
		where: ret,
		orderBy: ret,
		limit: ret,
		leftJoin: ret,
		groupBy: ret,
		offset: ret,
		then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
			Promise.resolve(state.selectQueue.shift() ?? []).then(res, rej)
	});
	return c;
}

beforeEach(() => {
	vi.clearAllMocks();
	state.selectQueue = [];
	dbMock.select = () => chain();
});

type ActionEvent = Parameters<typeof actions.save>[0];

function event(fields: Record<string, string | string[]>): ActionEvent {
	const fd = new FormData();
	for (const [key, value] of Object.entries(fields)) {
		if (Array.isArray(value)) for (const v of value) fd.append(key, v);
		else fd.set(key, value);
	}
	return {
		request: new Request('http://localhost/admin/notes/edit', { method: 'POST', body: fd }),
		locals: { admin: { userId: 'user-1' }, user: { id: 'user-1' } }
	} as unknown as ActionEvent;
}

async function run(
	name: keyof typeof actions,
	fields: Record<string, string | string[]>
): Promise<{ status: number; data?: Record<string, unknown>; location?: string }> {
	try {
		const result = (await actions[name]!(event(fields))) as {
			status?: number;
			data?: Record<string, unknown>;
		};
		if (result && typeof result === 'object' && 'status' in result) {
			return { status: result.status ?? 200, data: result.data };
		}
		return { status: 200, data: result as Record<string, unknown> };
	} catch (thrown) {
		const response = thrown as { status?: number; location?: string };
		return { status: response.status ?? 500, location: response.location };
	}
}

const BASE_SAVE = {
	id: NOTE_ID,
	draftId: DRAFT_ID,
	draftVersion: '4',
	title: 'Title',
	slug: 'title',
	topicId: TOPIC_ID,
	mood: 'good',
	weatherCode: '61',
	temperatureC: '21.5',
	latitude: '25.03',
	longitude: '121.56',
	location: 'Taipei',
	coverImage: `/i/${'ab/' + 'a'.repeat(64)}.png@preview`,
	coverAlt: 'Cover',
	content: 'Body'
};

describe('notes editor · save', () => {
	it('rejects malformed identifiers before any service call', async () => {
		expect((await run('save', { id: 'not-a-uuid' })).status).toBe(400);
		expect((await run('save', { draftId: 'nope' })).status).toBe(400);
		expect((await run('save', { topicId: 'nope' })).status).toBe(400);
		expect(service.saveNoteDraftWork).not.toHaveBeenCalled();
	});

	it('rejects mood tokens outside the closed vocabulary', async () => {
		const result = await run('save', { ...BASE_SAVE, mood: 'ecstatic' });
		expect(result.status).toBe(400);
		expect(service.saveNoteDraftWork).not.toHaveBeenCalled();
	});

	it('rejects an unsafe cover URL before any service call', async () => {
		const result = await run('save', { ...BASE_SAVE, coverImage: '//evil.example/x.png' });
		expect(result.status).toBe(400);
		expect(service.saveNoteDraftWork).not.toHaveBeenCalled();
	});

	it('passes parsed version / language / payload through to the service', async () => {
		service.saveNoteDraftWork.mockResolvedValue({
			kind: 'saved',
			draftId: DRAFT_ID,
			version: 5,
			noteId: NOTE_ID,
			updatedAt: new Date()
		});
		const result = await run('save', { ...BASE_SAVE, autosave: '1', lang: 'zh-cn' });
		expect(result.status).toBe(200);
		expect(result.data).toMatchObject({ saved: true, draftId: DRAFT_ID, draftVersion: 5 });
		expect(service.saveNoteDraftWork).toHaveBeenCalledTimes(1);
		const call = service.saveNoteDraftWork.mock.calls[0][0] as {
			noteId: string;
			draftId: string;
			expectedVersion: number;
			lang: string | null;
			autosave: boolean;
			author: string | null;
			payload: Record<string, string>;
		};
		expect(call.noteId).toBe(NOTE_ID);
		expect(call.draftId).toBe(DRAFT_ID);
		expect(call.expectedVersion).toBe(4);
		expect(call.lang).toBe('zh-cn');
		expect(call.autosave).toBe(true);
		expect(call.author).toBe('user-1');
		expect(call.payload).toMatchObject({
			title: 'Title',
			slug: 'title',
			topicId: TOPIC_ID,
			mood: 'good',
			weatherCode: '61',
			latitude: '25.03',
			coverImage: BASE_SAVE.coverImage,
			coverAlt: 'Cover'
		});
	});

	it('treats a non-numeric version as absent and unknown languages as null', async () => {
		service.saveNoteDraftWork.mockResolvedValue({
			kind: 'unchanged',
			draftId: DRAFT_ID,
			version: 3,
			noteId: NOTE_ID
		});
		await run('save', { ...BASE_SAVE, draftVersion: 'abc', lang: 'xx-xx' });
		const call = service.saveNoteDraftWork.mock.calls[0][0] as {
			expectedVersion: number | null;
			lang: string | null;
		};
		// 'abc' → null, and a language outside OPTION_LANGS must not reach the row.
		expect(call.expectedVersion).toBeNull();
		expect(call.lang).toBeNull();
	});

	it('answers a 409 conflict with the server snapshot flag', async () => {
		service.saveNoteDraftWork.mockResolvedValue({
			kind: 'conflict',
			server: { version: 7, updatedAt: new Date(), author: null }
		});
		const result = await run('save', BASE_SAVE);
		expect(result.status).toBe(409);
		expect(result.data).toMatchObject({ conflict: true });
	});
});

describe('notes editor · publish / discard / status', () => {
	it('translates publish outcomes', async () => {
		expect((await run('publish', { draftId: 'nope' })).status).toBe(400);

		// publish is save→publish in one request: the working copy
		// is persisted first, so a first-time publish can no longer ship a
		// placeholder-slug draft.
		service.saveNoteDraftWork.mockResolvedValue({
			kind: 'saved',
			draftId: DRAFT_ID,
			version: 1,
			noteId: NOTE_ID,
			updatedAt: null
		});

		service.publishNoteDraft.mockResolvedValueOnce({
			kind: 'invalid',
			errors: { title: '标题不能为空' }
		});
		const invalid = await run('publish', { draftId: DRAFT_ID });
		expect(invalid.status).toBe(400);
		expect(invalid.data).toMatchObject({ errors: { title: '标题不能为空' } });

		service.publishNoteDraft.mockResolvedValueOnce({ kind: 'slug-taken' });
		expect((await run('publish', { draftId: DRAFT_ID })).status).toBe(400);

		service.publishNoteDraft.mockResolvedValueOnce({ kind: 'published', noteId: NOTE_ID });
		const ok = await run('publish', { draftId: DRAFT_ID });
		expect(ok.status).toBe(303);
		expect(ok.location).toBe(`/admin/notes/edit?id=${NOTE_ID}&published=1`);
	});

	it('never publishes when the one-request save fails first', async () => {
		service.saveNoteDraftWork.mockResolvedValueOnce({
			kind: 'invalid',
			errors: { title: '标题不能为空' }
		});
		const gate = await run('publish', { draftId: DRAFT_ID });
		expect(gate.status).toBe(400);
		expect(gate.data).toMatchObject({ errors: { title: '标题不能为空' } });
		expect(service.publishNoteDraft).not.toHaveBeenCalled();

		service.saveNoteDraftWork.mockResolvedValueOnce({
			kind: 'conflict',
			server: { draftId: null, version: 2, updatedAt: null }
		});
		const conflict = await run('publish', { draftId: DRAFT_ID });
		expect(conflict.status).toBe(409);
		expect(service.publishNoteDraft).not.toHaveBeenCalled();
	});

	it('routes discard redirects by placeholder state', async () => {
		service.discardNoteDraft.mockResolvedValueOnce({ kind: 'discarded', removedPlaceholder: true });
		const removed = await run('discard', { draftId: DRAFT_ID });
		expect(removed.location).toBe('/admin/notes?discarded=1');

		service.discardNoteDraft.mockResolvedValueOnce({
			kind: 'discarded',
			removedPlaceholder: false,
			noteId: NOTE_ID
		});
		const kept = await run('discard', { draftId: DRAFT_ID });
		expect(kept.location).toBe(`/admin/notes/edit?id=${NOTE_ID}&discarded=1`);
	});

	it('only accepts the three status verbs and maps redirects', async () => {
		expect((await run('status', { id: NOTE_ID, action: 'delete' })).status).toBe(400);

		service.setNoteStatus.mockResolvedValueOnce({ kind: 'ok', status: 'trash' });
		const trashed = await run('status', { id: NOTE_ID, action: 'trash' });
		expect(trashed.location).toBe('/admin/notes?trashed=1');

		service.setNoteStatus.mockResolvedValueOnce({ kind: 'ok', status: 'private' });
		expect((await run('status', { id: NOTE_ID, action: 'private' })).location).toBe(
			`/admin/notes/edit?id=${NOTE_ID}&private=1`
		);

		service.setNoteStatus.mockResolvedValueOnce({ kind: 'ok', status: 'published' });
		expect((await run('status', { id: NOTE_ID, action: 'restore' })).location).toBe(
			`/admin/notes/edit?id=${NOTE_ID}&restored=1`
		);

		service.setNoteStatus.mockResolvedValueOnce({ kind: 'not-found' });
		expect((await run('status', { id: NOTE_ID, action: 'trash' })).status).toBe(404);
	});
});

describe('notes editor · row-level settings', () => {
	it('pin/comments parse the toggle value as strict "1"', async () => {
		service.setNotePin.mockResolvedValue({ kind: 'ok' });
		service.setNoteAllowComment.mockResolvedValue({ kind: 'ok' });
		await run('pin', { id: NOTE_ID, value: '1' });
		await run('comments', { id: NOTE_ID, value: '0' });
		expect(service.setNotePin).toHaveBeenCalledWith(NOTE_ID, true);
		expect(service.setNoteAllowComment).toHaveBeenCalledWith(NOTE_ID, false);
	});

	it('emotions collect every repeated form field', async () => {
		service.setNoteEmotions.mockResolvedValue({ kind: 'ok' });
		const result = await run('emotions', { id: NOTE_ID, emotions: ['happy', 'calm'] });
		expect(result.status).toBe(200);
		expect(service.setNoteEmotions).toHaveBeenCalledWith(NOTE_ID, ['happy', 'calm']);

		service.setNoteEmotions.mockResolvedValueOnce({
			kind: 'invalid',
			message: '情绪取值无效'
		});
		expect((await run('emotions', { id: NOTE_ID })).status).toBe(400);
	});

	it('password clear=1 wins over any typed value; empty clears', async () => {
		service.setNotePassword.mockResolvedValue({ kind: 'ok' });
		await run('password', { id: NOTE_ID, password: 'typed', clear: '1' });
		expect(service.setNotePassword).toHaveBeenCalledWith(NOTE_ID, '');
		await run('password', { id: NOTE_ID, password: 'hunter2' });
		expect(service.setNotePassword).toHaveBeenCalledWith(NOTE_ID, 'hunter2');

		service.setNotePassword.mockResolvedValueOnce({
			kind: 'invalid',
			message: '密码过长'
		});
		expect((await run('password', { id: NOTE_ID, password: 'x'.repeat(201) })).status).toBe(400);
	});

	it('license maps inherit / off / concrete values through the meta action', async () => {
		expect((await run('license', { id: NOTE_ID, licenseMode: 'inherit' })).status).toBe(200);
		expect(service.setNoteLicense).toHaveBeenLastCalledWith(NOTE_ID, null);

		expect((await run('license', { id: NOTE_ID, licenseMode: 'off' })).status).toBe(200);
		expect(service.setNoteLicense).toHaveBeenLastCalledWith(NOTE_ID, { kind: 'none' });

		const concrete = await run('license', { id: NOTE_ID, licenseMode: 'spdx:MIT' });
		expect(concrete.data).toMatchObject({ licenseSaved: true });
		expect(service.setNoteLicense).toHaveBeenLastCalledWith(NOTE_ID, { kind: 'spdx', id: 'MIT' });
		expect(service.recordActivity).toHaveBeenCalledWith(
			dbMock,
			expect.objectContaining({
				event: 'note.license_update',
				refType: 'note',
				refId: NOTE_ID,
				payload: { override: { kind: 'spdx', id: 'MIT' } },
				deliver: false
			})
		);

		expect((await run('license', { id: NOTE_ID, licenseMode: 'cc:not-a-license' })).status).toBe(
			400
		);
	});

	it('maps a graded write-side constraint failure (invalid) to 400 with errors', async () => {
		service.saveNoteDraftWork.mockResolvedValueOnce({
			kind: 'invalid',
			errors: { topicId: '专栏不存在，请重新选择' }
		});
		const result = await run('save', BASE_SAVE);
		expect(result.status).toBe(400);
		expect(result.data).toMatchObject({
			errors: { topicId: '专栏不存在，请重新选择' }
		});
	});
});

describe('notes editor · load', () => {
	function loadEvent(id?: string) {
		return {
			url: new URL(`http://localhost/admin/notes/edit${id ? `?id=${id}` : ''}`),
			locals: { admin: { userId: 'user-1' }, user: { id: 'user-1' } }
		} as never;
	}

	const NOTE_ROW = {
		id: NOTE_ID,
		nid: 7,
		title: 'Existing note',
		slug: 'existing-note',
		lang: 'en',
		status: 'published',
		tz: null,
		publishedAt: new Date('2026-09-01T00:00:00Z'),
		pinAt: null,
		topicId: TOPIC_ID,
		mood: 'good',
		weatherCode: 2,
		temperatureC: '21.5',
		coordinates: { latitude: 25.03, longitude: 121.56 },
		location: 'Taipei',
		content: 'Published body',
		passwordHash: null,
		allowComment: true,
		meta: { emotions: ['calm'] },
		createdAt: new Date('2026-09-01T00:00:00Z'),
		updatedAt: new Date('2026-09-02T00:00:00Z'),
		translationGroup: '00000000-0000-7000-8000-0000000000aa'
	};

	const DRAFT_ROW = {
		id: DRAFT_ID,
		version: 2,
		title: 'Edited title',
		slug: 'edited-slug',
		topicId: null,
		mood: null,
		weatherCode: null,
		temperatureC: null,
		coordinates: null,
		location: null,
		content: 'Edited body',
		updatedAt: new Date('2026-10-03T00:00:00Z')
	};

	beforeEach(() => {
		vi.clearAllMocks();
		state.selectQueue = [];
		dbMock.select = () => chain();
	});

	it('projects the note without the password hash and keeps content for the editor', async () => {
		state.selectQueue = [
			[{ id: TOPIC_ID, name: '旅行', slug: 'travel' }], // topics
			[NOTE_ROW], // note row
			[NOTE_ROW], // group source
			[] // ai providers
		];
		service.loadNoteDraftByNoteId.mockResolvedValueOnce(DRAFT_ROW);
		service.translationPresenceForGroup.mockResolvedValueOnce({
			zh: {
				targetId: '44444444-4444-4444-4444-444444444444',
				status: 'published',
				hasContent: true
			}
		});

		const result = (await load(loadEvent(NOTE_ID))) as {
			note: Record<string, unknown>;
			draft: Record<string, unknown>;
			translationPresence: Record<string, { targetId: string; status: string }>;
		};

		// The hash never reaches the page; only the derived flag does.
		expect(result.note).not.toHaveProperty('passwordHash');
		expect(result.note).toMatchObject({
			id: NOTE_ID,
			locked: false,
			placeholder: false,
			content: 'Published body',
			emotions: ['calm']
		});
		expect(result.draft).toMatchObject({ id: DRAFT_ID, version: 2, content: 'Edited body' });
		// The language ruler reads presence directly (no derived sibling list);
		// the map carries the row behind each language.
		expect(result.translationPresence).toEqual({
			zh: {
				targetId: '44444444-4444-4444-4444-444444444444',
				status: 'published',
				hasContent: true
			}
		});
	});

	it('flags placeholder slugs and exposes note content when no draft exists', async () => {
		state.selectQueue = [
			[],
			[{ ...NOTE_ROW, slug: 'draft-abc123', status: 'draft', publishedAt: null }],
			[{ ...NOTE_ROW, slug: 'draft-abc123', status: 'draft', publishedAt: null }],
			[]
		];
		service.loadNoteDraftByNoteId.mockResolvedValueOnce(null);

		const result = (await load(loadEvent(NOTE_ID))) as {
			note: Record<string, unknown>;
			draft: unknown;
		};
		expect(result.draft).toBeNull();
		expect(result.note).toMatchObject({
			placeholder: true,
			content: 'Published body'
		});
	});

	it('404s for a malformed or missing id', async () => {
		await expect(load(loadEvent('not-a-uuid'))).rejects.toMatchObject({ status: 404 });
		state.selectQueue = [[], []];
		await expect(load(loadEvent(NOTE_ID))).rejects.toMatchObject({ status: 404 });
	});
});

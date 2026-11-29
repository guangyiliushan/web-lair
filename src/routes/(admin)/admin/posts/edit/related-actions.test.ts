import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Route-level tests for the editor's `related` action (Z-03): the guard runs
 * first, a malformed id never reaches the uuid column, a missing post answers
 * 404, and a storage fault answers a banner (500) instead of throwing - the
 * editor's unsaved working copy survives either way.
 */

const { dbMock, state, saveRelatedSelection } = vi.hoisted(() => ({
	dbMock: {} as Record<string, unknown>,
	state: { selectResults: [] as unknown[][] },
	saveRelatedSelection:
		vi.fn<(executor: unknown, postId: string, ids: string[]) => Promise<string[]>>()
}));

vi.mock('$lib/server/db', () => ({ db: dbMock }));
vi.mock('$lib/server/authz', () => ({ requireAdminRole: vi.fn(async () => {}) }));
vi.mock('$lib/server/config/options-registry', () => ({
	getOption: vi.fn(async () => 'en'),
	OPTION_LANGS: ['en', 'zh-cn', 'ja']
}));
vi.mock('$lib/server/services/writer-lang', () => ({
	resolveWriterLang: vi.fn(async () => 'en')
}));
vi.mock('$lib/server/services/post-drafts', () => ({
	saveDraftWork: vi.fn(),
	publishDraft: vi.fn(),
	discardDraft: vi.fn(),
	createTranslationDraft: vi.fn(),
	loadDraftByPostId: vi.fn(async () => null),
	isPlaceholderSlug: vi.fn(() => false)
}));
vi.mock('$lib/server/services/summaries', () => ({
	enqueueSummaryAfterPublish: vi.fn(),
	listSummaries: vi.fn(async () => []),
	generateAndStoreSummary: vi.fn(),
	adoptSummary: vi.fn(),
	discardSummary: vi.fn()
}));
vi.mock('$lib/server/services/translations', () => ({
	acceptTranslation: vi.fn(),
	discardTranslation: vi.fn(),
	enqueueTranslationsAfterPublish: vi.fn(),
	listCandidatesForGroup: vi.fn(async () => []),
	requestTranslation: vi.fn(),
	requestRetranslation: vi.fn(),
	resyncTranslation: vi.fn(),
	retryTranslation: vi.fn(),
	TRANSLATION_JOB: 'ai.translate',
	translationPresenceForGroup: vi.fn(async () => ({}))
}));
vi.mock('$lib/server/services/translation-error-messages', () => ({
	acceptMessage: vi.fn(),
	requestMessage: vi.fn()
}));
vi.mock('$lib/server/services/file-references', () => ({ syncFileReferences: vi.fn() }));
vi.mock('$lib/server/services/related-posts', () => ({
	saveRelatedSelection,
	listRelatedCandidates: vi.fn(async () => []),
	readRelatedSelection: vi.fn(async () => []),
	MAX_RELATED_POSTS: 6
}));

import { requireAdminRole } from '$lib/server/authz';
import { actions } from './+page.server';

const guardMock = vi.mocked(requireAdminRole);

const POST_ID = '33333333-3333-3333-3333-333333333333';
const ID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function chain(result: unknown[]) {
	const self: Record<string, unknown> = {};
	for (const name of ['from', 'innerJoin', 'where', 'orderBy', 'limit']) self[name] = () => self;
	self.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
		Promise.resolve(result).then(resolve, reject);
	return self;
}

function makeEvent(fields: { id?: string; relatedId?: string[] }) {
	const body = new FormData();
	if (fields.id !== undefined) body.set('id', fields.id);
	for (const id of fields.relatedId ?? []) body.append('relatedId', id);
	return { request: new Request('http://x/admin/posts/edit', { method: 'POST', body }) };
}

type ActionResult = { status?: number; data?: Record<string, unknown> } & Record<string, unknown>;

async function callRelated(fields: { id?: string; relatedId?: string[] }) {
	const fn = actions.related as unknown as (event: never) => Promise<ActionResult>;
	return fn(makeEvent(fields) as never);
}

describe('admin post edit related action', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		state.selectResults = [];
		Object.assign(dbMock, { select: vi.fn(() => chain(state.selectResults.shift() ?? [])) });
		saveRelatedSelection.mockResolvedValue([]);
	});

	it('requires the admin role before reading anything', async () => {
		guardMock.mockRejectedValueOnce(new Error('redirect: no session'));
		await expect(callRelated({ id: POST_ID })).rejects.toThrow('redirect: no session');
		expect(saveRelatedSelection).not.toHaveBeenCalled();
	});

	it('rejects a malformed post id before it reaches the uuid column', async () => {
		const result = await callRelated({ id: 'not-a-uuid', relatedId: [ID_A] });
		expect(result).toMatchObject({ status: 400 });
		expect(result.data?.relatedError).toBeTruthy();
		expect(saveRelatedSelection).not.toHaveBeenCalled();
	});

	it('answers 404 when the post no longer exists', async () => {
		state.selectResults = [[]];
		const result = await callRelated({ id: POST_ID, relatedId: [ID_A] });
		expect(result).toMatchObject({ status: 404 });
		expect(saveRelatedSelection).not.toHaveBeenCalled();
	});

	it('saves the submitted ids in order and reports the count', async () => {
		state.selectResults = [[{ id: POST_ID }]];
		saveRelatedSelection.mockResolvedValueOnce([ID_A, ID_B]);

		const result = await callRelated({ id: POST_ID, relatedId: [ID_A, ID_B] });

		expect(result).toMatchObject({ relatedSaved: true, relatedCount: 2 });
		expect(saveRelatedSelection).toHaveBeenCalledWith(expect.anything(), POST_ID, [ID_A, ID_B]);
	});

	it('a storage fault answers a banner instead of throwing', async () => {
		state.selectResults = [[{ id: POST_ID }]];
		saveRelatedSelection.mockRejectedValueOnce(
			new TypeError('Failed query: delete from post_related_posts\nparams: secret')
		);

		const result = await callRelated({ id: POST_ID, relatedId: [ID_A] });

		expect(result).toMatchObject({ status: 500 });
		const message = String(result.data?.relatedError ?? '');
		expect(message).toBeTruthy();
		expect(message).not.toMatch(/params:|delete from|secret|post_related_posts/);
	});
});

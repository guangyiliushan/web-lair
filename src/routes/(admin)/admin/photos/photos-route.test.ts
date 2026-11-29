import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Route-level tests for the admin gallery page: URL filters -> listAdminPhotos,
 * timezone-rendered takenAtLocal, the upload + gallery enrichment pipeline
 * (including per-file isolation when the gallery insert throws), the metadata
 * update answers, the batch op counters and the delete flag pass-through.
 * Services are mocked; no DB or storage is touched.
 */
const {
	state,
	uploadFilesMock,
	listPhotosMock,
	listTagsMock,
	createPhotoMock,
	updatePhotoMock,
	addTagsMock,
	removePhotoMock,
	rateLimitMock,
	optionMock,
	guardMock
} = vi.hoisted(() => {
	const state = {
		rows: [] as Array<Record<string, unknown>>,
		listCalls: [] as Array<Record<string, unknown>>,
		tagOptions: [] as Array<Record<string, unknown>>,
		uploadInputs: [] as Array<Record<string, unknown>>,
		uploadResult: [] as Array<Record<string, unknown>>,
		uploadThrows: null as Error | null,
		galleryByFile: {} as Record<string, Record<string, unknown> | Error>,
		galleryCalls: [] as string[],
		updateResults: [] as Array<Record<string, unknown>>,
		updateCalls: [] as Array<{ id: string; patch: Record<string, unknown> }>,
		tagCalls: [] as Array<{ id: string; names: string[] }>,
		tagThrows: null as Error | null,
		removeResults: [] as Array<Record<string, unknown>>,
		removeCalls: [] as Array<{ id: string; options: Record<string, unknown> }>,
		rate: { allowed: true, count: 1 } as {
			allowed: boolean;
			count: number;
			unavailable?: boolean;
		},
		rateCalls: [] as unknown[][],
		optionKeys: [] as string[],
		headers: {} as Record<string, string>,
		user: { id: 'u1' } as { id: string } | null
	};
	const uploadFilesMock = vi.fn(async (inputs: Array<Record<string, unknown>>) => {
		state.uploadInputs.push(...inputs);
		if (state.uploadThrows) throw state.uploadThrows;
		return state.uploadResult;
	});
	const listPhotosMock = vi.fn(async (filters: Record<string, unknown>) => {
		state.listCalls.push(filters);
		return state.rows;
	});
	const listTagsMock = vi.fn(async () => state.tagOptions);
	const createPhotoMock = vi.fn(async (fileId: string) => {
		state.galleryCalls.push(fileId);
		const next = state.galleryByFile[fileId];
		if (next instanceof Error) throw next;
		return next ?? { kind: 'ok', slug: `slug-${fileId}` };
	});
	const updatePhotoMock = vi.fn(async (id: string, patch: Record<string, unknown>) => {
		state.updateCalls.push({ id, patch });
		return state.updateResults.shift() ?? { kind: 'ok' };
	});
	const addTagsMock = vi.fn(async (id: string, names: string[]) => {
		state.tagCalls.push({ id, names });
		if (state.tagThrows) throw state.tagThrows;
	});
	const removePhotoMock = vi.fn(async (id: string, options: Record<string, unknown>) => {
		state.removeCalls.push({ id, options });
		return state.removeResults.shift() ?? { kind: 'ok', fileDeleted: false, fileBlocked: false };
	});
	const rateLimitMock = vi.fn(async (...args: unknown[]) => {
		state.rateCalls.push(args);
		return state.rate;
	});
	const optionMock = vi.fn(async (key: string) => {
		state.optionKeys.push(key);
		return 'Asia/Taipei';
	});
	const guardMock = vi.fn(async () => {});
	return {
		state,
		uploadFilesMock,
		listPhotosMock,
		listTagsMock,
		createPhotoMock,
		updatePhotoMock,
		addTagsMock,
		removePhotoMock,
		rateLimitMock,
		optionMock,
		guardMock
	};
});

vi.mock('$lib/server/authz', () => ({ requireAdminRole: guardMock }));
vi.mock('$lib/server/services/files', () => ({
	// Mirrors of the single-source limits / keys (same spellings as the service).
	UPLOAD_RATE_LIMIT: { limit: 60, windowSeconds: 600 },
	UPLOAD_IP_RATE_LIMIT: { limit: 30, windowSeconds: 600 },
	uploadRateLimitKey: (userId: string | null | undefined) =>
		`limits:upload:${userId ?? 'anonymous'}`,
	uploadIpRateLimitKey: (addressKey: string) => `limits:upload-ip:${addressKey}`,
	uploadFiles: uploadFilesMock,
	UploadRejected: class UploadRejected extends Error {
		constructor(
			public code: string,
			message: string
		) {
			super(message);
			this.name = 'UploadRejected';
		}
	}
}));
vi.mock('$lib/server/services/photos', () => ({
	// Small mirror of the list cap: keeps the truncation boundary reachable.
	PHOTO_LIST_LIMIT: 3,
	addPhotoTags: addTagsMock,
	createPhotoFromFile: createPhotoMock,
	listAdminPhotos: listPhotosMock,
	listTagOptions: listTagsMock,
	removePhoto: removePhotoMock,
	updatePhoto: updatePhotoMock
}));
vi.mock('$lib/server/cache', () => ({ getCache: () => ({}) }));
vi.mock('$lib/server/cache/store', () => ({ rateLimitStrict: rateLimitMock }));
vi.mock('$lib/server/config/options-registry', () => ({ getOption: optionMock }));
vi.mock('$lib/server/media/sniff', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/media/sniff')>();
	return { ...actual };
});

import { actions, load } from './+page.server';
import { PHOTO_LIST_LIMIT } from '$lib/server/services/photos';
import { MAX_BATCH_COUNT, MAX_UPLOAD_BYTES } from '$lib/server/media/sniff';
import { m } from '$lib/paraglide/messages';

const PHOTO_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ID = '44444444-4444-4444-4444-444444444444';
const TAG_ID = '55555555-5555-4555-8555-555555555555';

type ActionResult = { status: number; data: Record<string, unknown>; [key: string]: unknown };

function photoRow(overrides: Record<string, unknown> = {}) {
	return {
		id: PHOTO_ID,
		slug: 'sunset',
		title: { en: 'Sunset' },
		description: null,
		takenAt: new Date('2026-01-01T00:00:00Z'),
		isVisible: true,
		createdAt: new Date('2026-01-02T00:00:00Z'),
		fileId: 'f-1',
		objectKey: 'ab/ab' + 'a'.repeat(62) + '.png',
		fileName: 'sunset.png',
		mimeType: 'image/png',
		byteSize: 10,
		width: 1,
		height: 2,
		thumbhash: null,
		palette: null,
		refCount: 0,
		latitude: null,
		longitude: null,
		tags: [],
		...overrides
	};
}

function loadEvent(search = ''): never {
	return {
		url: new URL(`http://localhost/admin/photos${search}`),
		locals: { user: state.user, admin: state.user ? { userId: state.user.id } : null }
	} as never;
}

function actionEvent(form: FormData): never {
	state.headers = {};
	return {
		// The actions only consume request.formData(); a stub request keeps the
		// File fixtures intact (a real Request re-parses the multipart body).
		request: { formData: async () => form } as unknown as Request,
		locals: { user: state.user, admin: state.user ? { userId: state.user.id } : null },
		setHeaders: (headers: Record<string, string>) => {
			Object.assign(state.headers, headers);
		}
	} as never;
}

type ActionName = 'upload' | 'update' | 'bulk' | 'delete';

function run(name: ActionName, form: FormData): Promise<ActionResult> {
	const handler = (actions as unknown as Record<ActionName, (event: never) => Promise<unknown>>)[
		name
	];
	return handler(actionEvent(form)) as Promise<ActionResult>;
}

async function runLoad(search = ''): Promise<Record<string, unknown>> {
	return (load as unknown as (event: never) => Promise<Record<string, unknown>>)(loadEvent(search));
}

function formWith(fields: Record<string, string | string[]>): FormData {
	const form = new FormData();
	for (const [key, value] of Object.entries(fields)) {
		if (Array.isArray(value)) for (const item of value) form.append(key, item);
		else form.set(key, value);
	}
	return form;
}

beforeEach(() => {
	state.rows = [];
	state.listCalls = [];
	state.tagOptions = [];
	state.uploadInputs = [];
	state.uploadResult = [];
	state.uploadThrows = null;
	state.galleryByFile = {};
	state.galleryCalls = [];
	state.updateResults = [];
	state.updateCalls = [];
	state.tagCalls = [];
	state.tagThrows = null;
	state.removeResults = [];
	state.removeCalls = [];
	state.rate = { allowed: true, count: 1 };
	state.rateCalls = [];
	state.optionKeys = [];
	state.headers = {};
	state.user = { id: 'u1' };
	guardMock.mockClear();
	uploadFilesMock.mockClear();
	listPhotosMock.mockClear();
	listTagsMock.mockClear();
	createPhotoMock.mockClear();
	updatePhotoMock.mockClear();
	addTagsMock.mockClear();
	removePhotoMock.mockClear();
	rateLimitMock.mockClear();
	optionMock.mockClear();
});

describe('GET /admin/photos (load)', () => {
	it('maps the URL filters into listAdminPhotos and renders takenAtLocal in the site timezone', async () => {
		state.rows = [photoRow(), photoRow({ id: OTHER_ID, takenAt: null, slug: 'no-date' })];
		state.tagOptions = [{ id: TAG_ID, name: 'sky', slug: 'sky' }];

		const result = await runLoad(
			`?visibility=visible&location=1&tag=${TAG_ID}&since=30d&keyword=sun`
		);

		expect(state.listCalls).toHaveLength(1);
		const filters = state.listCalls[0];
		expect(filters.visibility).toBe(true);
		expect(filters.hasLocation).toBe(true);
		expect(filters.tagId).toBe(TAG_ID);
		expect(filters.slugKeyword).toBe('sun');
		const since = filters.since as Date;
		expect(since).toBeInstanceOf(Date);
		expect(Math.abs(Date.now() - since.getTime() - 30 * 24 * 60 * 60 * 1000)).toBeLessThan(5000);

		// 2026-01-01T00:00:00Z rendered in Asia/Taipei is 08:00 the same day.
		const photos = result.photos as Array<Record<string, unknown>>;
		expect(photos[0].takenAtLocal).toBe('2026-01-01T08:00');
		expect(photos[1].takenAtLocal).toBe('');
		expect(result.tagOptions).toEqual([{ id: TAG_ID, name: 'sky', slug: 'sky' }]);
		expect(result.siteTz).toBe('Asia/Taipei');
		expect(state.optionKeys).toEqual(['site.timezone']);
		expect(result.filters).toEqual({
			visibility: 'visible',
			location: true,
			tag: TAG_ID,
			since: '30d',
			keyword: 'sun'
		});
		expect(result.limits).toEqual({ maxBytes: MAX_UPLOAD_BYTES, maxBatch: MAX_BATCH_COUNT });
	});

	it('maps hidden to false, all to undefined and ignores a non-uuid tag', async () => {
		await runLoad('?visibility=hidden&tag=not-a-uuid');
		expect(state.listCalls[0]).toMatchObject({
			visibility: false,
			hasLocation: false,
			tagId: undefined,
			slugKeyword: ''
		});

		await runLoad('?visibility=all');
		expect(state.listCalls[1]).toMatchObject({ visibility: undefined });
	});

	it('flags a full page as truncated', async () => {
		state.rows = Array.from({ length: PHOTO_LIST_LIMIT }, (_, index) =>
			photoRow({ id: `${index}3333333-3333-4333-8333-333333333333` })
		);
		const result = await runLoad();
		expect(result.listTruncated).toBe(true);

		state.rows = [photoRow()];
		const short = await runLoad();
		expect(short.listTruncated).toBe(false);
	});
});

describe('POST /admin/photos?/upload', () => {
	it('passes the bodies in order and enriches each result with its gallery outcome', async () => {
		state.uploadResult = [
			{ fileName: 'ok.png', ok: true, file: { id: 'f-ok', fileName: 'ok.png' } },
			{ fileName: 'dup.png', ok: true, file: { id: 'f-dup', fileName: 'dup.png' } },
			{ fileName: 'raw.png', ok: true, file: { id: 'f-raw', fileName: 'raw.png' } },
			{ fileName: 'gone.png', ok: true, file: { id: 'f-gone', fileName: 'gone.png' } },
			{ fileName: 'bad.bin', ok: false, message: 'upload failed' }
		];
		state.galleryByFile = {
			'f-ok': { kind: 'ok', slug: 'ok-slug' },
			'f-dup': { kind: 'already-in-gallery', slug: 'ok-slug' },
			'f-raw': { kind: 'not-image' },
			'f-gone': { kind: 'source-missing' }
		};
		const form = new FormData();
		form.append('files', new File([new Uint8Array([1, 2])], 'ok.png'));
		form.append('files', new File([new Uint8Array([3])], 'bad.bin'));

		const result = await run('upload', form);

		expect(uploadFilesMock).toHaveBeenCalledTimes(1);
		expect(state.uploadInputs.map((input) => input.fileName)).toEqual(['ok.png', 'bad.bin']);
		expect(state.uploadInputs.every((input) => input.uploadedBy === 'u1')).toBe(true);
		expect(Array.from(state.uploadInputs[0].bytes as Uint8Array)).toEqual([1, 2]);

		const enriched = result.uploadResults as Array<Record<string, unknown>>;
		expect(enriched[0]).toMatchObject({ added: true, galleryError: null });
		expect(enriched[1]).toMatchObject({ added: true, galleryError: null });
		expect(enriched[2]).toMatchObject({
			added: false,
			galleryError: m.admin_photos_info_non_image()
		});
		expect(enriched[3]).toMatchObject({
			added: false,
			galleryError: m.admin_photos_info_missing_object()
		});
		expect(enriched[4]).toMatchObject({ added: false, galleryError: null });
		// The failed upload never reaches the gallery hand-off.
		expect(state.galleryCalls).toEqual(['f-ok', 'f-dup', 'f-raw', 'f-gone']);
	});

	it('keeps the upload result when the gallery insert throws (per-file isolation)', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		state.uploadResult = [
			{ fileName: 'boom.png', ok: true, file: { id: 'f-boom', fileName: 'boom.png' } }
		];
		state.galleryByFile = { 'f-boom': new Error('gallery insert exploded') };
		const form = new FormData();
		form.append('files', new File([new Uint8Array([1])], 'boom.png'));

		const result = await run('upload', form);

		const enriched = result.uploadResults as Array<Record<string, unknown>>;
		expect(enriched).toHaveLength(1);
		expect(enriched[0]).toMatchObject({
			fileName: 'boom.png',
			ok: true,
			added: false,
			galleryError: m.admin_photos_info_gallery_failed()
		});
		expect(warn).toHaveBeenCalledWith('[admin/photos] gallery entry failed', {
			fileName: 'boom.png',
			error: 'Error'
		});
		warn.mockRestore();
	});
});

describe('POST /admin/photos?/update', () => {
	it('rejects a malformed id and a malformed takenAt before the service call', async () => {
		const badId = await run('update', formWith({ id: 'nope' }));
		expect(badId.status).toBe(400);
		expect((badId.data as { message: string }).message).toBe(m.admin_photos_err_bad_id());

		const badDate = await run('update', formWith({ id: PHOTO_ID, takenAt: 'not-a-date' }));
		expect(badDate.status).toBe(400);
		expect((badDate.data as { message: string }).message).toBe(m.admin_photos_err_bad_taken_at());
		expect(updatePhotoMock).not.toHaveBeenCalled();
	});

	it('maps the service result kinds onto their answers', async () => {
		const form = formWith({ id: PHOTO_ID });

		state.updateResults = [{ kind: 'not-found' }];
		const missing = await run('update', form);
		expect(missing.status).toBe(404);
		expect((missing.data as { message: string }).message).toBe(m.admin_photos_err_not_found());

		state.updateResults = [{ kind: 'slug-invalid' }];
		const invalid = await run('update', form);
		expect(invalid.status).toBe(400);
		expect((invalid.data as { message: string }).message).toBe(m.admin_photos_err_bad_slug());

		state.updateResults = [{ kind: 'slug-taken' }];
		const taken = await run('update', form);
		expect(taken.status).toBe(409);
		expect((taken.data as { message: string }).message).toBe(m.admin_photos_err_slug_taken());
	});

	it('saves the localized patch with the takenAt converted from the site timezone', async () => {
		const form = formWith({
			id: PHOTO_ID,
			title_en: ' Sunset ',
			title_ja: 'Sunset JP',
			description_en: '',
			slug: 'sunset-2',
			takenAt: '2026-01-01T08:30',
			isVisible: 'on',
			tags: 'sky, sea\nsun'
		});

		const result = await run('update', form);

		expect(result).toEqual({ saved: true });
		expect(state.updateCalls).toHaveLength(1);
		expect(state.updateCalls[0].id).toBe(PHOTO_ID);
		const patch = state.updateCalls[0].patch;
		expect(patch.title).toEqual({ en: 'Sunset', ja: 'Sunset JP' });
		expect(patch.description).toEqual({});
		expect(patch.slug).toBe('sunset-2');
		expect(patch.takenAt).toEqual(new Date('2026-01-01T00:30:00Z'));
		expect(patch.isVisible).toBe(true);
		expect(patch.tags).toEqual(['sky', 'sea', 'sun']);
	});
});

describe('POST /admin/photos?/bulk', () => {
	it('rejects an empty selection, an unknown op and a tag op without tags', async () => {
		const noSelection = await run('bulk', formWith({ ids: ['nope'], op: 'show' }));
		expect(noSelection.status).toBe(400);
		expect((noSelection.data as { message: string }).message).toBe(
			m.admin_photos_err_no_selection()
		);

		const unknown = await run('bulk', formWith({ ids: [PHOTO_ID], op: 'explode' }));
		expect(unknown.status).toBe(400);
		expect((unknown.data as { message: string }).message).toBe(m.admin_photos_err_unknown_op());

		const noTag = await run('bulk', formWith({ ids: [PHOTO_ID], op: 'tag' }));
		expect(noTag.status).toBe(400);
		expect((noTag.data as { message: string }).message).toBe(m.admin_photos_err_no_tag());
		expect(updatePhotoMock).not.toHaveBeenCalled();
		expect(addTagsMock).not.toHaveBeenCalled();
	});

	it('counts done and failed for the visibility and delete ops', async () => {
		state.updateResults = [{ kind: 'ok' }, { kind: 'not-found' }, { kind: 'ok' }];
		const shown = await run('bulk', formWith({ ids: [PHOTO_ID, OTHER_ID, TAG_ID], op: 'show' }));
		expect(shown.bulkResult).toEqual({ op: 'show', done: 2, failed: 1 });
		expect(state.updateCalls.map((call) => call.patch)).toEqual([
			{ isVisible: true },
			{ isVisible: true },
			{ isVisible: true }
		]);

		state.removeResults = [{ kind: 'ok' }, { kind: 'not-found' }];
		const deleted = await run('bulk', formWith({ ids: [PHOTO_ID, OTHER_ID], op: 'delete' }));
		expect(deleted.bulkResult).toEqual({ op: 'delete', done: 1, failed: 1 });
		expect(state.removeCalls.map((call) => call.id)).toEqual([PHOTO_ID, OTHER_ID]);
	});

	it('appends the parsed tag names for the tag op', async () => {
		const result = await run(
			'bulk',
			formWith({ ids: [PHOTO_ID, OTHER_ID], op: 'tag', tags: 'sky, sea\nsun' })
		);
		expect(result.bulkResult).toEqual({ op: 'tag', done: 2, failed: 0 });
		expect(state.tagCalls).toEqual([
			{ id: PHOTO_ID, names: ['sky', 'sea', 'sun'] },
			{ id: OTHER_ID, names: ['sky', 'sea', 'sun'] }
		]);
	});
});

describe('POST /admin/photos?/delete', () => {
	it('rejects a malformed id before the service call', async () => {
		const result = await run('delete', formWith({ id: 'nope' }));
		expect(result.status).toBe(400);
		expect((result.data as { message: string }).message).toBe(m.admin_photos_err_bad_id());
		expect(removePhotoMock).not.toHaveBeenCalled();
	});

	it('answers 404 for a missing photo', async () => {
		state.removeResults = [{ kind: 'not-found' }];
		const result = await run('delete', formWith({ id: PHOTO_ID }));
		expect(result.status).toBe(404);
		expect((result.data as { message: string }).message).toBe(m.admin_photos_err_not_found());
	});

	it('passes the removeFile flag through and echoes the file outcome', async () => {
		state.removeResults = [{ kind: 'ok', fileDeleted: true, fileBlocked: false }];
		const result = await run('delete', formWith({ id: PHOTO_ID, removeFile: 'on' }));
		expect(result).toEqual({
			deleted: {
				removeFile: true,
				fileDeleted: true,
				fileBlocked: false,
				fileDeleteFailed: false
			}
		});
		expect(state.removeCalls[0]).toEqual({ id: PHOTO_ID, options: { removeFile: true } });

		state.removeResults = [
			{ kind: 'ok', fileDeleted: false, fileBlocked: true, fileDeleteFailed: true }
		];
		const withoutFlag = await run('delete', formWith({ id: PHOTO_ID }));
		expect(withoutFlag).toEqual({
			deleted: {
				removeFile: false,
				fileDeleted: false,
				fileBlocked: true,
				fileDeleteFailed: true
			}
		});
		expect(state.removeCalls[1]).toEqual({ id: PHOTO_ID, options: { removeFile: false } });
	});
});

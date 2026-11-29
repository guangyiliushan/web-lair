import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Route-level tests for the admin content-assets page: URL filters -> listFiles,
 * the batch upload pipeline (bounded body reads, order, uploadedBy, pre-read
 * rejections and the UploadRejected status mapping), the reference-guarded
 * delete answers, the gallery hand-off and the read-only audit / purge preview.
 * Services are mocked; no DB or storage is touched.
 */
const {
	state,
	uploadFilesMock,
	listFilesMock,
	deleteFileMock,
	createPhotoMock,
	auditMock,
	purgeMock,
	rateLimitMock,
	guardMock
} = vi.hoisted(() => {
	const state = {
		files: [] as Array<Record<string, unknown>>,
		listCalls: [] as Array<Record<string, unknown>>,
		uploadInputs: [] as Array<Record<string, unknown>>,
		uploadResult: [] as Array<Record<string, unknown>>,
		uploadThrows: null as Error | null,
		deleteResult: { kind: 'ok', objectKey: 'k' } as Record<string, unknown>,
		deleteCalls: [] as string[],
		galleryResult: { kind: 'ok', slug: 'sunset' } as Record<string, unknown>,
		galleryCalls: [] as string[],
		audit: { files: 0, photos: 0 } as Record<string, unknown>,
		purge: [] as Array<Record<string, unknown>>,
		rate: { allowed: true, count: 1 } as {
			allowed: boolean;
			count: number;
			unavailable?: boolean;
		},
		rateCalls: [] as unknown[][],
		headers: {} as Record<string, string>,
		user: { id: 'u1' } as { id: string } | null
	};
	const uploadFilesMock = vi.fn(async (inputs: Array<Record<string, unknown>>) => {
		state.uploadInputs.push(...inputs);
		if (state.uploadThrows) throw state.uploadThrows;
		return state.uploadResult;
	});
	const listFilesMock = vi.fn(async (filters: Record<string, unknown>) => {
		state.listCalls.push(filters);
		return state.files;
	});
	const deleteFileMock = vi.fn(async (id: string) => {
		state.deleteCalls.push(id);
		return state.deleteResult;
	});
	const createPhotoMock = vi.fn(async (fileId: string) => {
		state.galleryCalls.push(fileId);
		return state.galleryResult;
	});
	const auditMock = vi.fn(async () => state.audit);
	const purgeMock = vi.fn(async () => state.purge);
	const rateLimitMock = vi.fn(async (...args: unknown[]) => {
		state.rateCalls.push(args);
		return state.rate;
	});
	const guardMock = vi.fn(async () => {});
	return {
		state,
		uploadFilesMock,
		listFilesMock,
		deleteFileMock,
		createPhotoMock,
		auditMock,
		purgeMock,
		rateLimitMock,
		guardMock
	};
});

vi.mock('$lib/server/authz', () => ({ requireAdminRole: guardMock }));
vi.mock('$lib/server/services/files', () => ({
	// Small mirror of the list cap: keeps the truncation boundary reachable.
	FILE_LIST_LIMIT: 3,
	// Mirrors of the single-source limits / keys (same spellings as the service).
	UPLOAD_RATE_LIMIT: { limit: 60, windowSeconds: 600 },
	UPLOAD_IP_RATE_LIMIT: { limit: 30, windowSeconds: 600 },
	uploadRateLimitKey: (userId: string | null | undefined) =>
		`limits:upload:${userId ?? 'anonymous'}`,
	uploadIpRateLimitKey: (addressKey: string) => `limits:upload-ip:${addressKey}`,
	uploadFiles: uploadFilesMock,
	listFiles: listFilesMock,
	deleteFile: deleteFileMock,
	listPurgeCandidates: purgeMock,
	runMediaAudit: auditMock,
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
vi.mock('$lib/server/services/photos', () => ({ createPhotoFromFile: createPhotoMock }));
vi.mock('$lib/server/cache', () => ({ getCache: () => ({}) }));
vi.mock('$lib/server/cache/store', () => ({ rateLimitStrict: rateLimitMock }));
vi.mock('$lib/server/media/sniff', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/media/sniff')>();
	return { ...actual };
});

import { actions, load } from './+page.server';
import { FILE_LIST_LIMIT, UploadRejected } from '$lib/server/services/files';
import { MAX_BATCH_COUNT, MAX_UPLOAD_BYTES } from '$lib/server/media/sniff';
import { m } from '$lib/paraglide/messages';

const FILE_ID = '11111111-1111-4111-8111-111111111111';
const MISSING_ID = '22222222-2222-4222-8222-222222222222';

type ActionResult = { status: number; data: Record<string, unknown>; [key: string]: unknown };

function fileRow(overrides: Record<string, unknown> = {}) {
	return {
		id: FILE_ID,
		objectKey: 'ab/ab' + 'a'.repeat(62) + '.png',
		fileName: 'cover.png',
		mimeType: 'image/png',
		byteSize: 10,
		width: 1,
		height: 2,
		status: 'pending',
		createdAt: new Date('2026-10-01T00:00:00Z'),
		refCount: 0,
		isInGallery: false,
		...overrides
	};
}

function loadEvent(search = ''): never {
	return {
		url: new URL(`http://localhost/admin/files${search}`),
		locals: { user: state.user, admin: state.user ? { userId: state.user.id } : null }
	} as never;
}

function actionEvent(form: FormData): never {
	state.headers = {};
	return {
		// The actions only consume request.formData(). A real Request would
		// re-parse the multipart body and turn the File fixtures into fresh
		// copies, which defeats size / arrayBuffer probes.
		request: { formData: async () => form } as unknown as Request,
		locals: { user: state.user, admin: state.user ? { userId: state.user.id } : null },
		setHeaders: (headers: Record<string, string>) => {
			Object.assign(state.headers, headers);
		}
	} as never;
}

type ActionName = 'upload' | 'delete' | 'addToGallery' | 'audit' | 'purgePreview';

function run(name: ActionName, form: FormData = new FormData()): Promise<ActionResult> {
	const handler = (actions as unknown as Record<ActionName, (event: never) => Promise<unknown>>)[
		name
	];
	return handler(actionEvent(form)) as Promise<ActionResult>;
}

async function runLoad(search = ''): Promise<Record<string, unknown>> {
	return (load as unknown as (event: never) => Promise<Record<string, unknown>>)(loadEvent(search));
}

function formWith(fields: Record<string, string>): FormData {
	const form = new FormData();
	for (const [key, value] of Object.entries(fields)) form.set(key, value);
	return form;
}

/** A File whose body can never be copied: proves rejection happens pre-read. */
class OversizedFile extends File {
	constructor(name: string) {
		super([new Uint8Array(0)], name);
	}
	override get size(): number {
		return MAX_UPLOAD_BYTES + 1;
	}
	override arrayBuffer(): Promise<ArrayBuffer> {
		throw new Error('arrayBuffer must not be called for an oversized file');
	}
}

beforeEach(() => {
	state.files = [];
	state.listCalls = [];
	state.uploadInputs = [];
	state.uploadResult = [];
	state.uploadThrows = null;
	state.deleteResult = { kind: 'ok', objectKey: 'k' };
	state.deleteCalls = [];
	state.galleryResult = { kind: 'ok', slug: 'sunset' };
	state.galleryCalls = [];
	state.audit = { files: 0, photos: 0 };
	state.purge = [];
	state.rate = { allowed: true, count: 1 };
	state.rateCalls = [];
	state.headers = {};
	state.user = { id: 'u1' };
	guardMock.mockClear();
	uploadFilesMock.mockClear();
	listFilesMock.mockClear();
	deleteFileMock.mockClear();
	createPhotoMock.mockClear();
	auditMock.mockClear();
	purgeMock.mockClear();
	rateLimitMock.mockClear();
});

describe('GET /admin/files (load)', () => {
	it('maps the URL filters into listFiles and flags a full page', async () => {
		state.files = Array.from({ length: FILE_LIST_LIMIT }, (_, index) =>
			fileRow({ id: `${index}1111111-1111-4111-8111-111111111111` })
		);
		const result = await runLoad('?kind=image&status=attached&keyword=cover&since=7d&orphan=1');

		expect(state.listCalls).toHaveLength(1);
		const filters = state.listCalls[0];
		expect(filters.kind).toBe('image');
		expect(filters.status).toBe('attached');
		expect(filters.keyword).toBe('cover');
		expect(filters.orphan).toBe(true);
		const since = filters.since as Date;
		expect(since).toBeInstanceOf(Date);
		expect(Math.abs(Date.now() - since.getTime() - 7 * 24 * 60 * 60 * 1000)).toBeLessThan(5000);

		expect(result.files).toHaveLength(FILE_LIST_LIMIT);
		expect(result.listTruncated).toBe(true);
		expect(result.filters).toEqual({
			kind: 'image',
			status: 'attached',
			keyword: 'cover',
			since: '7d',
			orphan: true
		});
		expect(result.limits).toEqual({ maxBytes: MAX_UPLOAD_BYTES, maxBatch: MAX_BATCH_COUNT });

		// One row below the cap is not truncated.
		state.files = [fileRow()];
		const short = await runLoad();
		expect(short.listTruncated).toBe(false);
	});

	it('ignores unknown filter values and keeps the empty defaults', async () => {
		const result = await runLoad('?kind=bogus&status=bogus&since=1y');
		const filters = state.listCalls[0];
		expect(filters.kind).toBeUndefined();
		expect(filters.status).toBeUndefined();
		expect(filters.keyword).toBe('');
		expect(filters.since).toBeUndefined();
		expect(filters.orphan).toBe(false);
		expect(result.filters).toEqual({
			kind: '',
			status: '',
			keyword: '',
			since: '',
			orphan: false
		});
	});
});

describe('POST /admin/files?/upload', () => {
	it('passes the bodies in order with uploadedBy set', async () => {
		state.uploadResult = [
			{ fileName: 'one.png', ok: true, file: { id: 'f1' } },
			{ fileName: 'two.bin', ok: false, code: 'unsupported-type', message: 'nope' }
		];
		const form = new FormData();
		form.append('files', new File([new Uint8Array([1, 2, 3])], 'one.png'));
		form.append('files', new File([new Uint8Array([9])], 'two.bin'));

		const result = await run('upload', form);

		expect(result).toEqual({ uploadResults: state.uploadResult });
		expect(uploadFilesMock).toHaveBeenCalledTimes(1);
		expect(state.uploadInputs).toHaveLength(2);
		expect(state.uploadInputs[0]).toMatchObject({ fileName: 'one.png', uploadedBy: 'u1' });
		expect(Array.from(state.uploadInputs[0].bytes as Uint8Array)).toEqual([1, 2, 3]);
		expect(state.uploadInputs[1]).toMatchObject({ fileName: 'two.bin', uploadedBy: 'u1' });
		expect(Array.from(state.uploadInputs[1].bytes as Uint8Array)).toEqual([9]);
	});

	it('rejects an oversized file before any body is copied', async () => {
		const form = new FormData();
		form.append('files', new OversizedFile('huge.png'));

		const result = await run('upload', form);

		expect(result.status).toBe(400);
		expect((result.data as { message: string }).message).toBe(
			m.admin_media_err_too_big({ name: 'huge.png' })
		);
		expect(uploadFilesMock).not.toHaveBeenCalled();
	});

	it('rejects a batch over MAX_BATCH_COUNT before any body is copied', async () => {
		const form = new FormData();
		for (let index = 0; index <= MAX_BATCH_COUNT; index += 1) {
			form.append('files', new File([new Uint8Array([1])], `f-${index}.png`));
		}

		const result = await run('upload', form);

		expect(result.status).toBe(400);
		expect((result.data as { message: string }).message).toBe(
			m.admin_media_err_too_many({ count: MAX_BATCH_COUNT })
		);
		expect(uploadFilesMock).not.toHaveBeenCalled();
	});

	it('answers 429 with Retry-After when the upload bucket is exhausted', async () => {
		state.rate = { allowed: false, count: 61 };
		const form = new FormData();
		form.append('files', new File([new Uint8Array([1])], 'x.png'));

		const result = await run('upload', form);

		expect(result.status).toBe(429);
		expect((result.data as { message: string }).message).toBe(m.admin_media_err_rate());
		expect(state.headers['retry-after']).toBe('600');
		// Account bucket first, then the per-IP companion (unknown address).
		expect(state.rateCalls.map((call) => call[1])).toEqual([
			'limits:upload:u1',
			'limits:upload-ip:unknown'
		]);
		expect(uploadFilesMock).not.toHaveBeenCalled();
	});

	it('fails closed with 503 when the limiter cache is unavailable', async () => {
		state.rate = { allowed: false, count: 0, unavailable: true };
		const form = new FormData();
		form.append('files', new File([new Uint8Array([1])], 'x.png'));

		const result = await run('upload', form);

		expect(result.status).toBe(503);
		expect((result.data as { message: string }).message).toBe(m.admin_media_err_unavailable());
		expect(state.headers['retry-after']).toBe('600');
		expect(uploadFilesMock).not.toHaveBeenCalled();
	});

	it('maps UploadRejected codes onto 400, with migration retryable as 503', async () => {
		const form = new FormData();
		form.append('files', new File([new Uint8Array([1])], 'x.png'));

		for (const [code, status] of [
			['too-large', 400],
			['unsupported-type', 400],
			['empty', 400],
			['batch-too-large', 400],
			['migration', 503]
		] as const) {
			state.uploadThrows = new UploadRejected(code, `rejected:${code}`);
			const result = await run('upload', form);
			expect(result.status, code).toBe(status);
			expect((result.data as { message: string }).message, code).toBe(`rejected:${code}`);
		}
	});
});

describe('POST /admin/files?/delete', () => {
	it('rejects a malformed id before the service call', async () => {
		const result = await run('delete', formWith({ id: 'not-a-uuid' }));
		expect(result.status).toBe(400);
		expect((result.data as { message: string }).message).toBe(m.admin_files_err_bad_id());
		expect(deleteFileMock).not.toHaveBeenCalled();
	});

	it('answers 404 for a missing file', async () => {
		state.deleteResult = { kind: 'not-found' };
		const result = await run('delete', formWith({ id: MISSING_ID }));
		expect(result.status).toBe(404);
		expect((result.data as { message: string }).message).toBe(m.admin_files_err_not_found());
		expect(state.deleteCalls).toEqual([MISSING_ID]);
	});

	it('answers 409 for a mentioned file and names a truncated scan', async () => {
		state.deleteResult = { kind: 'mentioned' };
		const plain = await run('delete', formWith({ id: FILE_ID }));
		expect(plain.status).toBe(409);
		expect((plain.data as { message: string }).message).toBe(m.admin_files_err_still_mentioned());

		state.deleteResult = { kind: 'mentioned', scanTruncated: true };
		const truncated = await run('delete', formWith({ id: FILE_ID }));
		expect(truncated.status).toBe(409);
		expect((truncated.data as { message: string }).message).toBe(m.admin_files_err_scan_cap());
	});

	it('answers 409 with the reference breakdown for a referenced file', async () => {
		state.deleteResult = { kind: 'referenced', refCount: 2, isInGallery: true };
		const result = await run('delete', formWith({ id: FILE_ID }));
		const parts = [m.admin_files_ref_count({ count: 2 }), m.admin_files_gallery_ref()];
		expect(result.status).toBe(409);
		expect((result.data as { message: string }).message).toBe(
			m.admin_files_err_in_use({ parts: parts.join(m.admin_files_join()) })
		);
	});

	it('answers 503 when deletion is blocked by the bucket contract', async () => {
		state.deleteResult = { kind: 'blocked', reason: 'capability' };
		const capability = await run('delete', formWith({ id: FILE_ID }));
		expect(capability.status).toBe(503);
		expect((capability.data as { message: string }).message).toBe(
			m.admin_settings_storage_delete_blocked_capability()
		);

		state.deleteResult = { kind: 'blocked', reason: 'versioning' };
		const versioning = await run('delete', formWith({ id: FILE_ID }));
		expect(versioning.status).toBe(503);
		expect((versioning.data as { message: string }).message).toBe(
			m.admin_settings_storage_delete_blocked_versioning()
		);
	});

	it('redirects 303 after a successful delete', async () => {
		await expect(run('delete', formWith({ id: FILE_ID }))).rejects.toMatchObject({
			status: 303,
			location: '/admin/files?deleted=1'
		});
		expect(state.deleteCalls).toEqual([FILE_ID]);
	});
});

describe('POST /admin/files?/addToGallery', () => {
	it('maps the gallery hand-off kinds onto their answers', async () => {
		const form = formWith({ id: FILE_ID });

		state.galleryResult = { kind: 'not-found' };
		const missing = await run('addToGallery', form);
		expect(missing.status).toBe(404);
		expect((missing.data as { message: string }).message).toBe(m.admin_files_err_not_found());

		state.galleryResult = { kind: 'not-image' };
		const notImage = await run('addToGallery', form);
		expect(notImage.status).toBe(400);
		expect((notImage.data as { message: string }).message).toBe(m.admin_files_err_not_image());

		state.galleryResult = { kind: 'source-missing' };
		const sourceMissing = await run('addToGallery', form);
		expect(sourceMissing.status).toBe(409);
		expect((sourceMissing.data as { message: string }).message).toBe(
			m.admin_files_err_source_missing()
		);

		state.galleryResult = { kind: 'ok', slug: 'sunset' };
		const ok = await run('addToGallery', form);
		expect(ok).toEqual({ galleryAdded: { kind: 'ok', slug: 'sunset' } });
		expect(state.galleryCalls).toEqual([FILE_ID, FILE_ID, FILE_ID, FILE_ID]);
	});
});

describe('read-only admin actions', () => {
	it('serves the audit report', async () => {
		state.audit = { files: 3, photos: 4 };
		await expect(run('audit')).resolves.toEqual({ audit: { files: 3, photos: 4 } });
	});

	it('serves the purge preview candidates', async () => {
		state.purge = [{ id: FILE_ID, fileName: 'cover.png' }];
		await expect(run('purgePreview')).resolves.toEqual({
			purge: [{ id: FILE_ID, fileName: 'cover.png' }]
		});
	});
});

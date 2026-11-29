import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getTableName, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { MAX_BATCH_COUNT, MAX_UPLOAD_BYTES } from '$lib/server/media/sniff';
import { files as filesTable, photos as photosTable } from '$lib/server/db/content';
import { fileReferences } from '$lib/server/db/system';
import type { StoredObjectBody, StoredObjectHead } from '$lib/server/storage/port';

const dbMock = vi.hoisted(() => {
	const mock = {
		select: vi.fn(),
		insert: vi.fn(),
		update: vi.fn(),
		delete: vi.fn(),
		$count: vi.fn(),
		transaction: vi.fn()
	};
	// deleteFile guards inside a transaction; hand the callback a tx surface
	// that shares the same mocks so call assertions stay aligned.
	mock.transaction.mockImplementation((callback: (tx: unknown) => Promise<unknown>) =>
		callback({ select: mock.select, delete: mock.delete, $count: mock.$count })
	);
	return mock;
});
const updateChain = {
	// The dedupe touch now CONFIRMS the row: `.returning` resolves the
	// touched id, or an empty list when a purge won the race.
	set: vi.fn(() => ({
		where: vi.fn(() => ({ returning: vi.fn(async () => [{ id: 'file-1' }]) }))
	}))
};
const storageMock = vi.hoisted(() => ({
	put: vi.fn<
		(key: string, data: Uint8Array, options?: { contentType?: string }) => Promise<{ etag: string }>
	>(async () => ({ etag: '"etag"' })),
	delete: vi.fn<(key: string) => Promise<void>>(async () => {}),
	head: vi.fn<(key: string) => Promise<StoredObjectHead | null>>(async () => null),
	get: vi.fn<(key: string) => Promise<StoredObjectBody | null>>(async () => null),
	ensureBucket: vi.fn<() => Promise<void>>(async () => {}),
	headBucket: vi.fn<() => Promise<void>>(async () => {}),
	bucketCapabilities: vi.fn<
		() => Promise<{
			versioning: 'off' | 'enabled' | 'suspended' | 'unknown';
			objectLock: boolean | null;
		}>
	>(async () => ({ versioning: 'off', objectLock: false }))
}));
const processImageMock = vi.hoisted(() => vi.fn());
const readImageSizeMock = vi.hoisted(() => vi.fn());
const getOptionMock = vi.hoisted(() => vi.fn());

vi.mock('$lib/server/db', () => ({ db: dbMock }));
vi.mock('$lib/server/storage', () => ({ getStorage: () => storageMock }));
vi.mock('$lib/server/media/variants', () => ({
	processImage: processImageMock,
	readImageSize: readImageSizeMock
}));
vi.mock('$lib/server/config/options-registry', () => ({ getOption: getOptionMock }));

import {
	deleteFile,
	isRegisteredKey,
	listFiles,
	listPurgeCandidates,
	purgeMedia,
	runMediaAudit,
	uploadFile,
	uploadFiles
} from './files';

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const AI_JPEG = new Uint8Array(
	readFileSync(new URL('../media/fixtures/ai-iptc.jpg', import.meta.url))
);
const HASH = createHash('sha256').update(JPEG).digest('hex');
const BASE_KEY = `${HASH.slice(0, 2)}/${HASH}.jpg`;

const EXISTING_ROW = {
	id: 'file-1',
	objectKey: BASE_KEY,
	fileName: 'photo.jpg',
	mimeType: 'image/jpeg',
	byteSize: JPEG.byteLength,
	width: 10,
	height: 10,
	status: 'pending'
};

interface SelectChain extends PromiseLike<unknown[]> {
	from: () => SelectChain;
	where: () => SelectChain;
	orderBy: () => SelectChain;
	limit: () => SelectChain;
	for: () => SelectChain;
}

function selectChain(rows: unknown[], recordFrom?: string[]): SelectChain {
	const chain = {
		from: vi.fn((table: unknown) => {
			recordFrom?.push(getTableName(table as never));
			return chain;
		}),
		where: vi.fn(() => chain),
		orderBy: vi.fn(() => chain),
		limit: vi.fn(() => chain),
		for: vi.fn(() => chain),
		// Thenable: `await ....limit(1)` still resolves to rows while
		// `.limit(1).for('update')` keeps chaining (deleteFile's row lock).
		then: (onfulfilled: (value: unknown[]) => unknown, onrejected?: (reason: unknown) => unknown) =>
			Promise.resolve(rows).then(onfulfilled, onrejected)
	} as unknown as SelectChain;
	return chain;
}

interface InsertChain {
	values: () => InsertChain;
	returning: () => Promise<unknown[]>;
}

function insertChain(result: unknown[] | Error): InsertChain {
	const chain: InsertChain = {
		values: vi.fn(() => chain),
		returning: vi.fn(async () => {
			if (result instanceof Error) throw result;
			return result;
		})
	};
	return chain;
}

function deleteChain() {
	return { where: vi.fn(async () => {}) };
}

const PROCESSED = {
	width: 64,
	height: 32,
	variants: {
		thumb: Buffer.from('thumb'),
		grid: Buffer.from('grid'),
		preview: null,
		full: Buffer.from('full')
	},
	thumbhash: 'TH',
	palette: { dominant: [1, 2, 3] }
};

beforeEach(() => {
	vi.clearAllMocks();
	// Key-aware defaults: the services read media.purge, storage.migration and
	// storage.active on the same call path.
	getOptionMock.mockImplementation(async (key: string) => {
		if (key === 'media.purge') return { pendingDays: 7, detachedDays: 30 };
		if (key === 'storage.migration') return { state: 'idle' };
		if (key === 'storage.active') return { config: { deleteMode: 'hard' } };
		return undefined;
	});
	storageMock.bucketCapabilities.mockResolvedValue({ versioning: 'off', objectLock: false });
	storageMock.put.mockResolvedValue({ etag: '"etag"' });
	storageMock.delete.mockResolvedValue(undefined);
	dbMock.update.mockReturnValue(updateChain);
});

describe('uploadFile', () => {
	it('locks the plan §4.2 limits', () => {
		expect(MAX_UPLOAD_BYTES).toBe(25 * 1024 * 1024);
		expect(MAX_BATCH_COUNT).toBe(10);
	});

	it('accepts an upload at exactly the size limit (boundary)', async () => {
		const exact = new Uint8Array(MAX_UPLOAD_BYTES);
		exact.set([0xff, 0xd8, 0xff, 0xe0]);
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce({
			...PROCESSED,
			variants: { ...PROCESSED.variants }
		});
		dbMock.insert.mockReturnValueOnce(
			insertChain([{ ...EXISTING_ROW, width: 64, height: 32, status: 'pending' }])
		);

		const result = await uploadFile(
			{ fileName: 'edge.jpg', bytes: exact },
			{ storage: storageMock }
		);

		expect(result.deduplicated).toBe(false);
	});

	it('rejects empty, oversized and unsupported uploads before touching db or storage', async () => {
		await expect(
			uploadFile({ fileName: 'x.jpg', bytes: new Uint8Array() }, { storage: storageMock })
		).rejects.toMatchObject({ code: 'empty' });
		await expect(
			uploadFile(
				{ fileName: 'big.jpg', bytes: new Uint8Array(MAX_UPLOAD_BYTES + 1) },
				{ storage: storageMock }
			)
		).rejects.toMatchObject({ code: 'too-large' });
		await expect(
			uploadFile(
				{ fileName: 'payload.exe', bytes: Uint8Array.from([1, 2, 3, 4]) },
				{ storage: storageMock }
			)
		).rejects.toMatchObject({ code: 'unsupported-type' });
		expect(dbMock.select).not.toHaveBeenCalled();
		expect(storageMock.put).not.toHaveBeenCalled();
	});

	it('reuses the existing row when content_hash is already registered', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([EXISTING_ROW]));

		const result = await uploadFile(
			{ fileName: 'renamed.jpg', bytes: JPEG, uploadedBy: 'u1' },
			{ storage: storageMock }
		);

		expect(result).toEqual({ ...EXISTING_ROW, deduplicated: true });
		expect(storageMock.put).not.toHaveBeenCalled();
		expect(dbMock.insert).not.toHaveBeenCalled();
		const chain = dbMock.select.mock.results[0].value as { from: ReturnType<typeof vi.fn> };
		expect(chain.from.mock.calls[0][0]).toBe(filesTable);
		// The dedupe hit refreshes the last-event anchor.
		expect(dbMock.update).toHaveBeenCalledTimes(1);
		expect(dbMock.update.mock.calls[0][0]).toBe(filesTable);
		expect(updateChain.set).toHaveBeenCalledWith({ updatedAt: expect.any(Date) });
	});

	it('backfills an AI declaration when a pre-detection row is reused', async () => {
		const provenance = { source: 'upload' as const, at: '2026-11-01T00:00:00.000Z' };
		dbMock.select.mockReturnValueOnce(selectChain([{ ...EXISTING_ROW, provenance }]));
		dbMock.select.mockReturnValueOnce(selectChain([{ provenance }]));

		const result = await uploadFile(
			{ fileName: 'ai.jpg', bytes: AI_JPEG, uploadedBy: 'u1' },
			{ storage: storageMock }
		);

		expect(result.deduplicated).toBe(true);
		expect(updateChain.set).toHaveBeenCalledTimes(2);
		expect(updateChain.set).toHaveBeenNthCalledWith(2, {
			provenance: expect.objectContaining({
				source: 'upload',
				aiOrigin: expect.objectContaining({ standard: 'iptc' })
			})
		});
	});

	it('refreshes the detached anchor when a detached row is reused (purge window)', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([{ ...EXISTING_ROW, status: 'detached' }]));

		const result = await uploadFile(
			{ fileName: 'renamed.jpg', bytes: JPEG, uploadedBy: 'u1' },
			{ storage: storageMock }
		);

		expect(result).toEqual({ ...EXISTING_ROW, status: 'detached', deduplicated: true });
		// A reuse landing in the re-upload -> first-save window must restart
		// the detached TTL clock, or a purge deletes bytes just handed out.
		expect(updateChain.set).toHaveBeenCalledWith({
			updatedAt: expect.any(Date),
			detachedAt: expect.any(Date)
		});
	});

	it('uploads original + variants then writes the registry row (zero orphans)', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(
			insertChain([{ ...EXISTING_ROW, width: 64, height: 32, status: 'pending' }])
		);

		const result = await uploadFile(
			{ fileName: 'photo.jpg', bytes: JPEG, uploadedBy: 'u1' },
			{ storage: storageMock }
		);

		expect(result.deduplicated).toBe(false);
		expect(storageMock.put.mock.calls.map((call) => call[0])).toEqual([
			BASE_KEY,
			`${BASE_KEY}@thumb`,
			`${BASE_KEY}@grid`,
			`${BASE_KEY}@full`
		]);
		const values = dbMock.insert.mock.results[0].value.values.mock.calls[0][0] as Record<
			string,
			unknown
		>;
		expect(values).toMatchObject({
			objectKey: BASE_KEY,
			contentHash: HASH,
			byteSize: JPEG.byteLength,
			width: 64,
			height: 32,
			thumbhash: 'TH',
			uploadedBy: 'u1'
		});
		expect(dbMock.insert.mock.calls[0][0]).toBe(filesTable);
	});

	it('records provenance on the registry row: default upload with the actor', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(
			insertChain([{ ...EXISTING_ROW, width: 64, height: 32, status: 'pending' }])
		);

		await uploadFile(
			{ fileName: 'photo.jpg', bytes: JPEG, uploadedBy: 'u1' },
			{ storage: storageMock }
		);

		const values = dbMock.insert.mock.results[0].value.values.mock.calls[0][0] as Record<
			string,
			unknown
		>;
		expect(values.provenance).toMatchObject({ source: 'upload', actorId: 'u1' });
		// A timestamp is always written; only its shape is pinned here.
		expect(String(values.provenance && (values.provenance as { at: string }).at)).toMatch(
			/^\d{4}-\d{2}-\d{2}T/
		);
	});

	it('honours an explicit import source and omits an unknown actor', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(
			insertChain([{ ...EXISTING_ROW, width: 64, height: 32, status: 'pending' }])
		);

		await uploadFile(
			{ fileName: 'photo.jpg', bytes: JPEG, provenance: { source: 'import' } },
			{ storage: storageMock }
		);

		const values = dbMock.insert.mock.results[0].value.values.mock.calls[0][0] as Record<
			string,
			unknown
		>;
		expect(values.provenance).toMatchObject({ source: 'import' });
		expect(values.provenance).not.toHaveProperty('actorId');
	});

	it('records the AI declaration read from image metadata', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(
			insertChain([{ ...EXISTING_ROW, width: 64, height: 32, status: 'pending' }])
		);

		await uploadFile(
			{ fileName: 'ai.jpg', bytes: AI_JPEG, uploadedBy: 'u1' },
			{ storage: storageMock }
		);

		const values = dbMock.insert.mock.results[0].value.values.mock.calls[0][0] as Record<
			string,
			unknown
		>;
		expect(values.provenance).toMatchObject({
			source: 'upload',
			actorId: 'u1',
			aiOrigin: {
				standard: 'iptc',
				confidence: 'declared'
			}
		});
		expect((values.provenance as { aiOrigin: { value: string } }).aiOrigin.value).toContain(
			'trainedAlgorithmicMedia'
		);
	});

	it('lists a registry row with its provenance, and tolerates a legacy null', async () => {
		const provenance = { source: 'import', at: '2026-11-01T00:00:00.000Z' };
		dbMock.select.mockReturnValueOnce(
			selectChain([
				{
					...EXISTING_ROW,
					status: 'attached',
					createdAt: new Date(),
					provenance,
					refCount: 1,
					isInGallery: false
				},
				{
					...EXISTING_ROW,
					id: 'file-2',
					status: 'attached',
					createdAt: new Date(),
					provenance: null,
					refCount: 0,
					isInGallery: false
				}
			])
		);

		const rows = await listFiles({}, { storage: storageMock });

		expect(rows[0].provenance).toEqual(provenance);
		expect(rows[1].provenance).toBeNull();
	});

	it('uploads the preview variant when the pipeline produced one', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce({
			...PROCESSED,
			variants: { ...PROCESSED.variants, preview: Buffer.from('preview') }
		});
		dbMock.insert.mockReturnValueOnce(
			insertChain([{ ...EXISTING_ROW, width: 64, height: 32, status: 'pending' }])
		);

		await uploadFile({ fileName: 'photo.jpg', bytes: JPEG }, { storage: storageMock });

		expect(storageMock.put.mock.calls.map((call) => call[0])).toEqual([
			BASE_KEY,
			`${BASE_KEY}@thumb`,
			`${BASE_KEY}@grid`,
			`${BASE_KEY}@preview`,
			`${BASE_KEY}@full`
		]);
	});

	it('stores GIFs as-is without variants (plan §4.3 pass-through)', async () => {
		const GIF = Uint8Array.from('GIF89a', (char) => char.charCodeAt(0));
		const gifHash = createHash('sha256').update(GIF).digest('hex');
		const gifKey = `${gifHash.slice(0, 2)}/${gifHash}.gif`;
		dbMock.select.mockReturnValueOnce(selectChain([]));
		readImageSizeMock.mockResolvedValueOnce({ width: 12, height: 8 });
		dbMock.insert.mockReturnValueOnce(
			insertChain([{ ...EXISTING_ROW, width: 12, height: 8, status: 'pending' }])
		);

		await uploadFile({ fileName: 'fun.gif', bytes: GIF }, { storage: storageMock });

		expect(processImageMock).not.toHaveBeenCalled();
		expect(readImageSizeMock).toHaveBeenCalledWith(GIF);
		expect(storageMock.put.mock.calls.map((call) => call[0])).toEqual([gifKey]);
		const values = dbMock.insert.mock.results[0].value.values.mock.calls[0][0] as Record<
			string,
			unknown
		>;
		expect(values).toMatchObject({ width: 12, height: 8, thumbhash: null });
	});

	it('never writes the registry row when a PUT fails (zero orphans)', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		storageMock.put.mockRejectedValueOnce(new Error('storage down'));

		await expect(
			uploadFile({ fileName: 'photo.jpg', bytes: JPEG }, { storage: storageMock })
		).rejects.toThrow('storage down');

		expect(dbMock.insert).not.toHaveBeenCalled();
		expect(storageMock.delete).not.toHaveBeenCalled(); // nothing was written
	});

	it('compensates by deleting uploaded objects when the registry write fails', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(insertChain(new Error('db exploded')));
		// The compensation re-check runs after the failed insert: no row →
		// this attempt's objects are true orphans and get deleted.
		dbMock.select.mockReturnValueOnce(selectChain([]));

		await expect(
			uploadFile({ fileName: 'photo.jpg', bytes: JPEG }, { storage: storageMock })
		).rejects.toThrow('db exploded');

		expect(storageMock.delete.mock.calls.map((call) => call[0])).toEqual([
			BASE_KEY,
			`${BASE_KEY}@thumb`,
			`${BASE_KEY}@grid`,
			`${BASE_KEY}@full`
		]);
	});

	it('does not delete shared objects when losing a content_hash race (23505)', async () => {
		const duplicate = Object.assign(new Error('duplicate key'), { cause: { code: '23505' } });
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(insertChain(duplicate));
		dbMock.select.mockReturnValueOnce(selectChain([EXISTING_ROW]));

		const result = await uploadFile(
			{ fileName: 'photo.jpg', bytes: JPEG },
			{ storage: storageMock }
		);

		expect(result).toEqual({ ...EXISTING_ROW, deduplicated: true });
		// The winner's objects are content-addressed and SHARED — same-extension
		// attempts touch the same keys, so nothing may be deleted.
		expect(storageMock.delete).not.toHaveBeenCalled();
		// A lost race is still a USE: the winner's TTL anchor is refreshed.
		expect(dbMock.update).toHaveBeenCalledTimes(1);
		expect(dbMock.update.mock.calls[0][0]).toBe(filesTable);
	});

	it('deletes only extra keys when the winner landed under another extension', async () => {
		const jpegWinner = { ...EXISTING_ROW, objectKey: `${HASH.slice(0, 2)}/${HASH}.jpeg` };
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(insertChain(new Error('lost response')));
		dbMock.select.mockReturnValueOnce(selectChain([jpegWinner]));

		const result = await uploadFile(
			{ fileName: 'photo.jpg', bytes: JPEG },
			{ storage: storageMock }
		);

		// Extension is part of the key identity: our `.jpg` keys are NOT shared
		// with the `.jpeg` winner, so all of them are cleaned up.
		expect(result.objectKey).toBe(jpegWinner.objectKey);
		expect(result.deduplicated).toBe(true);
		expect(storageMock.delete.mock.calls.map((call) => call[0])).toEqual([
			BASE_KEY,
			`${BASE_KEY}@thumb`,
			`${BASE_KEY}@grid`,
			`${BASE_KEY}@full`
		]);
	});

	it('keeps objects when the re-check cannot run (uncertain = do not delete)', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(insertChain(new Error('db exploded')));
		dbMock.select.mockImplementationOnce(() => {
			throw new Error('select down');
		});

		await expect(
			uploadFile({ fileName: 'photo.jpg', bytes: JPEG }, { storage: storageMock })
		).rejects.toThrow('db exploded');

		// A re-check that cannot run must not be read as "no winner": shared
		// bytes stay (a stranded object is recoverable, deleted bytes are not).
		expect(storageMock.delete).not.toHaveBeenCalled();
	});
});

describe('uploadFiles', () => {
	it('rejects batches over the cap', async () => {
		const inputs = Array.from({ length: 11 }, (_, index) => ({
			fileName: `f${index}.jpg`,
			bytes: JPEG
		}));
		await expect(uploadFiles(inputs, { storage: storageMock })).rejects.toMatchObject({
			code: 'batch-too-large'
		});
	});

	it('accepts a batch of exactly the cap (boundary)', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(
			insertChain([{ ...EXISTING_ROW, width: 64, height: 32, status: 'pending' }])
		);
		// Items 2..N dedupe against the freshly-registered row.
		dbMock.select.mockReturnValue(selectChain([EXISTING_ROW]));

		const inputs = Array.from({ length: MAX_BATCH_COUNT }, (_, index) => ({
			fileName: `edge-${index}.jpg`,
			bytes: JPEG
		}));
		const results = await uploadFiles(inputs, { storage: storageMock });

		expect(results).toHaveLength(MAX_BATCH_COUNT);
		expect(results.every((result) => result.ok)).toBe(true);
	});

	it('continues past rejected items and still reports successes', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(
			insertChain([{ ...EXISTING_ROW, width: 64, height: 32, status: 'pending' }])
		);

		const results = await uploadFiles(
			[
				{ fileName: 'payload.exe', bytes: Uint8Array.from([1, 2, 3]) },
				{ fileName: 'ok.jpg', bytes: JPEG }
			],
			{ storage: storageMock }
		);

		expect(results).toHaveLength(2);
		expect(results[0]).toMatchObject({ ok: false, code: 'unsupported-type' });
		expect(results[1]).toMatchObject({ ok: true, file: { deduplicated: false } });
	});
});

describe('deleteFile', () => {
	it('returns not-found for unknown ids', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		expect(
			await deleteFile('missing', { skipMentionScan: true }, { storage: storageMock })
		).toEqual({ kind: 'not-found' });
		expect(dbMock.transaction).toHaveBeenCalledTimes(1);
	});

	it('blocks deletion while content or the gallery still references the file', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([{ id: 'file-1', objectKey: BASE_KEY }]));
		dbMock.$count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

		expect(await deleteFile('file-1', { skipMentionScan: true }, { storage: storageMock })).toEqual(
			{
				kind: 'referenced',
				refCount: 1,
				isInGallery: false
			}
		);
		expect(storageMock.delete).not.toHaveBeenCalled();
		// Guard queries must hit the right tables (refs vs photos).
		expect(dbMock.$count.mock.calls[0][0]).toBe(fileReferences);
		expect(dbMock.$count.mock.calls[1][0]).toBe(photosTable);
		// The guard runs under the row lock, inside one transaction.
		expect(dbMock.transaction).toHaveBeenCalledTimes(1);
		const lockChain = dbMock.select.mock.results[0].value as { for: ReturnType<typeof vi.fn> };
		expect(lockChain.for).toHaveBeenCalledWith('update');

		dbMock.select.mockReturnValueOnce(selectChain([{ id: 'file-1', objectKey: BASE_KEY }]));
		dbMock.$count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
		expect(await deleteFile('file-1', { skipMentionScan: true }, { storage: storageMock })).toEqual(
			{
				kind: 'referenced',
				refCount: 0,
				isInGallery: true
			}
		);
	});

	it('locks the registry row (FOR UPDATE) before re-checking, then deletes objects first (T15 race fix)', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([{ id: 'file-1', objectKey: BASE_KEY }]));
		dbMock.$count.mockResolvedValueOnce(0).mockResolvedValueOnce(0);
		dbMock.delete.mockReturnValueOnce(deleteChain());

		expect(await deleteFile('file-1', { skipMentionScan: true }, { storage: storageMock })).toEqual(
			{
				kind: 'ok',
				objectKey: BASE_KEY
			}
		);
		expect(storageMock.delete.mock.calls.map((call) => call[0])).toEqual([
			BASE_KEY,
			`${BASE_KEY}@thumb`,
			`${BASE_KEY}@grid`,
			`${BASE_KEY}@preview`,
			`${BASE_KEY}@full`
		]);
		expect(dbMock.delete).toHaveBeenCalledTimes(1);
		const chain = dbMock.select.mock.results[0].value as {
			from: ReturnType<typeof vi.fn>;
			for: ReturnType<typeof vi.fn>;
		};
		expect(chain.from.mock.calls[0][0]).toBe(filesTable);
		expect(chain.for).toHaveBeenCalledWith('update');
		// Ordering teeth: transaction → lock → re-check → objects → row.
		expect(dbMock.transaction).toHaveBeenCalledTimes(1);
		expect(dbMock.transaction.mock.invocationCallOrder[0]).toBeLessThan(
			chain.for.mock.invocationCallOrder[0]
		);
		expect(chain.for.mock.invocationCallOrder[0]).toBeLessThan(
			dbMock.$count.mock.invocationCallOrder[0]
		);
		expect(dbMock.$count.mock.invocationCallOrder[1]).toBeLessThan(
			storageMock.delete.mock.invocationCallOrder[0]
		);
		// Objects-first ordering is retryable: pin it.
		const lastObjectDelete = storageMock.delete.mock.invocationCallOrder.at(-1) ?? -1;
		expect(lastObjectDelete).toBeGreaterThan(0);
		expect(lastObjectDelete).toBeLessThan(dbMock.delete.mock.invocationCallOrder[0]);
	});

	it('blocks deletion while stored content still mentions the key (transition guard)', async () => {
		// The shared mention scan runs first (posts / drafts / notes / pages;
		// hit in a post body), then the guard re-reads the row before deciding.
		dbMock.select.mockReturnValueOnce(
			selectChain([{ id: 'p-1', content: `inline /i/${BASE_KEY} here` }])
		);
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([{ objectKey: BASE_KEY }]));

		expect(await deleteFile('file-1', {}, { storage: storageMock })).toEqual({
			kind: 'mentioned'
		});
		expect(dbMock.transaction).not.toHaveBeenCalled();
		expect(storageMock.delete).not.toHaveBeenCalled();
	});

	it('blocks deletion when only a page body mentions the key (3b1 first-aid)', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		// Page bodies are per-locale jsonb: the mention sits in the ja body.
		dbMock.select.mockReturnValueOnce(
			selectChain([
				{ id: 'page-1', content: { en: 'no images here', ja: `図 /i/${BASE_KEY} あり` } }
			])
		);
		dbMock.select.mockReturnValueOnce(selectChain([{ objectKey: BASE_KEY }]));

		expect(await deleteFile('file-1', {}, { storage: storageMock })).toEqual({
			kind: 'mentioned'
		});
		expect(dbMock.transaction).not.toHaveBeenCalled();
		expect(storageMock.delete).not.toHaveBeenCalled();
	});

	it('blocks deletion when only a note cover mentions the key (out-of-body media)', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([])); // posts
		dbMock.select.mockReturnValueOnce(selectChain([])); // drafts
		dbMock.select.mockReturnValueOnce(
			selectChain([{ id: 'n-1', content: 'no images here', coverImage: `/i/${BASE_KEY}@preview` }])
		);
		dbMock.select.mockReturnValueOnce(selectChain([])); // pages
		dbMock.select.mockReturnValueOnce(selectChain([{ objectKey: BASE_KEY }]));

		expect(await deleteFile('file-1', {}, { storage: storageMock })).toEqual({
			kind: 'mentioned'
		});
		expect(dbMock.transaction).not.toHaveBeenCalled();
		expect(storageMock.delete).not.toHaveBeenCalled();
	});

	it('skips (reused) when the anchor was refreshed after the purge snapshot', async () => {
		const future = new Date(Date.now() + 60_000);
		dbMock.select.mockReturnValueOnce(
			selectChain([{ id: 'file-1', objectKey: BASE_KEY, updatedAt: future }])
		);

		expect(
			await deleteFile(
				'file-1',
				{ requireUnusedSince: new Date(Date.now() - 60_000), skipMentionScan: true },
				{ storage: storageMock }
			)
		).toEqual({ kind: 'reused' });
		expect(storageMock.delete).not.toHaveBeenCalled();
		expect(dbMock.$count).not.toHaveBeenCalled();
	});
});

describe('listPurgeCandidates', () => {
	it('applies the media.purge TTLs (pending 7d / detached 30d)', async () => {
		const now = Date.now();
		const day = 24 * 60 * 60 * 1000;
		dbMock.select.mockReturnValueOnce(
			selectChain([
				{
					id: 'a',
					objectKey: 'aa/a.jpg',
					fileName: 'a.jpg',
					status: 'pending',
					createdAt: new Date(now - 8 * day),
					detachedAt: null,
					updatedAt: new Date(now - 8 * day)
				},
				{
					id: 'b',
					objectKey: 'bb/b.jpg',
					fileName: 'b.jpg',
					status: 'pending',
					createdAt: new Date(now - 1 * day),
					detachedAt: null,
					updatedAt: new Date(now - 1 * day)
				},
				{
					id: 'c',
					objectKey: 'cc/c.jpg',
					fileName: 'c.jpg',
					status: 'detached',
					createdAt: new Date(now - 60 * day),
					detachedAt: new Date(now - 31 * day),
					updatedAt: new Date(now - 31 * day)
				},
				{
					id: 'd',
					objectKey: 'dd/d.jpg',
					fileName: 'd.jpg',
					status: 'detached',
					createdAt: new Date(now - 60 * day),
					detachedAt: new Date(now - 10 * day),
					updatedAt: new Date(now - 10 * day)
				}
			])
		);

		const candidates = await listPurgeCandidates();

		expect(candidates.map((candidate) => candidate.id)).toEqual(['a', 'c']);
		expect(candidates[0].ageDays).toBe(8);
		expect(getOptionMock).toHaveBeenCalledWith('media.purge', dbMock);
	});

	it('includes a candidate at exactly the TTL boundary (frozen clock)', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-01-08T00:00:00Z'));
		try {
			dbMock.select.mockReturnValueOnce(
				selectChain([
					{
						id: 'edge',
						objectKey: 'ee/edge.jpg',
						fileName: 'edge.jpg',
						status: 'pending',
						createdAt: new Date('2026-01-01T00:00:00Z'),
						detachedAt: null,
						// Anchor = LAST event: exactly 7 days, inclusive.
						updatedAt: new Date('2026-01-01T00:00:00Z')
					}
				])
			);
			const candidates = await listPurgeCandidates();
			expect(candidates.map((candidate) => candidate.id)).toEqual(['edge']);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('purgeMedia', () => {
	const stalePending = {
		id: 'a',
		objectKey: 'aa/a.jpg',
		fileName: 'a.jpg',
		status: 'pending',
		createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
		detachedAt: null,
		// pending anchors on the LAST event.
		updatedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
	};

	it('dry-run reports candidates but deletes nothing', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([stalePending]));
		// Mention scan: posts / drafts / notes / pages (empty).
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));

		const outcome = await purgeMedia({ dryRun: true }, { storage: storageMock });

		expect(outcome.candidates.map((candidate) => candidate.id)).toEqual(['a']);
		expect(outcome.deleted).toEqual([]);
		expect(outcome.skipped).toEqual([]);
		expect(storageMock.delete).not.toHaveBeenCalled();
		expect(dbMock.delete).not.toHaveBeenCalled();
	});

	it('execution deletes the objects and the row (references re-checked)', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([stalePending]));
		// Mention scan: posts / drafts / notes / pages (empty → nothing is skipped).
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([{ id: 'a', objectKey: 'aa/a.jpg' }]));
		dbMock.$count.mockResolvedValueOnce(0).mockResolvedValueOnce(0);
		dbMock.delete.mockReturnValueOnce(deleteChain());

		const outcome = await purgeMedia({ dryRun: false }, { storage: storageMock });

		expect(outcome.deleted).toEqual(['aa/a.jpg']);
		expect(storageMock.delete.mock.calls.map((call) => call[0])).toEqual([
			'aa/a.jpg',
			'aa/a.jpg@thumb',
			'aa/a.jpg@grid',
			'aa/a.jpg@preview',
			'aa/a.jpg@full'
		]);
		expect(dbMock.delete).toHaveBeenCalledTimes(1);
	});

	it('skips candidates still mentioned by stored content (execute)', async () => {
		// The mention grammar requires a shasum-shaped key (64 hex chars).
		const sha = 'a'.repeat(64);
		const mentionedKey = `aa/${sha}.jpg`;
		dbMock.select.mockReturnValueOnce(selectChain([{ ...stalePending, objectKey: mentionedKey }]));
		// Mention scan: a draft body carries the candidate's key.
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(
			selectChain([{ id: 'd1', content: `see /i/${mentionedKey} inline` }])
		);
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));

		const outcome = await purgeMedia({ dryRun: false }, { storage: storageMock });

		expect(outcome.skipped).toEqual([{ objectKey: mentionedKey, reason: 'mentioned' }]);
		expect(outcome.deleted).toEqual([]);
		expect(storageMock.delete).not.toHaveBeenCalled();
		expect(dbMock.delete).not.toHaveBeenCalled();
	});

	it('sees a mention carried only by a page-draft payload (T13)', async () => {
		const sha = 'b'.repeat(64);
		const mentionedKey = `ab/${sha}.png`;
		dbMock.select.mockReturnValueOnce(selectChain([{ ...stalePending, objectKey: mentionedKey }]));
		// Mention scan: posts / drafts (payload-only page draft) / notes / pages.
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(
			selectChain([
				{
					id: 'd2',
					content: null,
					payload: {
						title: {},
						description: null,
						content: { en: `body /i/${mentionedKey}@full`, 'zh-cn': '正文无键' }
					}
				}
			])
		);
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));

		const outcome = await purgeMedia({ dryRun: false }, { storage: storageMock });

		expect(outcome.skipped).toEqual([{ objectKey: mentionedKey, reason: 'mentioned' }]);
		expect(outcome.deleted).toEqual([]);
		expect(storageMock.delete).not.toHaveBeenCalled();
	});
});

describe('isRegisteredKey', () => {
	it('answers by object-key lookup on the files table', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([{ id: 'file-1' }]));
		expect(await isRegisteredKey(BASE_KEY, { storage: storageMock })).toBe(true);

		dbMock.select.mockReturnValueOnce(selectChain([]));
		expect(await isRegisteredKey(BASE_KEY, { storage: storageMock })).toBe(false);

		const chain = dbMock.select.mock.results[0].value as { from: ReturnType<typeof vi.fn> };
		expect(chain.from.mock.calls[0][0]).toBe(filesTable);
	});
});

describe('round-2 anti-regression: fail-closed guards, purge reasons, dedupe fallthrough', () => {
	const stalePending = {
		id: 'a',
		objectKey: 'aa/a.jpg',
		fileName: 'a.jpg',
		status: 'pending',
		createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
		detachedAt: null,
		updatedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
	};

	it('deleteFile fails closed when the mention scan hits its row cap', async () => {
		const bulk = Array.from({ length: 2000 }, (_, index) => ({
			id: `p-${index}`,
			content: 'no keys here'
		}));
		dbMock.select.mockReturnValueOnce(selectChain(bulk)); // posts at the cap
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([{ objectKey: BASE_KEY }]));

		expect(await deleteFile('file-1', {}, { storage: storageMock })).toEqual({
			kind: 'mentioned',
			scanTruncated: true
		});
		expect(dbMock.transaction).not.toHaveBeenCalled();
		expect(storageMock.delete).not.toHaveBeenCalled();
	});

	it('deleteFile anchors the reuse check on detached_at for detached rows', async () => {
		const future = new Date(Date.now() + 60_000);
		dbMock.select.mockReturnValueOnce(
			selectChain([
				{
					id: 'file-1',
					objectKey: BASE_KEY,
					status: 'detached',
					detachedAt: future,
					updatedAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)
				}
			])
		);

		expect(
			await deleteFile(
				'file-1',
				{ requireUnusedSince: new Date(Date.now() - 60_000), skipMentionScan: true },
				{ storage: storageMock }
			)
		).toEqual({ kind: 'reused' });
		expect(storageMock.delete).not.toHaveBeenCalled();
		expect(dbMock.$count).not.toHaveBeenCalled();
	});

	it('uploadFile falls through to a fresh insert when the dedupe touch hits 0 rows', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([EXISTING_ROW]));
		// The delete-window race: the row was purged between lookup and touch.
		dbMock.update.mockReturnValueOnce({
			set: vi.fn(() => ({ where: vi.fn(() => ({ returning: vi.fn(async () => []) })) }))
		});
		processImageMock.mockResolvedValueOnce(PROCESSED);
		dbMock.insert.mockReturnValueOnce(
			insertChain([{ ...EXISTING_ROW, width: 64, height: 32, status: 'pending' }])
		);

		const result = await uploadFile(
			{ fileName: 'photo.jpg', bytes: JPEG },
			{ storage: storageMock }
		);

		expect(result.deduplicated).toBe(false);
		expect(dbMock.insert).toHaveBeenCalledTimes(1);
		expect(storageMock.put).toHaveBeenCalled();
	});

	it('purgeMedia fails closed when the mention scan is truncated — nothing is deleted', async () => {
		const bulk = Array.from({ length: 2000 }, (_, index) => ({
			id: `p-${index}`,
			content: 'no keys here'
		}));
		dbMock.select.mockReturnValueOnce(selectChain([stalePending]));
		dbMock.select.mockReturnValueOnce(selectChain(bulk));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));

		const outcome = await purgeMedia({ dryRun: false }, { storage: storageMock });

		expect(outcome.scanTruncated).toBe(true);
		expect(outcome.deleted).toEqual([]);
		expect(outcome.skipped).toEqual([{ objectKey: 'aa/a.jpg', reason: 'scan-truncated' }]);
		expect(storageMock.delete).not.toHaveBeenCalled();
		expect(dbMock.delete).not.toHaveBeenCalled();
	});

	it('purgeMedia tags a reused candidate when its anchor moved after the snapshot', async () => {
		const future = new Date(Date.now() + 60_000);
		dbMock.select.mockReturnValueOnce(selectChain([stalePending]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(
			selectChain([
				{
					id: 'a',
					objectKey: 'aa/a.jpg',
					status: 'pending',
					detachedAt: null,
					updatedAt: future
				}
			])
		);

		const outcome = await purgeMedia({ dryRun: false }, { storage: storageMock });

		expect(outcome.skipped).toEqual([{ objectKey: 'aa/a.jpg', reason: 'reused' }]);
		expect(outcome.deleted).toEqual([]);
	});

	it('purgeMedia records a candidate that vanished before the delete as gone', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([stalePending]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([])); // row lock: gone

		const outcome = await purgeMedia({ dryRun: false }, { storage: storageMock });

		expect(outcome.skipped).toEqual([{ objectKey: 'aa/a.jpg', reason: 'gone' }]);
		expect(outcome.deleted).toEqual([]);
	});

	it('audit collapses duplicate mentions to one broken link per (target, key)', async () => {
		const duplicateKey = `ab/${'d'.repeat(64)}.png`;
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		// The same key in three locales AND twice in the en body: the old
		// collect pushed four rows and the admin panel's keyed each crashed
		// on duplicates.
		dbMock.select.mockReturnValueOnce(
			selectChain([
				{
					id: 'page-1',
					content: {
						en: `a /i/${duplicateKey} b /i/${duplicateKey} c`,
						zh: `x /i/${duplicateKey} y`,
						ja: `z /i/${duplicateKey} w`
					}
				}
			])
		);
		dbMock.select.mockReturnValueOnce(selectChain([])); // known keys: none
		dbMock.select.mockReturnValueOnce(selectChain([])); // registry rows: none
		// Drift check ④: the three counters are $count calls; their subquery
		// builders still consume select slots (7 in call order) and the
		// results are never awaited.
		for (let index = 0; index < 7; index += 1) {
			dbMock.select.mockReturnValueOnce(selectChain([]));
		}
		dbMock.$count.mockResolvedValueOnce(0);
		dbMock.$count.mockResolvedValueOnce(0);
		dbMock.$count.mockResolvedValueOnce(0);
		dbMock.select.mockReturnValueOnce(selectChain([])); // purge candidates: none

		const report = await runMediaAudit({ storage: storageMock });

		expect(report.brokenLinks).toEqual([{ refType: 'page', refId: 'page-1', key: duplicateKey }]);
		expect(report.scannedSources.pages).toBe(1);
		expect(report.truncated).toBe(false);
		expect(report.referenceDrift).toEqual({
			detachedWithRefs: 0,
			attachedWithoutRefs: 0,
			orphanRefs: 0
		});
	});

	it('audit check ④ surfaces reference drift counters (3b2)', async () => {
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([]));
		dbMock.select.mockReturnValueOnce(selectChain([])); // registry rows: none
		// Drift check ④ arm pinning: the three counters are $count calls
		// (recorded tables files/files/file_references) and every subquery
		// builder still consumes a select slot - the recorded FROM sequence
		// pins the comments arm (a missing arm turns the sequence red).
		const driftFroms: string[] = [];
		for (let index = 0; index < 7; index += 1) {
			dbMock.select.mockReturnValueOnce(selectChain([], driftFroms));
		}
		const countFroms: string[] = [];
		const countFilters: unknown[] = [];
		for (const value of [2, 1, 3]) {
			dbMock.$count.mockImplementationOnce((table: unknown, filter: unknown) => {
				countFroms.push(getTableName(table as never));
				countFilters.push(filter);
				return Promise.resolve(value);
			});
		}
		dbMock.select.mockReturnValueOnce(selectChain([])); // purge candidates: none

		const report = await runMediaAudit({ storage: storageMock });

		expect(report.referenceDrift).toEqual({
			detachedWithRefs: 2,
			attachedWithoutRefs: 1,
			orphanRefs: 3
		});
		expect(countFroms).toEqual(['files', 'files', 'file_references']);
		expect(driftFroms).toEqual([
			'file_references',
			'file_references',
			'posts',
			'notes',
			'pages',
			'drafts',
			'comments'
		]);
		// Arm predicates: the recorded filters are rendered and
		// pinned, so swapping the status arms or dropping an arm's ref_type
		// (or the constraint-less belt) turns red instead of staying green.
		const render = (filter: unknown) => new PgDialect().sqlToQuery(filter as SQL);
		const filters = countFilters.map(render);
		// params[0] is the status literal; the trailing entry is the mocked
		// subquery fragment (rendered as a bound value in this harness).
		expect(filters[0].sql).toContain('"files"."status" = $1');
		expect(filters[0].params[0]).toBe('detached');
		expect(filters[1].sql).toContain('"files"."status" = $1');
		expect(filters[1].params[0]).toBe('attached');
		expect(filters[2].sql).toContain('"file_references"."ref_type" = $1');
		expect(filters[2].sql).toContain('not in (');
		// String params alternate with the mocked subquery fragments; the
		// first five literals pin the five ref_type arms.
		expect(filters[2].params.filter((param) => typeof param === 'string').slice(0, 5)).toEqual([
			'post',
			'note',
			'page',
			'draft',
			'comment'
		]);
	});
});

describe('deletion contract (W7.4/W7.5)', () => {
	it('refuses a purge while the maintenance window is open (copying or copied)', async () => {
		for (const state of ['copying', 'copied']) {
			getOptionMock.mockImplementation(async (key: string) => {
				if (key === 'storage.migration') return { state };
				if (key === 'media.purge') return { pendingDays: 7, detachedDays: 30 };
				if (key === 'storage.active') return { config: { deleteMode: 'hard' } };
				return undefined;
			});

			const outcome = await purgeMedia(
				{ dryRun: false },
				{ storage: storageMock as never, db: dbMock as never }
			);

			expect(outcome, state).toMatchObject({ blocked: 'migration', deleted: [], candidates: [] });
		}
		expect(storageMock.delete).not.toHaveBeenCalled();
	});
	it('freezes uploads for both maintenance states (copying and copied)', async () => {
		for (const state of ['copying', 'copied']) {
			getOptionMock.mockImplementation(async (key: string) => {
				if (key === 'storage.migration') return { state };
				if (key === 'media.purge') return { pendingDays: 7, detachedDays: 30 };
				if (key === 'storage.active') return { config: { deleteMode: 'hard' } };
				return undefined;
			});
			storageMock.put.mockClear();
			await expect(
				uploadFile(
					{
						fileName: 'x.png',
						bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
					},
					{ storage: storageMock as never, db: dbMock as never }
				),
				state
			).rejects.toMatchObject({ code: 'migration' });
			expect(storageMock.put, state).not.toHaveBeenCalled();
		}
	});

	it('fails closed when the bucket capabilities cannot be read', async () => {
		storageMock.bucketCapabilities.mockResolvedValue({
			versioning: 'unknown',
			objectLock: null
		});

		const outcome = await purgeMedia(
			{ dryRun: true },
			{ storage: storageMock as never, db: dbMock as never }
		);

		expect(outcome).toMatchObject({ blocked: 'capability' });
	});

	it('refuses a versioned bucket unless logical delete is chosen', async () => {
		storageMock.bucketCapabilities.mockResolvedValue({
			versioning: 'enabled',
			objectLock: false
		});

		const refusal = await purgeMedia(
			{ dryRun: false },
			{ storage: storageMock as never, db: dbMock as never }
		);
		expect(refusal).toMatchObject({ blocked: 'versioning' });
		expect(storageMock.delete).not.toHaveBeenCalled();

		getOptionMock.mockImplementation(async (key: string) => {
			if (key === 'storage.migration') return { state: 'idle' };
			if (key === 'storage.active') return { config: { deleteMode: 'logical' } };
			if (key === 'media.purge') return { pendingDays: 7, detachedDays: 30 };
			return undefined;
		});
		// Nothing is a candidate in this fixture, so the run proves the policy
		// gate opened (no refusal) rather than performing a delete.
		const logical = await purgeMedia(
			{ dryRun: true },
			{ storage: storageMock as never, db: dbMock as never }
		);
		expect(logical).toMatchObject({ blocked: null, logical: true });
	});

	it('blocks deleteFile with a typed reason instead of guessing', async () => {
		storageMock.bucketCapabilities.mockResolvedValue({
			versioning: 'enabled',
			objectLock: false
		});

		const versioned = await deleteFile(
			'file-1',
			{},
			{ storage: storageMock as never, db: dbMock as never }
		);
		expect(versioned).toEqual({ kind: 'blocked', reason: 'versioning' });

		storageMock.bucketCapabilities.mockResolvedValue({ versioning: 'unknown', objectLock: null });
		const unknown = await deleteFile(
			'file-1',
			{},
			{ storage: storageMock as never, db: dbMock as never }
		);
		expect(unknown).toEqual({ kind: 'blocked', reason: 'capability' });

		expect(storageMock.delete).not.toHaveBeenCalled();
	});

	it('accepts an explicit policy so a purge run probes once', async () => {
		const policy = {
			deleteMode: 'logical' as const,
			versioning: 'enabled' as const,
			objectLock: false
		};
		const outcome = await purgeMedia(
			{ dryRun: true },
			{ storage: storageMock as never, db: dbMock as never, policy }
		);
		expect(outcome).toMatchObject({ blocked: null, logical: true });
		// The policy was injected: the run performed no capability read at all.
		expect(storageMock.bucketCapabilities).not.toHaveBeenCalled();
	});
});

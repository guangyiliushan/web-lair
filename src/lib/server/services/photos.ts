import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { fileReferences, slugTrackers } from '$lib/server/db/system';
import { files, photoTags, photos, tags, type LocalizedText } from '$lib/server/db/content';
import type { FileAiOrigin, FileProvenance } from '$lib/server/db/content/file.schema';
import { getOption } from '$lib/server/config/options-registry';
import { pgErrorCode } from '$lib/server/db/pg-error';
import { extractPhotoMetadata } from '$lib/server/media/exif';
import {
	extractMakerNotes,
	mergeMakerNotes,
	tempExtForMime
} from '$lib/server/media/exif-makernotes';
import { tagSlug, titleSlug, isValidTagName } from '$lib/utils/slug';
import { deleteFile } from './files';
import type { PhotoViewerSource } from '$lib/components/photos/photo-tile';
import type { ObjectStoragePort } from '$lib/server/storage/port';

/**
 * Photos domain service: gallery CRUD, slug handling
 * with the single-hop 301 tracker contract, the content-reference guard of
 * the files boundary, and the public read surface. The reference-guarded
 * `deleteFile` counterpart lives in `./files` — photo removal never deletes
 * the underlying blob unless the file itself is unreferenced
 * ("no silent deletion").
 */

export type PhotosDb = Pick<
	typeof import('$lib/server/db').db,
	'select' | 'selectDistinct' | 'insert' | 'update' | 'delete' | '$count' | 'transaction'
>;

export interface PhotosDeps {
	storage?: ObjectStoragePort;
	db?: PhotosDb;
}

async function resolveDeps(
	deps: PhotosDeps
): Promise<{ storage: ObjectStoragePort; database: PhotosDb }> {
	const storage = deps.storage ?? (await (await import('$lib/server/storage')).getStorage());
	const database = deps.db ?? (await import('$lib/server/db')).db;
	return { storage, database };
}

export const PHOTO_LIST_LIMIT = 200;
export const PHOTO_PAGE_DEFAULT = 24;
export const PHOTO_PAGE_MAX = 200;

const REF_COUNT_SQL = sql<number>`(select count(*)::int from ${fileReferences} where ${fileReferences.fileId} = ${photos.fileId})`;
const SORT_EXPR = sql`coalesce(${photos.takenAt}, ${photos.createdAt})`;
/**
 * Keyset ORDER/comparison key at MILLISECOND precision:
 * `taken_at`/`created_at` cross into JS as ms-truncated Dates, so row-derived
 * cursors are ms-exact. Comparing a ms cursor against the raw microsecond
 * value used to drop every row whose sort value sat in `(floor_ms, value]`
 * (page 2+ silently lost same-millisecond rows — a bulk transaction shares
 * one `created_at` — and a row could become its own `newer` neighbour).
 * Truncating the DB side to the cursor's own precision makes each comparison
 * exact and deterministic; ties fall to the id, as before.
 */
const SORT_KEY = sql`date_trunc('milliseconds', ${SORT_EXPR})`;

/** Slug base from a file name: extension off, CJK kept (titleSlug rules). */
export function photoSlugBase(fileName: string): string {
	return titleSlug(fileName.replace(/\.[A-Za-z0-9]+$/, ''));
}

/** drizzle numeric columns take strings; round-trip through Number. */
function numeric(value: number | null): string | null {
	return value === null ? null : String(value);
}

function emptyToNull(value: LocalizedText | null | undefined): LocalizedText | null {
	if (!value) return null;
	return Object.keys(value).length > 0 ? value : null;
}

async function readStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		total += value.byteLength;
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

async function uniquePhotoSlug(database: PhotosDb, base: string): Promise<string> {
	const candidates = [base, ...Array.from({ length: 19 }, (_, index) => `${base}-${index + 2}`)];
	const rows = await database
		.select({ slug: photos.slug })
		.from(photos)
		.where(inArray(photos.slug, candidates));
	const taken = new Set(rows.map((row) => row.slug));
	const free = candidates.find((candidate) => !taken.has(candidate));
	if (free) return free;
	return `${base}-${Date.now().toString(36)}`;
}

/** Attach tag names (create-on-demand by slug; first-writer-wins like tags). */
async function attachTags(database: PhotosDb, photoId: string, names: string[]): Promise<void> {
	const cleaned = [
		...new Set(names.map((name) => name.trim()).filter((name) => name !== ''))
	].slice(0, 30);
	// Tags are ASCII-only; the DB
	// CHECK is the final gate, this keeps a photo import from failing whole.
	const accepted = cleaned.filter((name) => isValidTagName(name));
	const rejected = cleaned.filter((name) => !isValidTagName(name));
	if (rejected.length > 0) {
		console.warn(`[media] skipped non-English tags: ${rejected.join(', ')}`);
	}
	if (accepted.length === 0) return;
	const tagIds: string[] = [];
	for (const name of accepted) {
		const slug = tagSlug(name);
		if (!slug) continue;
		const [existing] = await database
			.select({ id: tags.id })
			.from(tags)
			.where(eq(tags.slug, slug))
			.limit(1);
		if (existing) {
			tagIds.push(existing.id);
			continue;
		}
		await database.insert(tags).values({ slug, name }).onConflictDoNothing({ target: tags.slug });
		const [row] = await database
			.select({ id: tags.id })
			.from(tags)
			.where(eq(tags.slug, slug))
			.limit(1);
		if (row) tagIds.push(row.id);
	}
	if (tagIds.length > 0) {
		await database
			.insert(photoTags)
			.values(tagIds.map((tagId) => ({ photoId, tagId })))
			.onConflictDoNothing();
	}
}

export type CreatePhotoResult =
	| { kind: 'ok'; id: string; slug: string }
	| { kind: 'not-found' }
	| { kind: 'not-image' }
	| { kind: 'already-in-gallery'; photoId: string }
	| { kind: 'source-missing' };

/**
 * A loser (or a re-run) must still land its INTENT on the winner's row:
 * missing tags are merged, an absent title is filled — never overwritten
 * (the CLI's directory→tag guarantee used to silently die
 * whenever the photo already existed).
 */
async function backfillWinner(
	database: PhotosDb,
	winnerId: string,
	winnerTitle: LocalizedText | null,
	options: CreatePhotoOptions
): Promise<void> {
	if (options.tags && options.tags.length > 0) {
		await attachTags(database, winnerId, options.tags);
	}
	const title = emptyToNull(options.title);
	if (title && winnerTitle === null) {
		await database.update(photos).set({ title }).where(eq(photos.id, winnerId));
	}
}

export interface CreatePhotoOptions {
	title?: LocalizedText | null;
	/** Tag names, created on demand. */
	tags?: string[];
}

/** Add a registry file to the gallery (`files` row → `photos` row). */
export async function createPhotoFromFile(
	fileId: string,
	options: CreatePhotoOptions = {},
	deps: PhotosDeps = {}
): Promise<CreatePhotoResult> {
	const { storage, database } = await resolveDeps(deps);
	const [file] = await database
		.select({
			id: files.id,
			objectKey: files.objectKey,
			fileName: files.fileName,
			mimeType: files.mimeType
		})
		.from(files)
		.where(eq(files.id, fileId))
		.limit(1);
	if (!file) return { kind: 'not-found' };
	if (!file.mimeType.startsWith('image/')) return { kind: 'not-image' };

	const [existing] = await database
		.select({ id: photos.id, title: photos.title })
		.from(photos)
		.where(eq(photos.fileId, fileId))
		.limit(1);
	if (existing) {
		await backfillWinner(database, existing.id, existing.title, options);
		return { kind: 'already-in-gallery', photoId: existing.id };
	}

	const object = await storage.get(file.objectKey);
	if (!object) return { kind: 'source-missing' };
	const bytes = await readStream(object.body);
	const timeZone = await getOption('site.timezone', database);
	const meta = await extractPhotoMetadata(bytes, { timeZone });
	// Brand maker notes (multi-brand batch): one ExifTool pass per ingest;
	// failures degrade to null and never block the photo (observability is
	// a structured warn inside the module).
	const makerNotes = await extractMakerNotes(bytes, {
		ext: tempExtForMime(file.mimeType)
	});

	const base = photoSlugBase(file.fileName) || `photo-${fileId.slice(0, 8)}`;
	const slug = await uniquePhotoSlug(database, base);
	const title = emptyToNull(options.title);

	let row: { id: string; slug: string } | undefined;
	let lastError: unknown;
	for (let attempt = 0; attempt < 2 && row === undefined; attempt += 1) {
		// Attempt 1 uses the computed unique slug; a slug-only collision
		// (concurrent same-base files — the check-then-insert has no lock)
		// retries ONCE with an entropy suffix instead of surfacing a raw
		// 23505 to callers that never classified it.
		const attemptSlug = attempt === 0 ? slug : `${base}-${Date.now().toString(36)}`;
		try {
			row = await database.transaction(async (tx) => {
				const [created] = await tx
					.insert(photos)
					.values({
						fileId,
						slug: attemptSlug,
						title,
						takenAt: meta.takenAt,
						cameraMake: meta.cameraMake,
						cameraModel: meta.cameraModel,
						lensModel: meta.lensModel,
						fNumber: numeric(meta.fNumber),
						focalLengthMm: numeric(meta.focalLengthMm),
						exposureTimeS: numeric(meta.exposureTimeS),
						iso: meta.iso,
						latitude: numeric(meta.latitude),
						longitude: numeric(meta.longitude),
						altitudeM: numeric(meta.altitudeM),
						exif: mergeMakerNotes(meta.exif, makerNotes)
					})
					.returning({ id: photos.id, slug: photos.slug });
				if (options.tags && options.tags.length > 0) {
					await attachTags(tx, created!.id, options.tags);
				}
				return created!;
			});
		} catch (caught) {
			lastError = caught;
			const code = pgErrorCode(caught);
			// The file row can vanish between the lookup above and the insert
			// (concurrent deleteFile); the FK answers 23503 — the same caller
			// outcome as a missing file (the writer contract, symmetric).
			if (code === '23503') return { kind: 'not-found' };
			if (code === '23505') {
				// Idempotency under concurrency: the same
				// file handed to this service twice at once — `photos.file_id`
				// is unique, one side loses and re-reads the winner's row
				// (with the loser's tags/title intent backfilled).
				const [winner] = await database
					.select({ id: photos.id, title: photos.title })
					.from(photos)
					.where(eq(photos.fileId, fileId))
					.limit(1);
				if (winner) {
					await backfillWinner(database, winner.id, winner.title, options);
					return { kind: 'already-in-gallery', photoId: winner.id };
				}
				if (attempt === 0) continue; // slug collision → one retry
			}
			throw caught;
		}
	}
	if (!row) throw lastError ?? new Error('photo insert failed');
	return { kind: 'ok', id: row.id, slug: row.slug };
}

export type UpdatePhotoResult =
	{ kind: 'ok' } | { kind: 'not-found' } | { kind: 'slug-invalid' } | { kind: 'slug-taken' };

export interface PhotoPatch {
	title?: LocalizedText | null;
	description?: LocalizedText | null;
	slug?: string;
	takenAt?: Date | null;
	isVisible?: boolean;
	/** When present, the tag set is REPLACED by these names. */
	tags?: string[];
}

class PhotoGoneError extends Error {}

/**
 * Metadata edit. Slug changes write a `slug_trackers` row
 * (type `photo`) inside the same transaction — photos are language
 * agnostic, so trackers use the default lang ('en') on both the write side
 * here and the read side in the route resolver.
 */
export async function updatePhoto(
	photoId: string,
	patch: PhotoPatch,
	deps: PhotosDeps = {}
): Promise<UpdatePhotoResult> {
	const { database } = await resolveDeps(deps);

	let nextSlug: string | undefined;
	if (patch.slug !== undefined) {
		const normalized = titleSlug(patch.slug);
		if (!normalized) return { kind: 'slug-invalid' };
		nextSlug = normalized;
	}

	try {
		await database.transaction(async (tx) => {
			// Lock the row for the whole edit: concurrent
			// renames used to read the OLD slug from parallel snapshots and
			// write trackers from both, losing a hop (/old → 404 instead of
			// a single 301). The lock serializes slug accounting; a missing
			// row surfaces here for patches of ANY shape (including
			// tags-only, where the update used to be skipped entirely).
			const [locked] = await tx
				.select({ id: photos.id, slug: photos.slug })
				.from(photos)
				.where(eq(photos.id, photoId))
				.limit(1)
				.for('update');
			if (!locked) throw new PhotoGoneError();

			const set: Record<string, unknown> = {};
			if (patch.title !== undefined) set.title = emptyToNull(patch.title);
			if (patch.description !== undefined) set.description = emptyToNull(patch.description);
			if (patch.takenAt !== undefined) set.takenAt = patch.takenAt;
			if (patch.isVisible !== undefined) set.isVisible = patch.isVisible;
			if (nextSlug !== undefined) set.slug = nextSlug;

			if (Object.keys(set).length > 0) {
				const updated = await tx
					.update(photos)
					.set(set)
					.where(eq(photos.id, photoId))
					.returning({ id: photos.id });
				if (updated.length === 0) throw new PhotoGoneError();
			}
			if (nextSlug !== undefined && nextSlug !== locked.slug) {
				await tx.insert(slugTrackers).values({
					slug: locked.slug,
					type: 'photo',
					lang: 'en',
					targetId: photoId
				});
			}
			if (patch.tags !== undefined) {
				await tx.delete(photoTags).where(eq(photoTags.photoId, photoId));
				await attachTags(tx, photoId, patch.tags);
			}
		});
	} catch (caught) {
		if (caught instanceof PhotoGoneError) return { kind: 'not-found' };
		if (pgErrorCode(caught) === '23505') return { kind: 'slug-taken' };
		throw caught;
	}
	return { kind: 'ok' };
}

export type RemovePhotoResult =
	| { kind: 'ok'; fileDeleted: boolean; fileBlocked: boolean; fileDeleteFailed?: boolean }
	| { kind: 'not-found' };

/**
 * Gallery removal: the photo row always goes; the blob only when the
 * caller asks AND the file passes its own reference guard (photos-linked
 * files are never auto-deleted — the guard is re-run, not assumed).
 */
export async function removePhoto(
	photoId: string,
	options: { removeFile?: boolean } = {},
	deps: PhotosDeps = {}
): Promise<RemovePhotoResult> {
	const { storage, database } = await resolveDeps(deps);
	// The row lock comes FIRST: a concurrent rename locks
	// the same photo row, so the rename/delete interleaving can no longer
	// slip a fresh tracker in after this transaction's tracker sweep.
	const current = await database.transaction(async (tx) => {
		const [row] = await tx
			.select({ id: photos.id, fileId: photos.fileId })
			.from(photos)
			.where(eq(photos.id, photoId))
			.limit(1)
			.for('update');
		if (!row) return null;
		await tx
			.delete(slugTrackers)
			.where(and(eq(slugTrackers.type, 'photo'), eq(slugTrackers.targetId, photoId)));
		await tx.delete(photos).where(eq(photos.id, photoId));
		return row;
	});
	if (!current) return { kind: 'not-found' };

	let fileDeleted = false;
	let fileBlocked = false;
	let fileDeleteFailed = false;
	if (options.removeFile) {
		try {
			const result = await deleteFile(current.fileId, {}, { storage, db: database });
			fileDeleted = result.kind === 'ok';
			// `mentioned` = the transition guard (content still references it);
			// `blocked` = the bucket cannot hard-delete in this mode.
			fileBlocked =
				result.kind === 'referenced' || result.kind === 'mentioned' || result.kind === 'blocked';
		} catch (error) {
			// The photo is already gone; a storage outage must not look like a
			// full failure (the old 500 hid the partial state).
			// The cause is logged so the swallowed failure stays observable
			console.warn('[photos] file delete failed after the row removal', {
				fileId: current.fileId,
				error: error instanceof Error ? error.name : typeof error
			});
			fileDeleteFailed = true;
		}
	}
	return {
		kind: 'ok',
		fileDeleted,
		fileBlocked,
		...(fileDeleteFailed ? { fileDeleteFailed } : {})
	};
}

/** Append tag names to an existing photo (batch op). */
export async function addPhotoTags(
	photoId: string,
	names: string[],
	deps: PhotosDeps = {}
): Promise<void> {
	const { database } = await resolveDeps(deps);
	await attachTags(database, photoId, names);
}

export interface PhotoListFilters {
	visibility?: boolean;
	hasLocation?: boolean;
	tagId?: string;
	since?: Date;
	slugKeyword?: string;
}

export interface TagChip {
	id: string;
	name: string;
	slug: string;
	/** Public facet count; omitted on admin tag-option reads. */
	count?: number;
}

export interface AdminPhotoRow {
	id: string;
	slug: string;
	title: LocalizedText | null;
	description: LocalizedText | null;
	takenAt: Date | null;
	isVisible: boolean;
	createdAt: Date;
	fileId: string;
	objectKey: string;
	fileName: string;
	mimeType: string;
	byteSize: number;
	width: number | null;
	height: number | null;
	thumbhash: string | null;
	palette: unknown;
	provenance: FileProvenance | null;
	refCount: number;
	latitude: string | null;
	longitude: string | null;
	tags: TagChip[];
}

export async function listAdminPhotos(
	filters: PhotoListFilters = {},
	deps: PhotosDeps = {}
): Promise<AdminPhotoRow[]> {
	const { database } = await resolveDeps(deps);
	const conditions = [];
	if (filters.visibility !== undefined) conditions.push(eq(photos.isVisible, filters.visibility));
	if (filters.hasLocation) {
		conditions.push(and(isNotNull(photos.latitude), isNotNull(photos.longitude)));
	}
	if (filters.tagId) {
		conditions.push(
			sql`exists (select 1 from ${photoTags} where ${photoTags.photoId} = ${photos.id} and ${photoTags.tagId} = ${filters.tagId})`
		);
	}
	if (filters.since && !Number.isNaN(filters.since.getTime())) {
		conditions.push(sql`${photos.createdAt} >= ${filters.since}`);
	}
	const keyword = filters.slugKeyword?.trim();
	if (keyword) {
		const pattern = `%${keyword.replace(/[\\%_]/g, '\\$&')}%`;
		conditions.push(sql`${photos.slug} ilike ${pattern} escape '\\'`);
	}

	const rows = await database
		.select({
			id: photos.id,
			slug: photos.slug,
			title: photos.title,
			description: photos.description,
			takenAt: photos.takenAt,
			isVisible: photos.isVisible,
			createdAt: photos.createdAt,
			fileId: photos.fileId,
			objectKey: files.objectKey,
			fileName: files.fileName,
			mimeType: files.mimeType,
			byteSize: files.byteSize,
			width: files.width,
			height: files.height,
			thumbhash: files.thumbhash,
			palette: files.palette,
			provenance: files.provenance,
			refCount: REF_COUNT_SQL,
			latitude: photos.latitude,
			longitude: photos.longitude
		})
		.from(photos)
		.innerJoin(files, eq(photos.fileId, files.id))
		.where(conditions.length > 0 ? and(...conditions) : undefined)
		.orderBy(desc(SORT_KEY), desc(photos.id))
		.limit(PHOTO_LIST_LIMIT);

	const ids = rows.map((row) => row.id);
	const tagRows =
		ids.length > 0
			? await database
					.select({
						photoId: photoTags.photoId,
						id: tags.id,
						name: tags.name,
						slug: tags.slug
					})
					.from(photoTags)
					.innerJoin(tags, eq(photoTags.tagId, tags.id))
					.where(inArray(photoTags.photoId, ids))
			: [];
	const byPhoto = new Map<string, TagChip[]>();
	for (const row of tagRows) {
		const list = byPhoto.get(row.photoId) ?? [];
		list.push({ id: row.id, name: row.name, slug: row.slug });
		byPhoto.set(row.photoId, list);
	}
	return rows.map((row) => ({
		...row,
		provenance: row.provenance ?? null,
		tags: byPhoto.get(row.id) ?? []
	}));
}

/** Tag options for the admin filter bar and the batch tag op. */
export async function listTagOptions(deps: PhotosDeps = {}): Promise<TagChip[]> {
	const { database } = await resolveDeps(deps);
	return database
		.select({ id: tags.id, name: tags.name, slug: tags.slug })
		.from(tags)
		.orderBy(tags.name)
		.limit(300);
}

// Public read surface — visibility is `is_visible` only; hidden rows
// 404 on the public face, and the tracker redirect never bypasses this.

export interface PublicPhotoDetail {
	id: string;
	slug: string;
	title: LocalizedText | null;
	description: LocalizedText | null;
	takenAt: Date | null;
	createdAt: Date;
	cameraMake: string | null;
	cameraModel: string | null;
	lensModel: string | null;
	fNumber: string | null;
	focalLengthMm: string | null;
	exposureTimeS: string | null;
	iso: number | null;
	latitude: string | null;
	longitude: string | null;
	altitudeM: string | null;
	objectKey: string;
	fileName: string;
	mimeType: string;
	byteSize: number;
	width: number | null;
	height: number | null;
	thumbhash: string | null;
	palette: unknown;
	tags: TagChip[];
	/** Declared AI origin, when the asset metadata carries one. */
	aiOrigin?: FileAiOrigin | null;
}

const DETAIL_FIELDS = {
	id: photos.id,
	slug: photos.slug,
	title: photos.title,
	description: photos.description,
	takenAt: photos.takenAt,
	createdAt: photos.createdAt,
	cameraMake: photos.cameraMake,
	cameraModel: photos.cameraModel,
	lensModel: photos.lensModel,
	fNumber: photos.fNumber,
	focalLengthMm: photos.focalLengthMm,
	exposureTimeS: photos.exposureTimeS,
	iso: photos.iso,
	latitude: photos.latitude,
	longitude: photos.longitude,
	altitudeM: photos.altitudeM,
	objectKey: files.objectKey,
	fileName: files.fileName,
	mimeType: files.mimeType,
	byteSize: files.byteSize,
	width: files.width,
	height: files.height,
	thumbhash: files.thumbhash,
	palette: files.palette,
	provenance: files.provenance
} as const;

/**
 * Public coordinate hygiene. ONE rounding rule for every public
 * consumer — the detail service, the feed route and the map route used to
 * re-implement it; new consumers must call these.
 */
export function fuzzCoordinate(value: string | number | null): string | null {
	if (value === null) return null;
	const numeric = Number(value);
	return Number.isFinite(numeric) ? numeric.toFixed(2) : null;
}

/** Whole-metre altitude for public payloads (same rule as coordinates). */
export function roundPublicAltitude(value: string | number | null): string | null {
	if (value === null) return null;
	const numeric = Number(value);
	return Number.isFinite(numeric) ? String(Math.round(numeric)) : null;
}

async function loadVisibleDetail(
	where: ReturnType<typeof eq>,
	deps: PhotosDeps
): Promise<PublicPhotoDetail | null> {
	const { database } = await resolveDeps(deps);
	const [row] = await database
		.select(DETAIL_FIELDS)
		.from(photos)
		.innerJoin(files, eq(photos.fileId, files.id))
		.where(and(eq(photos.isVisible, true), where))
		.limit(1);
	if (!row) return null;
	const tagRows = await database
		.select({ id: tags.id, name: tags.name, slug: tags.slug })
		.from(photoTags)
		.innerJoin(tags, eq(photoTags.tagId, tags.id))
		.where(eq(photoTags.photoId, row.id))
		.orderBy(tags.name);
	// Public payload hygiene: full-precision
	// coordinates and the whole `exif` blob (which carries GPS keys) used to
	// ride the SSR/hydration payload of the detail page. Coordinates fuzz to
	// 2dp (~1km, same rule as list/map); altitude rounds to whole metres;
	// `exif` is not part of the public face at all. Only the declared AI
	// origin crosses the boundary — the rest of provenance is internal.
	const { provenance, ...publicRow } = row;
	return {
		...publicRow,
		aiOrigin: provenance?.aiOrigin ?? null,
		latitude: fuzzCoordinate(row.latitude),
		longitude: fuzzCoordinate(row.longitude),
		altitudeM: roundPublicAltitude(row.altitudeM),
		tags: tagRows
	};
}

export function getVisiblePhotoBySlug(
	slug: string,
	deps: PhotosDeps = {}
): Promise<PublicPhotoDetail | null> {
	return loadVisibleDetail(eq(photos.slug, slug), deps);
}

export function getVisiblePhotoById(
	id: string,
	deps: PhotosDeps = {}
): Promise<PublicPhotoDetail | null> {
	return loadVisibleDetail(eq(photos.id, id), deps);
}

/**
 * Fields the overlay viewer needs to render a photo without a second page
 * load: the tile surface plus the registry byte size for the
 * loading policy. Deliberately a subset of the detail payload - the overlay
 * never reads EXIF.
 */
const PUBLIC_VIEWER_FIELDS = {
	id: photos.id,
	slug: photos.slug,
	title: photos.title,
	description: photos.description,
	objectKey: files.objectKey,
	fileName: files.fileName,
	mimeType: files.mimeType,
	width: files.width,
	height: files.height,
	thumbhash: files.thumbhash,
	byteSize: files.byteSize
} as const;

/** Single source with the client viewer surface; the return annotations below
 * are the compile-time weld (a dropped projection field fails `pnpm check`). */
export type PublicViewerPhoto = PhotoViewerSource;

/** 1-based feed position for the "i / N" counter (newest first). */
interface PhotoFeedPosition {
	index: number;
	total: number;
}

/**
 * Adjacent visible rows around the cursor plus the feed position. The
 * neighbours now carry the viewer field set so the overlay can open and
 * cycle with zero round-trips for ±1; the API endpoint composes the same
 * call for the lazy fetches past ±1.
 */
export async function listPhotoNeighbors(
	current: { sortAt: Date; id: string },
	deps: PhotosDeps = {}
): Promise<{
	newer: PublicViewerPhoto | null;
	older: PublicViewerPhoto | null;
	position: PhotoFeedPosition;
}> {
	const { database } = await resolveDeps(deps);
	const sortAt = current.sortAt.toISOString();
	const cursor = sql`(${SORT_KEY}, ${photos.id})`;
	const [newerRows, olderRows, newerCountRows, totalCountRows] = await Promise.all([
		database
			.select(PUBLIC_VIEWER_FIELDS)
			.from(photos)
			.innerJoin(files, eq(photos.fileId, files.id))
			.where(
				and(
					eq(photos.isVisible, true),
					sql`${cursor} > (${sortAt}::timestamptz, ${current.id}::uuid)`
				)
			)
			.orderBy(sql`${SORT_KEY} asc, ${photos.id} asc`)
			.limit(1),
		database
			.select(PUBLIC_VIEWER_FIELDS)
			.from(photos)
			.innerJoin(files, eq(photos.fileId, files.id))
			.where(
				and(
					eq(photos.isVisible, true),
					sql`${cursor} < (${sortAt}::timestamptz, ${current.id}::uuid)`
				)
			)
			.orderBy(sql`${SORT_KEY} desc, ${photos.id} desc`)
			.limit(1),
		database
			.select({ count: sql<number>`count(*)::int` })
			.from(photos)
			.where(
				and(
					eq(photos.isVisible, true),
					sql`${cursor} > (${sortAt}::timestamptz, ${current.id}::uuid)`
				)
			),
		database
			.select({ count: sql<number>`count(*)::int` })
			.from(photos)
			.where(eq(photos.isVisible, true))
	]);
	return {
		newer: newerRows[0] ?? null,
		older: olderRows[0] ?? null,
		position: {
			index: (newerCountRows[0]?.count ?? 0) + 1,
			total: totalCountRows[0]?.count ?? 0
		}
	};
}

/**
 * Filmstrip window around the current viewer photo (newest → oldest). The
 * current detail row is passed in (it is a structural superset of the viewer
 * payload), so the strip costs four bounded queries and no extra detail read.
 */
export async function listPhotoStrip(
	current: { sortAt: Date; id: string },
	currentPhoto: PublicViewerPhoto,
	radius = 12,
	deps: PhotosDeps = {}
): Promise<{ strip: PublicViewerPhoto[]; position: PhotoFeedPosition }> {
	const { database } = await resolveDeps(deps);
	const sortAt = current.sortAt.toISOString();
	const cursor = sql`(${SORT_KEY}, ${photos.id})`;
	const window = Math.min(Math.max(1, Math.trunc(radius)), 24);
	const [newerRows, olderRows, newerCountRows, totalCountRows] = await Promise.all([
		database
			.select(PUBLIC_VIEWER_FIELDS)
			.from(photos)
			.innerJoin(files, eq(photos.fileId, files.id))
			.where(
				and(
					eq(photos.isVisible, true),
					sql`${cursor} > (${sortAt}::timestamptz, ${current.id}::uuid)`
				)
			)
			.orderBy(sql`${SORT_KEY} asc, ${photos.id} asc`)
			.limit(window),
		database
			.select(PUBLIC_VIEWER_FIELDS)
			.from(photos)
			.innerJoin(files, eq(photos.fileId, files.id))
			.where(
				and(
					eq(photos.isVisible, true),
					sql`${cursor} < (${sortAt}::timestamptz, ${current.id}::uuid)`
				)
			)
			.orderBy(sql`${SORT_KEY} desc, ${photos.id} desc`)
			.limit(window),
		database
			.select({ count: sql<number>`count(*)::int` })
			.from(photos)
			.where(
				and(
					eq(photos.isVisible, true),
					sql`${cursor} > (${sortAt}::timestamptz, ${current.id}::uuid)`
				)
			),
		database
			.select({ count: sql<number>`count(*)::int` })
			.from(photos)
			.where(eq(photos.isVisible, true))
	]);
	return {
		strip: [...newerRows.reverse(), currentPhoto, ...olderRows],
		position: {
			index: (newerCountRows[0]?.count ?? 0) + 1,
			total: totalCountRows[0]?.count ?? 0
		}
	};
}

export interface PublicPhotoFilters {
	years?: number[];
	cameraModels?: string[];
	lensModels?: string[];
	tagIds?: string[];
	tagMode?: 'any' | 'all';
	/** Free-text search over localized title/description and file/camera names. */
	query?: string;
	/** Map view: only rows carrying both coordinates. */
	hasLocation?: boolean;
}

export interface PublicPhotoCursor {
	/** ISO instant of `coalesce(taken_at, created_at)` of the last item. */
	sortAt: string;
	id: string;
}

const PUBLIC_LIST_FIELDS = {
	id: photos.id,
	slug: photos.slug,
	title: photos.title,
	description: photos.description,
	takenAt: photos.takenAt,
	createdAt: photos.createdAt,
	cameraMake: photos.cameraMake,
	cameraModel: photos.cameraModel,
	lensModel: photos.lensModel,
	fNumber: photos.fNumber,
	focalLengthMm: photos.focalLengthMm,
	exposureTimeS: photos.exposureTimeS,
	iso: photos.iso,
	latitude: photos.latitude,
	longitude: photos.longitude,
	objectKey: files.objectKey,
	fileName: files.fileName,
	mimeType: files.mimeType,
	byteSize: files.byteSize,
	width: files.width,
	height: files.height,
	thumbhash: files.thumbhash,
	palette: files.palette
} as const;

export type PublicPhotoItem = {
	[K in keyof typeof PUBLIC_LIST_FIELDS]: K extends
		'id' | 'slug' | 'objectKey' | 'fileName' | 'mimeType'
		? string
		: K extends 'width' | 'height' | 'iso'
			? number | null
			: K extends 'byteSize'
				? number
				: K extends 'thumbhash'
					? string | null
					: K extends 'title' | 'description'
						? LocalizedText | null
						: K extends 'takenAt'
							? Date | null
							: K extends 'createdAt'
								? Date
								: K extends 'latitude' | 'longitude'
									? string | null
									: K extends
												| 'cameraMake'
												| 'cameraModel'
												| 'lensModel'
												| 'fNumber'
												| 'focalLengthMm'
												| 'exposureTimeS'
										? string | null
										: unknown;
};

function publicPhotoConditions(filters: PublicPhotoFilters) {
	const conditions = [eq(photos.isVisible, true)];
	if (filters.years?.length) {
		const years = sql.join(
			filters.years.map((year) => sql`${year}`),
			sql`, `
		);
		conditions.push(sql`extract(year from ${SORT_EXPR}) in (${years})`);
	}
	if (filters.cameraModels?.length) {
		conditions.push(inArray(photos.cameraModel, filters.cameraModels));
	}
	if (filters.lensModels?.length) {
		conditions.push(inArray(photos.lensModel, filters.lensModels));
	}
	if (filters.hasLocation) {
		// `and()` of two defined predicates cannot be undefined; this array is
		// typed SQL<> because it was seeded with the visibility equality.
		conditions.push(and(isNotNull(photos.latitude), isNotNull(photos.longitude))!);
	}
	if (filters.tagIds?.length) {
		const tagIds = filters.tagIds;
		if (filters.tagMode === 'all') {
			conditions.push(
				sql`(select count(distinct ${photoTags.tagId}) from ${photoTags} where ${photoTags.photoId} = ${photos.id} and ${inArray(photoTags.tagId, tagIds)}) = ${tagIds.length}`
			);
		} else {
			conditions.push(
				sql`exists (select 1 from ${photoTags} where ${photoTags.photoId} = ${photos.id} and ${inArray(photoTags.tagId, tagIds)})`
			);
		}
	}
	const query = filters.query?.trim();
	if (query) {
		const pattern = `%${query}%`;
		conditions.push(
			sql`(${photos.title}::text ilike ${pattern} or ${photos.description}::text ilike ${pattern} or ${files.fileName} ilike ${pattern} or coalesce(${photos.cameraModel}, '') ilike ${pattern} or coalesce(${photos.lensModel}, '') ilike ${pattern})`
		);
	}
	return conditions;
}

export async function listPublicPhotos(
	filters: PublicPhotoFilters = {},
	cursor: PublicPhotoCursor | null = null,
	limit = PHOTO_PAGE_DEFAULT,
	deps: PhotosDeps = {}
): Promise<PublicPhotoItem[]> {
	const { database } = await resolveDeps(deps);
	const conditions = publicPhotoConditions(filters);
	if (cursor) {
		conditions.push(
			sql`(${SORT_KEY}, ${photos.id}) < (${cursor.sortAt}::timestamptz, ${cursor.id}::uuid)`
		);
	}
	const clamped = Math.min(Math.max(1, Math.trunc(limit)), PHOTO_PAGE_MAX);
	const rows = await database
		.select(PUBLIC_LIST_FIELDS)
		.from(photos)
		.innerJoin(files, eq(photos.fileId, files.id))
		.where(and(...conditions))
		.orderBy(sql`${SORT_KEY} desc, ${photos.id} desc`)
		.limit(clamped);
	return rows as PublicPhotoItem[];
}

/** Feed total for the header count (same predicates as listPublicPhotos). */
export async function countPublicPhotos(
	filters: PublicPhotoFilters = {},
	deps: PhotosDeps = {}
): Promise<number> {
	const { database } = await resolveDeps(deps);
	const conditions = publicPhotoConditions(filters);
	const [row] = await database
		.select({ count: sql<number>`count(*)::int` })
		.from(photos)
		.innerJoin(files, eq(photos.fileId, files.id))
		.where(and(...conditions));
	return row?.count ?? 0;
}

export interface PhotoFacetCounts {
	years: Record<string, number>;
	cameras: Record<string, number>;
	lenses: Record<string, number>;
	tags: Record<string, number>;
}

export interface PhotoFacets {
	years: number[];
	cameras: string[];
	lenses: string[];
	tags: TagChip[];
	counts: PhotoFacetCounts;
}

/** Filter axes for the public grid (time / camera / lens / tags). */
export async function listPhotoFacets(deps: PhotosDeps = {}): Promise<PhotoFacets> {
	const { database } = await resolveDeps(deps);
	const [yearRows, cameraRows, lensRows, tagRows] = await Promise.all([
		database
			.select({
				year: sql<number>`extract(year from ${SORT_EXPR})::int`,
				count: sql<number>`count(*)::int`
			})
			.from(photos)
			.where(eq(photos.isVisible, true))
			.groupBy(sql`extract(year from ${SORT_EXPR})`)
			.orderBy(sql`extract(year from ${SORT_EXPR}) desc`)
			.limit(30),
		database
			.select({ value: photos.cameraModel, count: sql<number>`count(*)::int` })
			.from(photos)
			.where(and(eq(photos.isVisible, true), isNotNull(photos.cameraModel)))
			.groupBy(photos.cameraModel)
			.orderBy(photos.cameraModel)
			.limit(50),
		database
			.select({ value: photos.lensModel, count: sql<number>`count(*)::int` })
			.from(photos)
			.where(and(eq(photos.isVisible, true), isNotNull(photos.lensModel)))
			.groupBy(photos.lensModel)
			.orderBy(photos.lensModel)
			.limit(50),
		database
			.select({ id: tags.id, name: tags.name, slug: tags.slug, count: sql<number>`count(*)::int` })
			.from(tags)
			.innerJoin(photoTags, eq(photoTags.tagId, tags.id))
			.innerJoin(photos, eq(photoTags.photoId, photos.id))
			.where(eq(photos.isVisible, true))
			.groupBy(tags.id, tags.name, tags.slug)
			.orderBy(tags.name)
			.limit(60)
	]);

	const counts: PhotoFacetCounts = { years: {}, cameras: {}, lenses: {}, tags: {} };
	for (const row of yearRows) counts.years[String(row.year)] = row.count;
	for (const row of cameraRows) if (row.value) counts.cameras[row.value] = row.count;
	for (const row of lensRows) if (row.value) counts.lenses[row.value] = row.count;
	for (const row of tagRows) counts.tags[row.id] = row.count;

	return {
		years: yearRows.map((row) => row.year),
		cameras: cameraRows.map((row) => row.value!).filter(Boolean),
		lenses: lensRows.map((row) => row.value!).filter(Boolean),
		tags: tagRows,
		counts
	};
}

import { createHash } from 'node:crypto';
import { and, desc, eq, exists, inArray, like, notExists, notInArray, or, sql } from 'drizzle-orm';
import { comments, drafts, files, notes, pages, photos, posts } from '$lib/server/db/content';
import type {
	FileAiOrigin,
	FileProvenance,
	FileProvenanceSource,
	FileStatus
} from '$lib/server/db/content/file.schema';
import { fileReferences } from '$lib/server/db/system';
import { pgErrorCode } from '$lib/server/db/pg-error';
import { getOption } from '$lib/server/config/options-registry';
import { I_KEY_PATTERN, VARIANT_NAMES, objectKeyFor, variantKeyFor } from '$lib/media/keys';
import {
	assessDeletion,
	type BucketVersioning,
	type ObjectStoragePort
} from '$lib/server/storage/port';
import { processImage, readImageSize } from '$lib/server/media/variants';
import { detectAiOrigin } from '$lib/server/media/ai-origin';
import {
	MAX_BATCH_COUNT,
	MAX_UPLOAD_BYTES,
	sniffUpload,
	type UploadKind
} from '$lib/server/media/sniff';

// Content assets service: the synchronous
// upload pipeline (validate → sha256 → dedupe → media variants → PUT objects
// → registry row, zero orphans), reference-guarded deletion, the admin list,
// the three-check audit and the TTL purge. The status machine values
// (`pending` → `attached` → `detached`) are respected here.
//
// The db handle and the storage port are injectable (defaults resolved
// lazily). Besides testability this keeps the module importable from plain
// tsx scripts — the app `db` reads `$env/dynamic/private`, which exists only
// inside the SvelteKit runtime.

/** Structural handle over the app db, mirroring the jobs-line pattern. */
export type FilesDb = Pick<
	typeof import('$lib/server/db').db,
	'select' | 'insert' | 'update' | 'delete' | '$count' | 'transaction'
>;

export interface FilesDeps {
	storage?: ObjectStoragePort;
	db?: FilesDb;
	/**
	 * Deletion policy. Resolved live when omitted; purge resolves it
	 * once and threads it through, so a run does not probe per object.
	 */
	policy?: StoragePolicy | null;
}

/**
 * What the ACTIVE provider allows. `hard` frees the
 * bytes; `logical` hides the object behind a delete marker (versioned bucket /
 * object lock) and reclaims nothing. `null` from the resolver means "cannot be
 * proven" — every caller fails closed on it.
 */
export interface StoragePolicy {
	deleteMode: 'hard' | 'logical';
	versioning: BucketVersioning;
	objectLock: boolean | null;
}

/** One live capability read + the active provider's declared mode. */
export async function resolveStoragePolicy(
	storage: ObjectStoragePort,
	database: FilesDb
): Promise<StoragePolicy | null> {
	const [active, capabilities] = await Promise.all([
		getOption('storage.active', database),
		storage.bucketCapabilities().catch(() => null)
	]);
	if (!capabilities) return null;
	// `unknown` / null is not "off": refuse rather than promise a hard delete
	// that would actually leave every version behind (shared predicate — the
	// probe and the activation guard use the same one).
	if (!assessDeletion(capabilities).provable) return null;
	return {
		deleteMode: active.config.deleteMode ?? 'hard',
		versioning: capabilities.versioning,
		objectLock: capabilities.objectLock
	};
}

/** True when this policy permits deleting the object at all. */
export function policyAllowsDelete(policy: StoragePolicy): boolean {
	const { provable, reclaims } = assessDeletion({
		versioning: policy.versioning,
		objectLock: policy.objectLock
	});
	return provable && (reclaims || policy.deleteMode === 'logical');
}

async function resolveDeps(
	deps: FilesDeps
): Promise<{ storage: ObjectStoragePort; database: FilesDb }> {
	const storage = deps.storage ?? (await (await import('$lib/server/storage')).getStorage());
	const database = deps.db ?? (await import('$lib/server/db')).db;
	return { storage, database };
}

export type UploadErrorCode =
	'empty' | 'too-large' | 'unsupported-type' | 'batch-too-large' | 'migration';

export class UploadRejected extends Error {
	constructor(
		readonly code: UploadErrorCode,
		message: string
	) {
		super(message);
		this.name = 'UploadRejected';
	}
}

export interface UploadInput {
	fileName: string;
	bytes: Uint8Array;
	uploadedBy?: string | null;
	/**
	 * Where these bytes came from. Recorded on the registry row as
	 * `provenance {source, at, actorId, aiOrigin?}`; `aiOrigin` is derived
	 * from the image metadata by the upload pipeline and cannot be supplied
	 * by the caller. Defaults to `upload` with the caller's `uploadedBy` as
	 * the actor.
	 */
	provenance?: { source: FileProvenanceSource; actorId?: string | null };
}

export interface UploadedFile {
	id: string;
	objectKey: string;
	fileName: string;
	mimeType: string;
	byteSize: number;
	width: number | null;
	height: number | null;
	status: FileStatus;
	deduplicated: boolean;
}

/** Object-key builders/parser live in `$lib/media/keys` (single source). */

const ROW_FIELDS = {
	id: files.id,
	objectKey: files.objectKey,
	fileName: files.fileName,
	mimeType: files.mimeType,
	byteSize: files.byteSize,
	width: files.width,
	height: files.height,
	status: files.status
} as const;

/**
 * True while the maintenance window is open: a provider copy is running
 * OR has completed and is waiting for `--cutover`. The window spans both states
 * on purpose — an upload that lands after the copy but before the cutover would
 * be written to the OLD bucket and 404 after the switch, and the recorded
 * counters cannot see it. `--reset` or a completed cutover/rollback
 * closes the window.
 */
export async function migrationFreezeActive(database: FilesDb): Promise<boolean> {
	const migration = await getOption('storage.migration', database);
	return migration.state === 'copying' || migration.state === 'copied';
}

async function findFileByHash(
	contentHash: string,
	database: FilesDb
): Promise<Omit<UploadedFile, 'deduplicated'> | null> {
	const [row] = await database
		.select(ROW_FIELDS)
		.from(files)
		.where(eq(files.contentHash, contentHash))
		.limit(1);
	return row ? { ...row, status: row.status as FileStatus } : null;
}

/**
 * A dedupe hit for a row created before AI detection (or before a re-upload
 * with richer metadata) is still an ingest: attach the signal when the row
 * has provenance but no AI origin yet. No provenance means the row predates
 * the column, and inventing a `source` would be worse than leaving it null.
 */
async function backfillAiOrigin(
	fileId: string,
	aiOrigin: FileAiOrigin,
	database: FilesDb
): Promise<void> {
	const [row] = await database
		.select({ provenance: files.provenance })
		.from(files)
		.where(eq(files.id, fileId))
		.limit(1);
	if (!row?.provenance || row.provenance.aiOrigin) return;
	await database
		.update(files)
		.set({ provenance: { ...row.provenance, aiOrigin } })
		.where(eq(files.id, fileId));
}

/** True when a canonical object key is registered — the /i attachment gate. */
export async function isRegisteredKey(objectKey: string, deps: FilesDeps = {}): Promise<boolean> {
	const { database } = await resolveDeps(deps);
	const [row] = await database
		.select({ id: files.id })
		.from(files)
		.where(eq(files.objectKey, objectKey))
		.limit(1);
	return Boolean(row);
}

async function deleteObjectAndVariants(
	objectKey: string,
	storage: ObjectStoragePort
): Promise<void> {
	for (const key of [objectKey, ...VARIANT_NAMES.map((name) => variantKeyFor(objectKey, name))]) {
		await storage.delete(key);
	}
}

/**
 * Synchronous upload. Zero orphans by construction:
 * - an object-store failure aborts before any registry write;
 * - a registry failure compensates by deleting everything this attempt put;
 * - a concurrent duplicate (unique `content_hash` race) reuses the winner's
 *   row and does NOT delete objects — content-addressed keys are shared.
 */
export async function uploadFile(input: UploadInput, deps: FilesDeps = {}): Promise<UploadedFile> {
	if (input.bytes.byteLength === 0) {
		throw new UploadRejected('empty', 'Empty uploads are rejected');
	}
	if (input.bytes.byteLength > MAX_UPLOAD_BYTES) {
		throw new UploadRejected('too-large', `Uploads must be ≤ ${MAX_UPLOAD_BYTES} bytes`);
	}
	const sniffed = sniffUpload(input.fileName, input.bytes);
	if (!sniffed) {
		throw new UploadRejected('unsupported-type', `Unsupported upload: ${input.fileName}`);
	}

	// Read the declaration before the dedupe lookup: the same bytes always
	// carry the same metadata, and a parser failure must not fail the upload.
	const aiOrigin = sniffed.kind === 'image' ? await detectAiOrigin(input.bytes) : null;

	const { storage, database } = await resolveDeps(deps);

	// Maintenance window: a provider copy enumerates the registry,
	// so a new write would either miss the copy or land in the wrong bucket.
	// Freezing uploads is the cheap, honest half of "no online dual-write".
	if (await migrationFreezeActive(database)) {
		throw new UploadRejected(
			'migration',
			'Storage migration in progress: uploads are paused until cutover'
		);
	}
	const contentHash = createHash('sha256').update(input.bytes).digest('hex');
	const existing = await findFileByHash(contentHash, database);
	if (existing) {
		// A dedupe hit is a USE: refresh the TTL anchor before anything can
		// delete content that was handed out moments ago. The anchor is
		// per-status: pending rows anchor on `updated_at`, but detached rows anchor on
		// `detached_at` - touching only `updated_at` leaves the purge window open for
		// a detached row that was just re-delivered and not yet referenced.
		// The touch must be CONFIRMED: if a purge deleted
		// the row between the lookup and the touch, the update hits 0 rows
		// and we fall through to a fresh insert — reporting a deleted row
		// as a dedupe hit would hand callers a file whose bytes are gone.
		const touched = await database
			.update(files)
			.set({
				updatedAt: new Date(),
				...(existing.status === 'detached' ? { detachedAt: new Date() } : {})
			})
			.where(eq(files.id, existing.id))
			.returning({ id: files.id });
		if (touched.length > 0) {
			if (aiOrigin) {
				await backfillAiOrigin(existing.id, aiOrigin, database).catch((error: unknown) => {
					// Auxiliary metadata: never turn a successful dedupe into a
					// failed upload because the enrichment write lost a race.
					console.warn('[files] AI origin backfill failed', {
						fileId: existing.id,
						error: error instanceof Error ? error.name : typeof error
					});
				});
			}
			return { ...existing, deduplicated: true };
		}
	}

	const objectKey = objectKeyFor(contentHash, sniffed.ext);
	// GIF is a pass-through format — no transcode; the original IS
	// the public tier (GIF carries no EXIF, so there is nothing to strip).
	// Only its header is read for dimensions; no variants are derived.
	const isGif = sniffed.kind === 'image' && sniffed.ext === 'gif';
	const processed = sniffed.kind === 'image' && !isGif ? await processImage(input.bytes) : null;
	const gifSize = isGif ? await readImageSize(input.bytes) : null;

	const actorId = input.provenance?.actorId ?? input.uploadedBy ?? null;
	const provenance: FileProvenance = {
		source: input.provenance?.source ?? 'upload',
		at: new Date().toISOString(),
		...(actorId ? { actorId } : {}),
		...(aiOrigin ? { aiOrigin } : {})
	};

	const putKeys: string[] = [];
	const putObject = async (key: string, data: Uint8Array, contentType: string): Promise<void> => {
		await storage.put(key, data, { contentType });
		putKeys.push(key);
	};

	try {
		await putObject(objectKey, input.bytes, sniffed.mimeType);
		if (processed) {
			await putObject(variantKeyFor(objectKey, 'thumb'), processed.variants.thumb, 'image/webp');
			await putObject(variantKeyFor(objectKey, 'grid'), processed.variants.grid, 'image/webp');
			if (processed.variants.preview) {
				await putObject(
					variantKeyFor(objectKey, 'preview'),
					processed.variants.preview,
					'image/webp'
				);
			}
			await putObject(variantKeyFor(objectKey, 'full'), processed.variants.full, 'image/webp');
		}

		const [row] = await database
			.insert(files)
			.values({
				objectKey,
				contentHash,
				fileName: input.fileName,
				mimeType: sniffed.mimeType,
				byteSize: input.bytes.byteLength,
				width: processed?.width ?? gifSize?.width ?? null,
				height: processed?.height ?? gifSize?.height ?? null,
				thumbhash: processed?.thumbhash ?? null,
				palette: processed ? { ...processed.palette } : null,
				provenance,
				uploadedBy: input.uploadedBy ?? null
			})
			.returning(ROW_FIELDS);
		return { ...row!, status: row!.status as FileStatus, deduplicated: false };
	} catch (cause) {
		// Before touching content-addressed (SHARED) objects, re-check whether
		// a row exists for this hash. Either the racing insert won (23505) or
		// our own insert committed with a lost response — both mean the bytes
		// are live. A re-check that CANNOT run (the same outage that broke the
		// insert) must not be read as "no winner": a stranded object is
		// recoverable, deleted shared bytes are not.
		const recheck = await findFileByHash(contentHash, database).then(
			(row): { state: 'row'; row: Omit<UploadedFile, 'deduplicated'> } | { state: 'none' } =>
				row ? { state: 'row', row } : { state: 'none' },
			(): { state: 'unavailable' } => ({ state: 'unavailable' })
		);
		if (recheck.state === 'unavailable') throw cause;
		if (recheck.state === 'row') {
			// Keys are shared only when the extension matches: the extension is
			// part of the key identity, so a same-family different-ext loser
			// (jpg vs jpeg, txt vs md) owns objects the winner does not
			// reference — delete exactly those, keep the shared ones.
			const winnerKeys = new Set([
				recheck.row.objectKey,
				...VARIANT_NAMES.map((name) => variantKeyFor(recheck.row.objectKey, name))
			]);
			await Promise.allSettled(
				putKeys.filter((key) => !winnerKeys.has(key)).map((key) => storage.delete(key))
			);
			// A lost race is still a USE: refresh the
			// winner's TTL anchor like the happy dedupe path. Best-effort —
			// the bytes are already live and the anchor is only purge input;
			// failures are logged, never silent.
			const touched = await database
				.update(files)
				.set({ updatedAt: new Date() })
				.where(eq(files.id, recheck.row.id))
				.returning({ id: files.id })
				.catch((touchError: unknown) => {
					console.warn('[files] dedupe winner touch failed', {
						fileId: recheck.row.id,
						error: touchError instanceof Error ? touchError.name : typeof touchError
					});
					return [] as { id: string }[];
				});
			if (touched.length === 0) {
				console.warn('[files] dedupe winner vanished before the anchor touch', {
					fileId: recheck.row.id
				});
			}
			return { ...recheck.row, deduplicated: true };
		}
		await Promise.allSettled(putKeys.map((key) => storage.delete(key)));
		throw cause;
	}
}

export interface BatchUploadResult {
	fileName: string;
	ok: boolean;
	file?: UploadedFile;
	code?: UploadErrorCode;
	message?: string;
}

/** Batch wrapper: per-item report, at most MAX_BATCH_COUNT items. */
export async function uploadFiles(
	inputs: UploadInput[],
	deps: FilesDeps = {}
): Promise<BatchUploadResult[]> {
	if (inputs.length > MAX_BATCH_COUNT) {
		throw new UploadRejected('batch-too-large', `At most ${MAX_BATCH_COUNT} files per batch`);
	}
	const results: BatchUploadResult[] = [];
	for (const input of inputs) {
		try {
			results.push({ fileName: input.fileName, ok: true, file: await uploadFile(input, deps) });
		} catch (error) {
			if (error instanceof UploadRejected) {
				results.push({
					fileName: input.fileName,
					ok: false,
					code: error.code,
					message: error.message
				});
			} else {
				// Raw driver messages (SQL + bound params) never reach the UI or
				// the logs — same policy as the global handleError. Keep a
				// sanitized line server-side, surface only the PG code.
				const code = pgErrorCode(error);
				console.warn('[files] upload failed', {
					fileName: input.fileName,
					error: error instanceof Error ? error.name : typeof error,
					code: code ?? null
				});
				results.push({
					fileName: input.fileName,
					ok: false,
					message: code ? `upload failed (${code})` : 'upload failed'
				});
			}
		}
	}
	return results;
}

// Registry queries (admin list / audit / purge)

export const FILE_LIST_LIMIT = 200;

/**
 * Shared upload bucket: the admin files page, the gallery page and the editor
 * uploads endpoint share one limit/key.
 */
// Single source: see media/upload-limits.ts (kept out of this module so
// read-only pages do not import the media service).
export { UPLOAD_RATE_LIMIT } from '$lib/media/upload-limits';

/** Bucket key for the shared upload limit (single spelling). */
export function uploadRateLimitKey(userId: string | null | undefined): string {
	return `limits:upload:${userId ?? 'anonymous'}`;
}

/**
 * Per-IP companion bucket: uploads are a security endpoint, so the
 * account bucket alone is not enough - a compromised session should not be
 * able to flood from one address, and an address should not fan out across
 * accounts. Same fail-CLOSED contract as the account bucket.
 */
export const UPLOAD_IP_RATE_LIMIT = { limit: 30, windowSeconds: 10 * 60 };

export function uploadIpRateLimitKey(addressKey: string): string {
	return `limits:upload-ip:${addressKey}`;
}
/** Guard for the text-scanning audit phases (paginate as content grows). */
const SCAN_LIMIT = 2000;

export interface FileListFilters {
	kind?: UploadKind;
	status?: FileStatus;
	keyword?: string;
	/** Only rows created at/after this instant (time filter). */
	since?: Date;
	/** Only purgeable orphans: no refs, not a photo, past the media.purge TTL. */
	orphan?: boolean;
}

export interface FileListRow {
	id: string;
	objectKey: string;
	fileName: string;
	mimeType: string;
	byteSize: number;
	width: number | null;
	height: number | null;
	status: FileStatus;
	createdAt: Date;
	/** Null on rows that predate the column. */
	provenance: FileProvenance | null;
	refCount: number;
	isInGallery: boolean;
}

const REF_COUNT_SQL = sql<number>`(select count(*)::int from ${fileReferences} where ${fileReferences.fileId} = ${files.id})`;
const IN_GALLERY_SQL = sql<boolean>`exists (select 1 from ${photos} where ${photos.fileId} = ${files.id})`;

/**
 * Expiry instant for a row under the current TTLs — the ordering key shared
 * by the purge sweep and the admin "orphan" view. Anchor = LAST event
 * (pending: updated_at, refreshed by dedupe hits; detached: detached_at).
 */
function purgeExpiresAt(pendingDays: number, detachedDays: number) {
	return sql`(case when ${files.status} = 'detached'
		then coalesce(${files.detachedAt}, ${files.updatedAt}) + make_interval(days => ${detachedDays})
		else ${files.updatedAt} + make_interval(days => ${pendingDays}) end)`;
}

export async function listFiles(
	filters: FileListFilters = {},
	deps: FilesDeps = {}
): Promise<FileListRow[]> {
	const { database } = await resolveDeps(deps);
	const conditions = [];
	if (filters.kind === 'image') conditions.push(like(files.mimeType, 'image/%'));
	if (filters.kind === 'file') conditions.push(sql`${files.mimeType} not like 'image/%'`);
	if (filters.status) conditions.push(eq(files.status, filters.status));
	const keyword = filters.keyword?.trim();
	if (keyword) {
		// Escape LIKE metacharacters so an operator typing `_`/`%` reads them
		// literally instead of silently matching everything.
		const pattern = `%${keyword.replace(/[\\%_]/g, '\\$&')}%`;
		conditions.push(sql`${files.fileName} ilike ${pattern} escape '\\'`);
	}
	if (filters.since && !Number.isNaN(filters.since.getTime())) {
		conditions.push(sql`${files.createdAt} >= ${filters.since}`);
	}
	let orphanOrder: ReturnType<typeof purgeExpiresAt> | null = null;
	if (filters.orphan) {
		// The "orphaned" filter — the same criteria as listPurgeCandidates; keep
		// the two in sync when the TTL semantics change.
		const { pendingDays, detachedDays } = await getOption('media.purge', database);
		conditions.push(
			sql`${files.status} in ('pending', 'detached')`,
			sql`(select count(*) from ${fileReferences} where ${fileReferences.fileId} = ${files.id}) = 0`,
			sql`not exists (select 1 from ${photos} where ${photos.fileId} = ${files.id})`,
			sql`(
				(${files.status} = 'pending' and ${files.updatedAt} <= now() - make_interval(days => ${pendingDays}))
				or (${files.status} = 'detached' and coalesce(${files.detachedAt}, ${files.updatedAt}) <= now() - make_interval(days => ${detachedDays}))
			)`
		);
		orphanOrder = purgeExpiresAt(pendingDays, detachedDays);
	}

	const rows = await database
		.select({
			id: files.id,
			objectKey: files.objectKey,
			fileName: files.fileName,
			mimeType: files.mimeType,
			byteSize: files.byteSize,
			width: files.width,
			height: files.height,
			status: files.status,
			createdAt: files.createdAt,
			provenance: files.provenance,
			refCount: REF_COUNT_SQL,
			isInGallery: IN_GALLERY_SQL
		})
		.from(files)
		.where(conditions.length > 0 ? and(...conditions) : undefined)
		.orderBy(orphanOrder ?? desc(files.createdAt), desc(files.id))
		.limit(FILE_LIST_LIMIT);
	return rows.map((row) => ({ ...row, status: row.status as FileStatus }));
}

export type DeleteFileResult =
	| { kind: 'ok'; objectKey: string }
	| { kind: 'not-found' }
	| { kind: 'referenced'; refCount: number; isInGallery: boolean }
	/**
	 * Still mentioned by stored content (`/i/<key>`) — the transition guard.
	 * `scanTruncated` marks a fail-closed refusal: the scan
	 * hit its row cap, so a clean sweep no longer proves the key is unused.
	 */
	| { kind: 'mentioned'; scanTruncated?: boolean }
	/** Purge only: the row was USED (anchor refreshed) after the snapshot. */
	| { kind: 'reused' }
	/**
	 * deletion is not provable/reclaimable — `capability` (the bucket's
	 * versioning/object lock could not be read) or `versioning` (they are on and
	 * the provider was not switched to logical delete).
	 */
	| { kind: 'blocked'; reason: 'capability' | 'versioning' };

export interface DeleteFileOptions {
	/**
	 * Purge-only anchor re-verify: candidates are selected
	 * from a snapshot, then a mention scan runs before the delete loop — a
	 * dedupe USE landing in that window refreshes `updated_at` and must
	 * abort this deletion. Pass the TTL cutoff the candidate was judged by.
	 */
	requireUnusedSince?: Date;
	/**
	 * Purge-only: purgeMedia already ran the mention scan for its whole
	 * candidate set; re-scanning per candidate would multiply the cost.
	 */
	skipMentionScan?: boolean;
}

/**
 * Reference-guarded delete: the re-check and the delete lock the registry row first, so a racing
 * reference INSERT either shows up in the re-check or fails 23503.
 * Objects go first and the registry row last; object deletes are not transactional, so a crash
 * leaves a row whose objects are gone - audit check ③ surfaces it and a re-run stays retryable.
 * See `files.test.ts › "blocks deletion while content or the gallery still references the file"`.
 */
export async function deleteFile(
	id: string,
	options: DeleteFileOptions = {},
	deps: FilesDeps = {}
): Promise<DeleteFileResult> {
	const { storage, database } = await resolveDeps(deps);

	// Deletion contract first: never start a delete that cannot free the
	// bytes, and never guess the bucket's capabilities.
	const policy =
		deps.policy === undefined ? await resolveStoragePolicy(storage, database) : deps.policy;
	if (!policy) return { kind: 'blocked', reason: 'capability' };
	if (!policyAllowsDelete(policy)) return { kind: 'blocked', reason: 'versioning' };

	// Transition guard ("no silent deletion"): until the
	// reference backfill lands, an `/i/<key>` mention in stored content is
	// the only in-use signal. The admin delete path used to skip this guard
	// entirely (only purgeMedia had it), so a file referenced by a post body
	// could be deleted silently. Scans are shared with the audit.
	//
	// Residual window: the scan runs BEFORE the
	// transaction, so a mention committed between the scan and the row lock
	// is not seen — best-effort until the reference backfill closes it.
	if (!options.skipMentionScan) {
		const { mentions, truncated } = await scanMentions(database);
		const [row] = await database
			.select({ objectKey: files.objectKey })
			.from(files)
			.where(eq(files.id, id))
			.limit(1);
		const hit = Boolean(row && mentions.some((mention) => mention.key === row.objectKey));
		// Fail closed on a truncated scan: once content
		// outgrows the scan cap a clean sweep no longer proves the key unused.
		if (hit || truncated) {
			return truncated ? { kind: 'mentioned', scanTruncated: true } : { kind: 'mentioned' };
		}
	}

	return database.transaction(async (tx): Promise<DeleteFileResult> => {
		const [row] = await tx
			.select({
				id: files.id,
				objectKey: files.objectKey,
				status: files.status,
				detachedAt: files.detachedAt,
				updatedAt: files.updatedAt
			})
			.from(files)
			.where(eq(files.id, id))
			.limit(1)
			.for('update');
		if (!row) return { kind: 'not-found' };

		if (options.requireUnusedSince) {
			// Same anchor the candidate was judged by: a
			// detached row's TTL runs on detached_at; comparing updated_at
			// alone could clear a row the purge had already ruled too fresh.
			const anchor = row.status === 'detached' ? (row.detachedAt ?? row.updatedAt) : row.updatedAt;
			if (anchor > options.requireUnusedSince) return { kind: 'reused' };
		}

		const [refCount, photoCount] = await Promise.all([
			tx.$count(fileReferences, eq(fileReferences.fileId, id)),
			tx.$count(photos, eq(photos.fileId, id))
		]);
		if (refCount > 0 || photoCount > 0) {
			return { kind: 'referenced', refCount, isInGallery: photoCount > 0 };
		}

		await deleteObjectAndVariants(row.objectKey, storage);
		await tx.delete(files).where(eq(files.id, id));
		return { kind: 'ok', objectKey: row.objectKey };
	});
}

export interface PurgeCandidate {
	id: string;
	objectKey: string;
	fileName: string;
	status: FileStatus;
	ageDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Purge candidates: never-referenced `pending`/`detached` rows past
 * their TTL (`media.purge` option: 7 / 30 days). Photos-linked files and rows
 * with any content reference are excluded outright.
 */
export async function listPurgeCandidates(deps: FilesDeps = {}): Promise<PurgeCandidate[]> {
	const { database } = await resolveDeps(deps);
	const { pendingDays, detachedDays } = await getOption('media.purge', database);
	const rows = await database
		.select({
			id: files.id,
			objectKey: files.objectKey,
			fileName: files.fileName,
			status: files.status,
			createdAt: files.createdAt,
			detachedAt: files.detachedAt,
			updatedAt: files.updatedAt
		})
		.from(files)
		.where(
			and(
				sql`${files.status} in ('pending', 'detached')`,
				sql`(select count(*) from ${fileReferences} where ${fileReferences.fileId} = ${files.id}) = 0`,
				sql`not exists (select 1 from ${photos} where ${photos.fileId} = ${files.id})`
			)
		)
		// Most-overdue-first by true expiry instant (anchor + its TTL): a
		// created_at ordering starved long-detached rows behind newer ones.
		// Page once the registry outgrows the cap.
		.orderBy(purgeExpiresAt(pendingDays, detachedDays))
		.limit(500);

	const now = Date.now();
	const candidates: PurgeCandidate[] = [];
	for (const row of rows) {
		const since = row.status === 'detached' ? (row.detachedAt ?? row.updatedAt) : row.updatedAt;
		const ageDays = (now - new Date(since).getTime()) / DAY_MS;
		const ttl = row.status === 'detached' ? detachedDays : pendingDays;
		if (ageDays >= ttl) {
			candidates.push({
				id: row.id,
				objectKey: row.objectKey,
				fileName: row.fileName,
				status: row.status as FileStatus,
				ageDays: Math.floor(ageDays)
			});
		}
	}
	return candidates;
}

export interface PurgeFailure {
	objectKey: string;
	/** Sanitized reason (error name only — never driver messages). */
	reason: string;
}

/** Why a candidate was kept — never a silent drop. */
export type PurgeSkipReason =
	| 'mentioned'
	| 'reused'
	| 'referenced'
	| 'gone'
	| 'scan-truncated'
	/** The deletion contract changed mid-run. */
	| 'blocked';

export interface PurgeSkip {
	objectKey: string;
	reason: PurgeSkipReason;
}

export interface PurgeOutcome {
	dryRun: boolean;
	/**
	 * Set when the run refused to do anything:
	 *   `migration`  — a provider copy is in flight;
	 *   `capability` — the bucket's versioning/object lock could not be read,
	 *                  so "frees space" cannot be proven;
	 *   `versioning` — versioning/object lock is on and the active provider is
	 *                  not in logical-delete mode.
	 */
	blocked: PurgeBlocked | null;
	/** True when this run deletes logically (delete markers; no space freed). */
	logical: boolean;
	candidates: PurgeCandidate[];
	/**
	 * Candidates kept, each tagged with its reason: `mentioned` (content
	 * still references the key), `reused` (a dedupe use refreshed the anchor
	 * after the snapshot), `referenced` (references appeared between listing
	 * and delete), `gone` (row vanished — concurrent purge), `scan-truncated`
	 * (the mention scan hit its cap: fail-closed).
	 */
	skipped: PurgeSkip[];
	/** Deletions that failed (objects kept, row kept — retryable). */
	failed: PurgeFailure[];
	deleted: string[];
	/** True when the mention scan hit its row cap — the guard may be partial. */
	scanTruncated: boolean;
}

/** Why a purge run refused to start; null on a normal run. */
export type PurgeBlocked = 'migration' | 'capability' | 'versioning';

/**
 * `purge-media`: dry-run first by contract; deletion re-checks references
 * AND refuses keys still mentioned by stored content. Until the reference
 * scan backfills `file_references`, an md mention is the only signal a file
 * is in use — dry-run output alone would otherwise mark freshly referenced
 * uploads as orphans.
 */
export async function purgeMedia(
	options: { dryRun: boolean },
	deps: FilesDeps = {}
): Promise<PurgeOutcome> {
	const { storage, database } = await resolveDeps(deps);
	const blockedOutcome = (reason: PurgeBlocked): PurgeOutcome => ({
		dryRun: options.dryRun,
		blocked: reason,
		logical: false,
		candidates: [],
		skipped: [],
		failed: [],
		deleted: [],
		scanTruncated: false
	});

	// A purge deletes from the ACTIVE bucket, which is exactly the object
	// set a running provider copy still needs. Refuse for the whole run —
	// including dry-run, so the operator sees why nothing is listed.
	if (await migrationFreezeActive(database)) return blockedOutcome('migration');

	// Deletion contract: `unknown` capabilities or a versioned bucket without
	// the explicit logical mode means the run would leave bytes behind while
	// reporting success — refuse instead.
	const policy =
		deps.policy === undefined ? await resolveStoragePolicy(storage, database) : deps.policy;
	if (!policy) return blockedOutcome('capability');
	if (!policyAllowsDelete(policy)) return blockedOutcome('versioning');
	const runDeps: FilesDeps = { storage, db: database, policy };

	const candidates = await listPurgeCandidates(runDeps);
	const { mentions, truncated } = await scanMentions(database);
	const mentioned = new Set(mentions.map((mention) => mention.key));
	const { pendingDays, detachedDays } = await getOption('media.purge', database);
	const now = Date.now();

	const skipped: PurgeSkip[] = candidates
		.filter((candidate) => mentioned.has(candidate.objectKey))
		.map((candidate) => ({ objectKey: candidate.objectKey, reason: 'mentioned' as const }));

	// Fail-closed: a truncated scan cannot clear ANY candidate — the
	// un-scanned tail may still mention it.
	if (truncated) {
		for (const candidate of candidates) {
			if (!mentioned.has(candidate.objectKey)) {
				skipped.push({ objectKey: candidate.objectKey, reason: 'scan-truncated' });
			}
		}
	}

	const deleted: string[] = [];
	const failed: PurgeFailure[] = [];

	if (!options.dryRun && !truncated) {
		for (const candidate of candidates) {
			if (mentioned.has(candidate.objectKey)) continue;
			// Anchor re-verify: a dedupe USE landing after the snapshot refreshes
			// the row's TTL anchor (updated_at for pending, detached_at for
			// detached); the recorded cutoff then fails the reuse check and the
			// candidate is skipped as `reused` — never deleted.
			const ttlDays = candidate.status === 'detached' ? detachedDays : pendingDays;
			const cutoff = new Date(now - ttlDays * DAY_MS);
			try {
				const result = await deleteFile(
					candidate.id,
					{ requireUnusedSince: cutoff, skipMentionScan: true },
					runDeps
				);
				if (result.kind === 'ok') deleted.push(candidate.objectKey);
				else if (result.kind === 'reused')
					skipped.push({ objectKey: candidate.objectKey, reason: 'reused' });
				else if (result.kind === 'referenced')
					skipped.push({ objectKey: candidate.objectKey, reason: 'referenced' });
				else if (result.kind === 'not-found')
					skipped.push({ objectKey: candidate.objectKey, reason: 'gone' });
				else if (result.kind === 'blocked')
					skipped.push({ objectKey: candidate.objectKey, reason: 'blocked' });
				else skipped.push({ objectKey: candidate.objectKey, reason: 'mentioned' });
			} catch (error) {
				failed.push({
					objectKey: candidate.objectKey,
					reason: error instanceof Error ? error.name : 'unknown'
				});
			}
		}
	}
	return {
		dryRun: options.dryRun,
		blocked: null,
		logical: policy.deleteMode === 'logical',
		candidates,
		skipped,
		failed,
		deleted,
		scanTruncated: truncated
	};
}

// Three-check audit (orphan / broken link / missing object)

export interface BrokenLink {
	refType: string;
	refId: string;
	key: string;
}

export interface MissingObject {
	id: string;
	objectKey: string;
	fileName: string;
}

export interface MediaAuditReport {
	generatedAt: string;
	/** ① no reference, not in the gallery, past TTL. */
	orphans: PurgeCandidate[];
	/** ② content mentions `/i/<key>` but no registry row exists. */
	brokenLinks: BrokenLink[];
	/** ③ registry row exists but the object is absent from storage. */
	missingObjects: MissingObject[];
	/** ④ reference-table drift + orphan rows. */
	referenceDrift: ReferenceDrift;
	scannedSources: { posts: number; drafts: number; notes: number; pages: number };
	/** True when any scan hit its row cap — results may be incomplete. */
	truncated: boolean;
}

/** Check ④: the reference table must stay consistent with the flip
 * matrix - flags states the write side cannot produce (a crashed or legacy
 * run) and rows whose target vanished without the deletion hook. */
export interface ReferenceDrift {
	/** refs>0 but status='detached' (a flip was skipped). */
	detachedWithRefs: number;
	/** status='attached' but refs=0 (a detach was skipped). */
	attachedWithoutRefs: number;
	/** file_references rows whose target row no longer exists. */
	orphanRefs: number;
}

interface MentionScan {
	/** Every `/i/<key>` mention in stored content (variant suffix stripped). */
	mentions: BrokenLink[];
	counts: { posts: number; drafts: number; notes: number; pages: number };
	truncated: boolean;
}

/**
 * Content mention scan shared by the read-only audit (check ②) and the purge
 * guard. Covers posts / drafts / notes / pages - the 3b₁ first-aid: page bodies
 * were the production gap, so a page-body image stayed purge-eligible until its
 * TTL ran out.
 */
async function scanMentions(database: FilesDb): Promise<MentionScan> {
	const postRows = await database
		.select({ id: posts.id, content: posts.content })
		.from(posts)
		.limit(SCAN_LIMIT);
	const draftRows = await database
		.select({
			id: drafts.id,
			content: drafts.content,
			coverImage: drafts.coverImage,
			payload: drafts.payload
		})
		.from(drafts)
		.limit(SCAN_LIMIT);
	const noteRows = await database
		.select({ id: notes.id, content: notes.content, coverImage: notes.coverImage })
		.from(notes)
		.limit(SCAN_LIMIT);
	const pageRows = await database
		.select({ id: pages.id, content: pages.content })
		.from(pages)
		.limit(SCAN_LIMIT);

	const mentions: BrokenLink[] = [];
	const seenLinks = new Set<string>();
	const collect = (refType: string, rows: Array<{ id: string; content: string | null }>) => {
		for (const row of rows) {
			if (!row.content) continue;
			for (const match of row.content.matchAll(I_KEY_PATTERN)) {
				// One link per (target, key): pages expand per locale and a single
				// body can repeat a key - duplicates would feed the admin panel's
				// keyed each a duplicate key and crash it.
				const dedupeKey = `${refType}|${row.id}|${match[1]}`;
				if (seenLinks.has(dedupeKey)) continue;
				seenLinks.add(dedupeKey);
				mentions.push({ refType, refId: row.id, key: match[1] });
			}
		}
	};
	// Out-of-body media (a note cover) is a first-class mention: the purge
	// guard must see it even before the reference sync backfills.
	const withCover = (row: { id: string; content: string | null; coverImage: string | null }) => ({
		id: row.id,
		content: [row.content, row.coverImage].filter((part): part is string => !!part).join('\n')
	});
	collect('post', postRows);
	collect('draft', draftRows.map(withCover));
	// Page drafts stage their bodies in `payload.content` (per-locale jsonb;
	// their row-level content column stays null): scan every locale too, else
	// a page draft's images stay invisible to the audit and to the purge
	// guard's in-use check.
	collect(
		'draft',
		draftRows.flatMap((row) =>
			Object.values(
				row.payload && typeof row.payload === 'object' && 'content' in row.payload
					? (row.payload.content ?? {})
					: {}
			)
				.filter((body): body is string => typeof body === 'string')
				.map((body) => ({ id: row.id, content: body }))
		)
	);
	collect('note', noteRows.map(withCover));
	// Page bodies are per-locale jsonb: scan every locale's body (duplicate
	// keys across locales collapse for the in-use guard's purposes).
	collect(
		'page',
		pageRows.flatMap((row) =>
			Object.values(row.content ?? {})
				.filter((body): body is string => typeof body === 'string')
				.map((body) => ({ id: row.id, content: body }))
		)
	);

	return {
		mentions,
		counts: {
			posts: postRows.length,
			drafts: draftRows.length,
			notes: noteRows.length,
			pages: pageRows.length
		},
		truncated:
			postRows.length >= SCAN_LIMIT ||
			draftRows.length >= SCAN_LIMIT ||
			noteRows.length >= SCAN_LIMIT ||
			pageRows.length >= SCAN_LIMIT
	};
}

/**
 * Read-only sweep. Broken-link detection reuses the shared mention scan
 * within SCAN_LIMIT rows per source; `truncated` reports any cap hit.
 */
export async function runMediaAudit(deps: FilesDeps = {}): Promise<MediaAuditReport> {
	const { storage, database } = await resolveDeps(deps);

	const { mentions, counts, truncated: sourcesTruncated } = await scanMentions(database);

	const keys = [...new Set(mentions.map((mention) => mention.key))];
	let brokenLinks: BrokenLink[] = [];
	if (keys.length > 0) {
		// No LIMIT here: equality/IN against the unique object_key index. A cap
		// used to silently turn existing keys into false broken links.
		const known = await database
			.select({ objectKey: files.objectKey })
			.from(files)
			.where(inArray(files.objectKey, keys));
		const knownKeys = new Set(known.map((row) => row.objectKey));
		brokenLinks = mentions.filter((mention) => !knownKeys.has(mention.key));
	}

	const registryRows = await database
		.select({ id: files.id, objectKey: files.objectKey, fileName: files.fileName })
		.from(files)
		.limit(SCAN_LIMIT);
	const missingObjects: MissingObject[] = [];
	for (const row of registryRows) {
		const head = await storage.head(row.objectKey);
		if (!head) missingObjects.push(row);
	}

	// ④ Reference-table drift. Orphans are checked per ref_type: a row
	// pointing at a deleted target means a deletion hook was missed; the two
	// status counters flag flip-matrix violations the write side cannot
	// produce (crash/legacy intermediate states). Expressed through the same
	// builder surface as the rest of the audit (FilesDb keeps select/$count;
	// no raw execute) with one subquery per arm so every target table stays
	// explicit and assertable.
	const refCount = (fileId: typeof files.id) =>
		database
			.select({ one: sql`1` })
			.from(fileReferences)
			.where(eq(fileReferences.fileId, fileId));
	const targetGone = (
		table: typeof posts | typeof notes | typeof pages | typeof drafts | typeof comments
	) =>
		notExists(
			database
				.select({ one: sql`1` })
				.from(table)
				.where(eq(table.id, fileReferences.refId))
		);
	const detachedWithRefs = await database.$count(
		files,
		and(eq(files.status, 'detached'), exists(refCount(files.id)))
	);
	const attachedWithoutRefs = await database.$count(
		files,
		and(eq(files.status, 'attached'), notExists(refCount(files.id)))
	);
	const orphanRefs = await database.$count(
		fileReferences,
		or(
			and(eq(fileReferences.refType, 'post'), targetGone(posts)),
			and(eq(fileReferences.refType, 'note'), targetGone(notes)),
			and(eq(fileReferences.refType, 'page'), targetGone(pages)),
			and(eq(fileReferences.refType, 'draft'), targetGone(drafts)),
			and(eq(fileReferences.refType, 'comment'), targetGone(comments)),
			// Belt for a constraint-less database: unknown ref_type values
			// count as orphans (unreachable while the CHECK is in place).
			notInArray(fileReferences.refType, ['post', 'note', 'page', 'draft', 'comment'])
		)
	);
	const referenceDrift: ReferenceDrift = { detachedWithRefs, attachedWithoutRefs, orphanRefs };

	return {
		generatedAt: new Date().toISOString(),
		orphans: await listPurgeCandidates({ storage, db: database }),
		brokenLinks,
		missingObjects,
		referenceDrift,
		scannedSources: counts,
		truncated: sourcesTruncated || registryRows.length >= SCAN_LIMIT
	};
}

import { createHash, randomBytes } from 'node:crypto';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { drafts, notes, translations } from '$lib/server/db/content';
import { slugTrackers } from '$lib/server/db/system';
import { pgErrorCode } from '$lib/server/db/pg-error';
import { keysFromContentWithMedia, syncFileReferences } from './file-references';
import { isReservedNoteSlug, NOTE_EMOTIONS, NOTE_MOODS } from '$lib/utils/note-meta';
import { isSafeCoverUrl } from '$lib/utils/excerpt';
import { hashNotePassword, verifyNotePassword } from './note-gate';
import { DRAFT_THROTTLE_MS } from './post-drafts';
import { m } from '$lib/paraglide/messages';

// Draft-flow service for notes: mirrors post-drafts - the editor writes one
// `drafts` row per
// target and the publish transaction copies it onto `notes`. Publish
// parameters (`status` / `published_at` / `pin_at` / `password_hash` /
// `allow_comment`) never travel through drafts; they are row-level actions
// below. Notes have no row version counter, so the publish
// base check relies on the one-draft-per-note unique + row locks + the
// draft's own optimistic version.
/** Marker for the auto-generated slug of never-published placeholder rows. */
const PLACEHOLDER_SLUG_PREFIX = 'draft-';

export function isNotePlaceholderSlug(slug: string): boolean {
	return slug.startsWith(PLACEHOLDER_SLUG_PREFIX);
}

/** Unique-enough placeholder slug; the real slug is required at publish. */
function noteTempSlug(): string {
	return `${PLACEHOLDER_SLUG_PREFIX}${randomBytes(5).toString('hex')}`;
}

export interface NoteDraftPayload {
	title: string;
	slug: string;
	/** Topic is OPTIONAL (unlike the posts category precondition). */
	topicId: string;
	mood: string;
	weatherCode: string | number | null;
	temperatureC: string | null;
	latitude: string;
	longitude: string;
	location: string;
	/** Optional hero image URL; empty string = no cover (body-first-image fallback). */
	coverImage: string;
	/** Cover alt text; empty string = decorative. */
	coverAlt: string;
	content: string;
}

interface NormalizedNoteDraft {
	title: string;
	slug: string;
	topicId: string;
	mood: string;
	weatherCode: number | null;
	temperatureC: string | null;
	coordinates: { latitude: number; longitude: number } | null;
	location: string;
	coverImage: string;
	coverAlt: string;
	content: string;
}

/** Plain decimal shape shared by the numeric form fields (no exponents,
 * leading signs in odd places, thousands separators or hex). */
const DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;

/** Coerce a weather code; anything outside the DB CHECK range becomes null. */
function normalizeWeatherCode(raw: string | number | null): number | null {
	if (raw === null || raw === '') return null;
	// parseInt would silently accept '12.9' / '12abc'; require the exact shape.
	const value = typeof raw === 'number' ? raw : /^\d{1,2}$/.test(raw.trim()) ? Number(raw) : NaN;
	if (!Number.isInteger(value) || value < 0 || value > 99) return null;
	return value;
}

/**
 * Numeric(4,1) column. Strict shape first (parseFloat alone would pass
 * '2.5.5' / '21,5' / '1e3' into the column and 22P02 into a 500), then
 * canonicalise to the column scale so the stored text round-trips
 * byte-identically ('7' -> '7.0') and the hash-unchanged guard keeps
 * working.
 */
function normalizeTemperature(raw: string | null): string | null {
	if (raw === null) return null;
	const trimmed = raw.trim();
	if (trimmed === '') return null;
	if (!DECIMAL_RE.test(trimmed)) return null;
	const value = Number.parseFloat(trimmed);
	if (!Number.isFinite(value)) return null;
	// Round FIRST, then range-check the rounded value: 99.94 fits the column
	// as 99.9 while 99.96
	// rounds past the bound and must drop. The negative-zero family
	// ((-0.05, 0) -> '-0.0') is normalised too: PG reads it back as '0.0'
	// and the hash round-trip would break.
	const rounded = Number(value.toFixed(1));
	if (!Number.isFinite(rounded) || rounded < -99.9 || rounded > 99.9) return null;
	// `rounded === 0` is true for both +0 and -0, so '-0.0' becomes '0.0'.
	return (rounded === 0 ? 0 : rounded).toFixed(1);
}

/** Both coordinates or neither; out-of-range values drop the pair. */
function normalizeCoordinates(
	latRaw: string,
	lngRaw: string
): { latitude: number; longitude: number } | null {
	const lat = latRaw.trim();
	const lng = lngRaw.trim();
	if (lat === '' || lng === '') return null;
	if (!DECIMAL_RE.test(lat) || !DECIMAL_RE.test(lng)) return null;
	const latitude = Number.parseFloat(lat);
	const longitude = Number.parseFloat(lng);
	if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null;
	if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
	return { latitude, longitude };
}

function normalizeNotePayload(payload: NoteDraftPayload): NormalizedNoteDraft {
	const mood = (payload.mood ?? '').trim();
	const coverImage = (payload.coverImage ?? '').trim();
	return {
		title: payload.title ?? '',
		slug: (payload.slug ?? '').trim(),
		topicId: (payload.topicId ?? '').trim(),
		// Closed vocabulary: values outside the five
		// DB-backed levels are dropped to null (the route answers 400 first).
		mood: (NOTE_MOODS as readonly string[]).includes(mood) ? mood : '',
		weatherCode: normalizeWeatherCode(payload.weatherCode ?? null),
		temperatureC: normalizeTemperature(payload.temperatureC ?? null),
		coordinates: normalizeCoordinates(payload.latitude ?? '', payload.longitude ?? ''),
		location: (payload.location ?? '').trim(),
		// Same policy as the reader/DB CHECK: anything else is dropped
		// fail-closed (the route answers 400 for a typed invalid URL).
		coverImage: isSafeCoverUrl(coverImage) ? coverImage : '',
		coverAlt: (payload.coverAlt ?? '').trim(),
		// Canonical LF at the service entry: FormData
		// submits CRLF-normalized text and the hash basis below hashes this
		// exact value - normalizing here keeps hash and stored row in sync.
		content: (payload.content ?? '').replace(/\r\n?/g, '\n')
	};
}

/**
 * Hash the exact write set (single source of truth): any change that
 * `noteDraftUpdateSet` persists is part of the hash by construction.
 */
function noteDraftUpdateSet(payload: NormalizedNoteDraft) {
	return {
		title: payload.title,
		slug: payload.slug === '' ? null : payload.slug,
		topicId: payload.topicId === '' ? null : payload.topicId,
		mood: payload.mood === '' ? null : payload.mood,
		weatherCode: payload.weatherCode,
		temperatureC: payload.temperatureC,
		coordinates: payload.coordinates,
		location: payload.location === '' ? null : payload.location,
		coverImage: payload.coverImage === '' ? null : payload.coverImage,
		coverAlt: payload.coverAlt === '' ? null : payload.coverAlt,
		content: payload.content,
		contentFormat: 'markdown'
	};
}

/** The "don't write when the hash is unchanged" comparison basis - payload vs
 * stored row. */
export function noteDraftHash(payload: NoteDraftPayload): string {
	return hashNormalized(normalizeNotePayload(payload));
}

function hashNormalized(value: NormalizedNoteDraft): string {
	return createHash('sha256')
		.update(JSON.stringify(noteDraftUpdateSet(value)))
		.digest('hex');
}

type NoteDraftRow = typeof drafts.$inferSelect;

function hashRow(row: NoteDraftRow): string {
	return hashNormalized({
		title: row.title,
		slug: row.slug ?? '',
		topicId: row.topicId ?? '',
		mood: row.mood ?? '',
		weatherCode: row.weatherCode,
		temperatureC: row.temperatureC,
		coordinates: row.coordinates,
		location: row.location ?? '',
		coverImage: row.coverImage ?? '',
		coverAlt: row.coverAlt ?? '',
		content: row.content ?? ''
	});
}

async function loadNoteDraftById(draftId: string): Promise<NoteDraftRow | null> {
	const [row] = await db
		.select()
		.from(drafts)
		.where(and(eq(drafts.id, draftId), eq(drafts.refType, 'note')))
		.limit(1);
	return row ?? null;
}

export async function loadNoteDraftByNoteId(noteId: string): Promise<NoteDraftRow | null> {
	const [row] = await db
		.select()
		.from(drafts)
		.where(and(eq(drafts.refType, 'note'), eq(drafts.refId, noteId)))
		.limit(1);
	return row ?? null;
}

/* ── Save (autosave + manual share one path) ─────────────────────────── */

export type SaveNoteDraftResult =
	| { kind: 'saved'; draftId: string; version: number; noteId: string; updatedAt: Date | null }
	| { kind: 'unchanged'; draftId: string; version: number; noteId: string }
	| { kind: 'throttled'; draftId: string; version: number; noteId: string; retryAfterMs: number }
	| {
			kind: 'conflict';
			server: { draftId: string | null; version: number; updatedAt: Date | null };
	  }
	| { kind: 'invalid'; errors: Record<string, string> }
	| { kind: 'not-found' };

export interface SaveNoteDraftInput {
	/** Draft row address (preferred once the client has one). */
	draftId?: string | null;
	/** Notes id (existing note, or absent for a brand-new note). */
	noteId?: string | null;
	/** Draft version the client last saw (optimistic lock). */
	expectedVersion?: number | null;
	/** Language for a brand-new note (picker; the placeholder row stores it). */
	lang?: string | null;
	payload: NoteDraftPayload;
	author?: string | null;
	/** Autosave skips the 30s server throttle; manual saves always go through. */
	autosave: boolean;
}

export async function saveNoteDraftWork(input: SaveNoteDraftInput): Promise<SaveNoteDraftResult> {
	const payload = normalizeNotePayload(input.payload);

	// Address by draft row first (covers both new placeholders and edits).
	if (input.draftId) {
		const draft = await loadNoteDraftById(input.draftId);
		if (!draft) {
			// The row is gone: it was published or discarded elsewhere.
			return { kind: 'conflict', server: { draftId: null, version: 0, updatedAt: null } };
		}
		return updateExistingNoteDraft(draft, payload, input);
	}

	if (input.noteId) {
		const existing = await loadNoteDraftByNoteId(input.noteId);
		if (existing) return updateExistingNoteDraft(existing, payload, input);

		const [note] = await db
			.select({ id: notes.id })
			.from(notes)
			.where(eq(notes.id, input.noteId))
			.limit(1);
		if (!note) return { kind: 'not-found' };
		try {
			// Attaching the first draft to published content is a save path
			// too: the content write and the reference diff share one
			// transaction, the submitted body being the desired set.
			const created = await db.transaction(async (tx) => {
				const [row] = await tx
					.insert(drafts)
					.values({
						refType: 'note',
						refId: note.id,
						...noteDraftUpdateSet(payload),
						version: 1,
						// Notes have no row version counter: the draft's own
						// optimistic version plus the one-draft-per-note unique
						// cover every documented conflict scenario.
						baseVersion: null,
						author: input.author ?? null,
						updatedAt: new Date()
					})
					.returning({ id: drafts.id, version: drafts.version, updatedAt: drafts.updatedAt });
				// Draft-phase references key on the DRAFT's own identity:
				// the published note's ref set keeps describing the published
				// body until a publish re-keys it.
				await syncFileReferences(
					tx,
					{ type: 'draft', id: row.id },
					keysFromContentWithMedia(payload.content, payload.coverImage)
				);
				return row;
			});
			return {
				kind: 'saved',
				draftId: created.id,
				version: created.version,
				noteId: note.id,
				updatedAt: created.updatedAt
			};
		} catch (caught) {
			// A concurrent tab created the draft first - surface it as a conflict.
			if (pgErrorCode(caught) === '23505') {
				const server = await loadNoteDraftByNoteId(input.noteId);
				return {
					kind: 'conflict',
					server: {
						draftId: server?.id ?? null,
						version: server?.version ?? 0,
						updatedAt: server?.updatedAt ?? null
					}
				};
			}
			// The picked topic vanished between pick and write (FK 23503):
			// a graded form error, not a 500 with an autosave retry loop
			if (pgErrorCode(caught) === '23503') {
				return { kind: 'invalid', errors: { topicId: m.admin_notes_edit_err_topic_missing() } };
			}
			throw caught;
		}
	}

	// Brand-new note: NO precondition (unlike posts' needs-category) - the
	// first save materializes the placeholder notes row (auto-draft
	// style; the topic stays optional until publish validation).
	const lang = input.lang ?? 'en';
	for (let attempt = 0; attempt < 3; attempt += 1) {
		try {
			const result = await db.transaction(async (tx) => {
				const [createdNote] = await tx
					.insert(notes)
					.values({
						title: payload.title,
						slug: noteTempSlug(),
						lang,
						status: 'draft',
						contentFormat: 'markdown',
						// notes.updated_at has no DB default (same application-level
						// pattern as posts).
						updatedAt: new Date()
					})
					.returning({ id: notes.id });
				const [createdDraft] = await tx
					.insert(drafts)
					.values({
						refType: 'note',
						refId: createdNote.id,
						...noteDraftUpdateSet(payload),
						version: 1,
						baseVersion: null,
						author: input.author ?? null,
						updatedAt: new Date()
					})
					.returning({ id: drafts.id, version: drafts.version, updatedAt: drafts.updatedAt });
				// References ride the materialization transaction under the DRAFT
				// identity.
				await syncFileReferences(
					tx,
					{ type: 'draft', id: createdDraft.id },
					keysFromContentWithMedia(payload.content, payload.coverImage)
				);
				return { noteId: createdNote.id, draft: createdDraft };
			});
			return {
				kind: 'saved',
				draftId: result.draft.id,
				version: result.draft.version,
				noteId: result.noteId,
				updatedAt: result.draft.updatedAt
			};
		} catch (caught) {
			// Placeholder slug collision (extremely unlikely): retry with a new one.
			if (pgErrorCode(caught) === '23505' && attempt < 2) continue;
			if (pgErrorCode(caught) === '23503') {
				return { kind: 'invalid', errors: { topicId: m.admin_notes_edit_err_topic_missing() } };
			}
			throw caught;
		}
	}
	throw new Error('note draft placeholder creation failed');
}

async function updateExistingNoteDraft(
	draft: NoteDraftRow,
	payload: NormalizedNoteDraft,
	input: SaveNoteDraftInput
): Promise<SaveNoteDraftResult> {
	const noteId = draft.refId ?? '';

	// "don't write when the hash is unchanged" - identical payloads never bump the version.
	if (hashRow(draft) === hashNormalized(payload)) {
		return { kind: 'unchanged', draftId: draft.id, version: draft.version, noteId };
	}

	// Autosave throttle: at most one write per draft per 30s. Manual
	// saves bypass it; the client retries from the `retryAfterMs` hint.
	const lastWrite = draft.updatedAt?.getTime() ?? 0;
	const elapsed = Date.now() - lastWrite;
	if (input.autosave && elapsed < DRAFT_THROTTLE_MS) {
		return {
			kind: 'throttled',
			draftId: draft.id,
			version: draft.version,
			noteId,
			retryAfterMs: DRAFT_THROTTLE_MS - elapsed
		};
	}

	// Optimistic lock: the client's base version must still be current.
	if (input.expectedVersion != null && draft.version !== input.expectedVersion) {
		return {
			kind: 'conflict',
			server: { draftId: draft.id, version: draft.version, updatedAt: draft.updatedAt }
		};
	}

	const expected = input.expectedVersion ?? draft.version;
	let updated: { id: string; version: number; updatedAt: Date | null }[];
	try {
		// Content write + reference diff share one transaction; the
		// hash gate above keeps no-op autosaves from re-scanning.
		updated = await db.transaction(async (tx) => {
			const rows = await tx
				.update(drafts)
				.set({
					...noteDraftUpdateSet(payload),
					version: draft.version + 1,
					updatedAt: new Date()
				})
				.where(and(eq(drafts.id, draft.id), eq(drafts.version, expected)))
				.returning({ id: drafts.id, version: drafts.version, updatedAt: drafts.updatedAt });
			if (rows.length > 0) {
				// Draft identity: the working copy's refs never touch the
				// published note's ref set.
				await syncFileReferences(
					tx,
					{ type: 'draft', id: draft.id },
					keysFromContentWithMedia(payload.content, payload.coverImage)
				);
			}
			return rows;
		});
	} catch (caught) {
		if (pgErrorCode(caught) === '23503') {
			return { kind: 'invalid', errors: { topicId: m.admin_notes_edit_err_topic_missing() } };
		}
		throw caught;
	}

	if (updated.length === 0) {
		// Lost the conditional update to a concurrent save.
		const server = await loadNoteDraftById(draft.id);
		return {
			kind: 'conflict',
			server: {
				draftId: server?.id ?? null,
				version: server?.version ?? 0,
				updatedAt: server?.updatedAt ?? null
			}
		};
	}

	return {
		kind: 'saved',
		draftId: updated[0].id,
		version: updated[0].version,
		noteId,
		updatedAt: updated[0].updatedAt
	};
}

/* ── Publish transaction ─────────────────────────────────────────────── */

export type PublishNoteResult =
	| { kind: 'published'; noteId: string }
	| { kind: 'not-found' }
	| { kind: 'invalid'; errors: Record<string, string> }
	| { kind: 'slug-taken' }
	| { kind: 'busy' };

/** Note slugs keep CJK on purpose (the titleSlug rule). */
const NOTE_SLUG_RE = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;

export async function publishNoteDraft(draftId: string): Promise<PublishNoteResult> {
	const draft = await loadNoteDraftById(draftId);
	if (!draft || !draft.refId) return { kind: 'not-found' };

	const [note] = await db.select().from(notes).where(eq(notes.id, draft.refId)).limit(1);
	if (!note) return { kind: 'not-found' };

	const errors: Record<string, string> = {};
	const title = draft.title.trim();
	const slug = (draft.slug ?? '').trim();
	const mood = (draft.mood ?? '').trim();
	if (!title) errors.title = m.admin_editor_err_title_required();
	if (!slug) errors.slug = m.admin_editor_err_slug_required();
	else if (!NOTE_SLUG_RE.test(slug)) errors.slug = m.admin_notes_edit_err_slug_charset();
	else if (slug !== slug.toLowerCase()) errors.slug = m.admin_notes_edit_err_slug_lowercase();
	else if (isReservedNoteSlug(slug)) errors.slug = m.admin_notes_edit_err_slug_reserved();
	else if (isNotePlaceholderSlug(slug)) errors.slug = m.admin_editor_err_slug_reserved_prefix();
	if (!(draft.content ?? '').trim()) errors.content = m.admin_editor_err_content_required();
	if (mood && !(NOTE_MOODS as readonly string[]).includes(mood))
		errors.mood = m.admin_notes_edit_err_bad_mood();
	if (Object.keys(errors).length > 0) return { kind: 'invalid', errors };

	try {
		return await db.transaction(async (tx) => {
			// Lock order notes → drafts (same order as discardNoteDraft) so a
			// publish and a discard on the same target cannot deadlock, and
			// publish the LOCKED draft: a concurrent save landing between the
			// snapshot and this transaction must not be silently lost.
			const [locked] = await tx
				.select()
				.from(notes)
				.where(eq(notes.id, note.id))
				.limit(1)
				.for('update');
			if (!locked) return { kind: 'not-found' as const };

			const [lockedDraft] = await tx
				.select()
				.from(drafts)
				.where(and(eq(drafts.id, draft.id), eq(drafts.refType, 'note')))
				.limit(1)
				.for('update');
			if (!lockedDraft) return { kind: 'not-found' as const };

			// Same guard as posts: an AI translation's working copy cannot be
			// published before the workbench accept step.
			const [unaccepted] = await tx
				.select({ id: translations.id })
				.from(translations)
				.where(and(eq(translations.targetNoteId, locked.id), ne(translations.status, 'accepted')))
				.limit(1);
			if (unaccepted) {
				return {
					kind: 'invalid' as const,
					errors: { form: m.admin_editor_err_translation_not_accepted() } as Record<string, string>
				};
			}

			const finalTitle = lockedDraft.title.trim();
			const finalSlug = (lockedDraft.slug ?? '').trim();
			if (!finalTitle || !finalSlug || !(lockedDraft.content ?? '').trim()) {
				return {
					kind: 'invalid' as const,
					errors: { form: m.admin_editor_err_stale_draft() } as Record<string, string>
				};
			}
			if (
				!NOTE_SLUG_RE.test(finalSlug) ||
				finalSlug !== finalSlug.toLowerCase() ||
				isReservedNoteSlug(finalSlug) ||
				isNotePlaceholderSlug(finalSlug)
			) {
				return {
					kind: 'invalid' as const,
					errors: { slug: m.admin_editor_err_slug_invalid() } as Record<string, string>
				};
			}

			// Slug change: keep the old slug resolvable (single-hop 301 via
			// slug_trackers).
			if (locked.slug !== finalSlug && !isNotePlaceholderSlug(locked.slug)) {
				await tx.insert(slugTrackers).values({
					slug: locked.slug,
					type: 'note',
					lang: locked.lang,
					targetId: locked.id
				});
			}

			await tx
				.update(notes)
				.set({
					title: finalTitle,
					slug: finalSlug,
					topicId: lockedDraft.topicId ?? null,
					mood: lockedDraft.mood ?? null,
					weatherCode: lockedDraft.weatherCode,
					temperatureC: lockedDraft.temperatureC,
					coordinates: lockedDraft.coordinates,
					location: lockedDraft.location,
					coverImage: lockedDraft.coverImage,
					coverAlt: lockedDraft.coverAlt,
					content: lockedDraft.content,
					contentFormat: lockedDraft.contentFormat,
					status: 'published',
					publishedAt: sql`coalesce(${notes.publishedAt}, now())`,
					updatedAt: new Date()
				})
				.where(eq(notes.id, locked.id));

			await tx.delete(drafts).where(eq(drafts.id, lockedDraft.id));

			// The published body's key set is the durable reference set
			// (same transaction as the content write).
			await syncFileReferences(
				tx,
				{ type: 'note', id: locked.id },
				keysFromContentWithMedia(lockedDraft.content, lockedDraft.coverImage)
			);
			// The draft's own refs leave with the draft row (full clear).
			await syncFileReferences(tx, { type: 'draft', id: lockedDraft.id }, []);

			return { kind: 'published' as const, noteId: locked.id };
		});
	} catch (caught) {
		const code = pgErrorCode(caught);
		if (code === '23505') return { kind: 'slug-taken' };
		if (code === '23503')
			return { kind: 'invalid', errors: { topicId: m.admin_notes_topics_err_not_found() } };
		// Deadlock/serialization failures are retryable admin-action conflicts.
		if (code === '40P01' || code === '40001') return { kind: 'busy' };
		throw caught;
	}
}

/* ── Discard ─────────────────────────────────────────────────────────── */

export type DiscardNoteResult =
	| { kind: 'discarded'; noteId: string | null; removedPlaceholder: boolean }
	| { kind: 'not-found' }
	| { kind: 'busy' };

export async function discardNoteDraft(draftId: string): Promise<DiscardNoteResult> {
	try {
		return await db.transaction(async (tx) => {
			const [draft] = await tx
				.select()
				.from(drafts)
				.where(and(eq(drafts.id, draftId), eq(drafts.refType, 'note')))
				.limit(1);
			if (!draft) return { kind: 'not-found' as const };

			if (draft.refId) {
				// Lock order matches publishNoteDraft (notes → drafts).
				const [note] = await tx
					.select({
						id: notes.id,
						status: notes.status,
						publishedAt: notes.publishedAt,
						content: notes.content,
						coverImage: notes.coverImage
					})
					.from(notes)
					.where(eq(notes.id, draft.refId))
					.limit(1)
					.for('update');
				const deleted = await tx
					.delete(drafts)
					.where(eq(drafts.id, draft.id))
					.returning({ id: drafts.id });
				// The draft vanished under us (published concurrently).
				if (deleted.length === 0) return { kind: 'not-found' as const };
				// Revert references to the published body; a placeholder row is
				// deleted right below, so its references must go with it.
				const placeholder = Boolean(note && note.publishedAt == null && note.status === 'draft');
				// The restore-sync heals legacy interim rows written under the
				// target identity before the flip; the full clear then removes this
				// draft's own refs (a draft-only image flips detached inside it).
				await syncFileReferences(
					tx,
					{ type: 'note', id: draft.refId },
					placeholder ? [] : keysFromContentWithMedia(note?.content, note?.coverImage)
				);
				await syncFileReferences(tx, { type: 'draft', id: draft.id }, []);
				let removedPlaceholder = false;
				// A never-published note goes with its draft: notes have no
				// version counter, so "never published" = no publishedAt AND
				// still in the draft status.
				if (note && placeholder) {
					await tx.delete(notes).where(eq(notes.id, note.id));
					removedPlaceholder = true;
				}
				return { kind: 'discarded' as const, noteId: draft.refId, removedPlaceholder };
			}

			const deleted = await tx
				.delete(drafts)
				.where(eq(drafts.id, draft.id))
				.returning({ id: drafts.id });
			if (deleted.length === 0) return { kind: 'not-found' as const };
			await syncFileReferences(tx, { type: 'draft', id: draft.id }, []);
			return { kind: 'discarded' as const, noteId: null, removedPlaceholder: false };
		});
	} catch (caught) {
		const code = pgErrorCode(caught);
		if (code === '40P01' || code === '40001') return { kind: 'busy' };
		throw caught;
	}
}

/* ── Create translation ──────────────────────────────────────────────── */

export type CreateNoteTranslationResult =
	| { kind: 'created'; noteId: string }
	| { kind: 'not-found' }
	| { kind: 'same-lang' }
	| { kind: 'lang-exists' }
	/** No chaining: only a group source can spawn a translation. */
	| { kind: 'not-source' };

/**
 * Manual copy-prefill path for notes (posts parity): create the target row and
 * its working draft from the group source, so the operator can hand-translate
 * without a model. The AI path (`acceptTranslation`) writes the same shapes;
 * this one exists for the "no provider / fix it myself" case.
 *
 * The working copy is a full snapshot (title, slug, topic, mood, weather,
 * coordinates, cover, body) because a notes draft is the authoritative working
 * copy - a missing column would silently publish as an empty field.
 */
export async function createNoteTranslationDraft(
	sourceId: string,
	lang: string,
	author?: string | null
): Promise<CreateNoteTranslationResult> {
	const [source] = await db.select().from(notes).where(eq(notes.id, sourceId)).limit(1);
	if (!source) return { kind: 'not-found' };
	if (source.lang === lang) return { kind: 'same-lang' };
	// Translations always point at the group source; the partial unique index
	// cannot see this, so it stays an application-level rule.
	if (source.translatedFromNoteId) return { kind: 'not-source' };

	const [sibling] = await db
		.select({ id: notes.id })
		.from(notes)
		.where(and(eq(notes.translationGroup, source.translationGroup), eq(notes.lang, lang)))
		.limit(1);
	if (sibling) return { kind: 'lang-exists' };

	// Shared slug: a translation inherits the source slug from birth (the
	// public route resolves "same slug, other language"). A placeholder source
	// has no real slug yet, so the target starts on its own placeholder.
	const inheritedSlug =
		source.slug && !isNotePlaceholderSlug(source.slug) ? source.slug : noteTempSlug();

	try {
		return await db.transaction(async (tx) => {
			const [created] = await tx
				.insert(notes)
				.values({
					title: source.title,
					slug: inheritedSlug,
					lang,
					translationGroup: source.translationGroup,
					translatedFromNoteId: source.id,
					topicId: source.topicId,
					status: 'draft',
					// Context is language-neutral: a translation of the same day
					// keeps its mood/weather/place unless the author edits them.
					mood: source.mood,
					weatherCode: source.weatherCode,
					temperatureC: source.temperatureC,
					coordinates: source.coordinates,
					location: source.location,
					tz: source.tz,
					coverImage: source.coverImage,
					coverAlt: source.coverAlt,
					updatedAt: new Date()
				})
				.returning({ id: notes.id });

			const [translationDraft] = await tx
				.insert(drafts)
				.values({
					refType: 'note',
					refId: created.id,
					title: source.title,
					slug: inheritedSlug,
					topicId: source.topicId,
					mood: source.mood,
					weatherCode: source.weatherCode,
					temperatureC: source.temperatureC,
					coordinates: source.coordinates,
					location: source.location,
					coverImage: source.coverImage,
					coverAlt: source.coverAlt,
					content: source.content,
					contentFormat: source.contentFormat ?? 'markdown',
					version: 1,
					baseVersion: 0,
					author: author ?? null,
					updatedAt: new Date()
				})
				.returning({ id: drafts.id });
			// The copied body (and cover) become this draft's own refs: a later
			// source edit must not orphan an image the draft carries.
			await syncFileReferences(
				tx,
				{ type: 'draft', id: translationDraft.id },
				keysFromContentWithMedia(source.content, source.coverImage)
			);

			return { kind: 'created' as const, noteId: created.id };
		});
	} catch (caught) {
		// Concurrent duplicate: (translation_group, lang) is the arbiter.
		if (pgErrorCode(caught) === '23505') return { kind: 'lang-exists' };
		throw caught;
	}
}

/* ── Row-level settings (never staged in drafts) ─────────────────────── */

export type NoteRowActionResult =
	{ kind: 'ok' } | { kind: 'not-found' } | { kind: 'invalid'; message: string };

/**
 * Status actions: move to private / send to trash / restore from trash. Restore returns
 * the
 * row to `published` when it had been public before (publishedAt is the only
 * durable trace of "was public"), otherwise to `draft` - notes keep no
 * status history.
 */
export async function setNoteStatus(
	noteId: string,
	action: 'private' | 'trash' | 'restore'
): Promise<NoteRowActionResult> {
	const [note] = await db
		.select({ id: notes.id, status: notes.status, publishedAt: notes.publishedAt })
		.from(notes)
		.where(eq(notes.id, noteId))
		.limit(1);
	if (!note) return { kind: 'not-found' };
	const target = actionToStatus(action, note.publishedAt);
	if (note.status === target) return { kind: 'ok' };

	// CAS on the status we read: a concurrent publish/restore must not be
	// overwritten blind.
	const rows = await db
		.update(notes)
		.set({ status: target, updatedAt: new Date() })
		.where(and(eq(notes.id, noteId), eq(notes.status, note.status)))
		.returning({ id: notes.id });
	if (rows.length > 0) return { kind: 'ok' };
	const [again] = await db
		.select({ id: notes.id })
		.from(notes)
		.where(eq(notes.id, noteId))
		.limit(1);
	return again ? { kind: 'ok' } : { kind: 'not-found' };
}

function actionToStatus(action: 'private' | 'trash' | 'restore', publishedAt: Date | null): string {
	if (action === 'private') return 'private';
	if (action === 'trash') return 'trash';
	return publishedAt ? 'published' : 'draft';
}

export async function setNotePin(noteId: string, pinned: boolean): Promise<NoteRowActionResult> {
	const rows = await db
		.update(notes)
		.set({
			// Re-pinning keeps the original instant: pin ordering must not
			// drift on double-clicks.
			pinAt: pinned ? sql`coalesce(${notes.pinAt}, now())` : null,
			updatedAt: new Date()
		})
		.where(eq(notes.id, noteId))
		.returning({ id: notes.id });
	return rows.length > 0 ? { kind: 'ok' } : { kind: 'not-found' };
}

export async function setNoteAllowComment(
	noteId: string,
	allow: boolean
): Promise<NoteRowActionResult> {
	// Conditional on the current value: a repeated toggle is a no-op instead
	// of bumping updated_at.
	const rows = await db
		.update(notes)
		.set({ allowComment: allow, updatedAt: new Date() })
		.where(and(eq(notes.id, noteId), ne(notes.allowComment, allow)))
		.returning({ id: notes.id });
	if (rows.length > 0) return { kind: 'ok' };
	const [again] = await db
		.select({ id: notes.id })
		.from(notes)
		.where(eq(notes.id, noteId))
		.limit(1);
	return again ? { kind: 'ok' } : { kind: 'not-found' };
}

/** Empty string clears the gate; a new value revokes outstanding unlocks
 * automatically (unlock tokens bind the current password-hash fingerprint). */
export async function setNotePassword(
	noteId: string,
	password: string
): Promise<NoteRowActionResult> {
	// Owner decision: new passwords are at least 6 characters.
	// '' still clears; existing shorter hashes keep verifying (this gate is
	// write-side only - the unlock path never rejects a stored password).
	if (password !== '' && password.length < 6) {
		return { kind: 'invalid', message: m.admin_notes_edit_err_pw_short() };
	}
	if (password.length > 200) return { kind: 'invalid', message: m.admin_notes_edit_err_pw_long() };
	const [note] = await db
		.select({ id: notes.id, passwordHash: notes.passwordHash })
		.from(notes)
		.where(eq(notes.id, noteId))
		.limit(1);
	if (!note) return { kind: 'not-found' };
	if (password === '') {
		if (note.passwordHash === null) return { kind: 'ok' };
	} else if (
		note.passwordHash !== null &&
		(await verifyNotePassword(password, note.passwordHash))
	) {
		// Same password: keep the existing hash. Re-salting would revoke every
		// outstanding unlock cookie and burn an argon2 run for nothing
		return { kind: 'ok' };
	}
	const passwordHash = password === '' ? null : await hashNotePassword(password);
	const rows = await db
		.update(notes)
		.set({ passwordHash, updatedAt: new Date() })
		.where(eq(notes.id, noteId))
		.returning({ id: notes.id });
	return rows.length > 0 ? { kind: 'ok' } : { kind: 'not-found' };
}

/** Emotions live in `meta.emotions`; write is fail-closed
 * against the closed 38-token Apple vocabulary. */
export async function setNoteEmotions(
	noteId: string,
	tokens: string[]
): Promise<NoteRowActionResult> {
	const allowed = new Set<string>(NOTE_EMOTIONS);
	if (tokens.some((token) => !allowed.has(token))) {
		return { kind: 'invalid', message: m.admin_notes_edit_err_emotions_invalid() };
	}
	// Dedupe (a repeated checkbox submit may repeat a token) and merge with a
	// single jsonb_set statement: the old read-modify-write could drop a
	// concurrent meta writer. The array literal is built inline because a bound
	// text parameter reached jsonb_set as a JSON *string* (`"[\"a\"]"`), which
	// readers then could not treat as a list; every token is whitelisted above,
	// so the raw fragment carries no user input.
	const unique = [...new Set(tokens)];
	const emotionsJson = sql.raw(`'${JSON.stringify(unique).replaceAll("'", "''")}'::jsonb`);
	const rows = await db
		.update(notes)
		.set({
			meta: sql`jsonb_set(coalesce(${notes.meta}, '{}'::jsonb), '{emotions}', ${emotionsJson})`,
			updatedAt: new Date()
		})
		.where(eq(notes.id, noteId))
		.returning({ id: notes.id });
	return rows.length > 0 ? { kind: 'ok' } : { kind: 'not-found' };
}

/* ── Read helpers for the lists ──────────────────────────────────────── */

/** Notes that already have a pending (unpublished) draft - list badge. */
export async function draftsForNotes(noteIds: string[]): Promise<Set<string>> {
	if (noteIds.length === 0) return new Set();
	const rows = await db
		.select({ refId: drafts.refId })
		.from(drafts)
		.where(and(eq(drafts.refType, 'note'), inArray(drafts.refId, noteIds)));
	return new Set(rows.map((r) => r.refId).filter((id): id is string => id != null));
}

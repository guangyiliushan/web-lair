import { error, fail, redirect } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import { env } from '$env/dynamic/private';
import { db } from '$lib/server/db';
import { aiProviders } from '$lib/server/db/ai';
import { notes, topics } from '$lib/server/db/content';
import { requireAdminRole } from '$lib/server/authz';
import { recordActivity } from '$lib/server/audit';
import { getOption, OPTION_LANGS } from '$lib/server/config/options-registry';
import {
	createNoteTranslationDraft,
	discardNoteDraft,
	isNotePlaceholderSlug,
	loadNoteDraftByNoteId,
	publishNoteDraft,
	saveNoteDraftWork,
	setNoteAllowComment,
	setNoteEmotions,
	setNotePassword,
	setNotePin,
	setNoteStatus,
	type NoteDraftPayload
} from '$lib/server/services/note-drafts';
import { NOTE_MOODS } from '$lib/utils/note-meta';
import { isSafeCoverUrl } from '$lib/utils/excerpt';
import { isUuid } from '$lib/utils/uuid';
import {
	normalizeContentLicenseOverride,
	readLicenseOverrideForm
} from '$lib/utils/content-license';
import { setNoteLicense } from '$lib/server/services/content-license';
import {
	acceptTranslation,
	discardTranslation,
	enqueueTranslationsAfterPublish,
	listCandidatesForGroup,
	requestRetranslation,
	requestTranslation,
	resyncTranslation,
	retryTranslation,
	type GroupCandidate
} from '$lib/server/services/translations';
import { acceptMessage, requestMessage } from '$lib/server/services/translation-error-messages';
import {
	translationPresenceForGroup,
	type TranslationPresenceEntry
} from '$lib/server/services/translation-presence';
import { translationJobState } from '$lib/server/services/translation-job-state';
import { aiReadiness as computeReadiness } from '$lib/server/services/ai-readiness';
import { readBudgetState } from '$lib/server/ai/budget';
import type { PageServerLoad, Actions } from './$types';
import { m } from '$lib/paraglide/messages';

/**
 * Notes editor: the notes row is the published version and is only written by the
 * publish transaction; text editing goes through one `drafts` row per target.
 * Publish parameters and row-level settings (pin_at / allow_comment / password_hash
 * / meta.emotions) travel as ACTION PARAMETERS, never through drafts.
 */

function str(form: FormData, key: string): string {
	return (form.get(key) ?? '').toString();
}

type NoteDraftFormRead =
	| { error: string }
	| {
			noteId: string | null;
			draftId: string | null;
			expectedVersion: number | null;
			lang: string | null;
			payload: NoteDraftPayload;
	  };

/**
 * Shared reader for `save` and `publish`. Both carry the same payload because
 * publish is save→publish inside ONE request: a client-side save followed by a
 * `requestSubmit()` of a hidden form races the two requests, so a first-time
 * publish (no draft row yet) only ever saved - which is how a placeholder-slug
 * draft ended up in the database.
 */
function readNoteDraftForm(form: FormData): NoteDraftFormRead {
	const rawId = str(form, 'id').trim();
	const draftId = str(form, 'draftId').trim();
	const versionRaw = str(form, 'draftVersion').trim();
	const langRaw = str(form, 'lang').trim();
	if (rawId && !isUuid(rawId)) return { error: m.admin_notes_edit_err_bad_id() };
	if (draftId && !isUuid(draftId)) return { error: m.admin_posts_edit_err_bad_draft_id() };
	// Malformed ids must never reach a uuid column (22P02 -> 500).
	const topicIdRaw = str(form, 'topicId').trim();
	if (topicIdRaw && !isUuid(topicIdRaw)) return { error: m.admin_notes_edit_err_bad_topic() };
	// Closed vocabulary write-side guard (notes plan section 8.1).
	const moodRaw = str(form, 'mood').trim();
	if (moodRaw && !(NOTE_MOODS as readonly string[]).includes(moodRaw)) {
		return { error: m.admin_notes_edit_err_bad_mood() };
	}
	// Same URL policy as the reader/DB CHECK: reject instead of silently
	// dropping, so a typo in the cover URL is visible.
	const coverImage = str(form, 'coverImage').trim();
	if (coverImage && !isSafeCoverUrl(coverImage)) {
		return { error: m.admin_notes_edit_err_bad_cover() };
	}
	return {
		noteId: rawId || null,
		draftId: draftId || null,
		// A non-numeric version is treated as "not provided" (mirrors the
		// posts editor).
		expectedVersion: /^\d+$/.test(versionRaw) ? Number(versionRaw) : null,
		lang: (OPTION_LANGS as readonly string[]).includes(langRaw) ? langRaw : null,
		payload: {
			title: str(form, 'title'),
			slug: str(form, 'slug').trim().toLowerCase(),
			topicId: topicIdRaw,
			mood: moodRaw,
			weatherCode: str(form, 'weatherCode').trim(),
			temperatureC: str(form, 'temperatureC'),
			latitude: str(form, 'latitude'),
			longitude: str(form, 'longitude'),
			location: str(form, 'location'),
			coverImage,
			coverAlt: str(form, 'coverAlt').trim(),
			content: str(form, 'content')
		}
	};
}

export const load: PageServerLoad = async ({ url }) => {
	await requireAdminRole();

	const [allTopics, defaultLang] = await Promise.all([
		db
			.select({ id: topics.id, name: topics.name, slug: topics.slug })
			.from(topics)
			.orderBy(topics.sortOrder, topics.name),
		getOption('site.default_lang')
	]);
	const langs: string[] = [...OPTION_LANGS];

	// ?id= loads an existing note; without it this page creates a new note.
	const id = url.searchParams.get('id');
	if (id && !isUuid(id)) error(404, m.admin_notes_edit_err_not_found());

	let note = null;
	let draft = null;
	let translationGroup: string | null = null;
	let translationSource: {
		id: string;
		lang: string;
		title: string;
		content: string | null;
	} | null = null;
	let translationCandidates: GroupCandidate[] = [];
	let translationPresence: Record<string, TranslationPresenceEntry> = {};

	if (id) {
		const [row] = await db.select().from(notes).where(eq(notes.id, id)).limit(1);
		if (!row) error(404, m.admin_notes_edit_err_not_found());
		note = {
			id: row.id,
			nid: row.nid,
			title: row.title,
			slug: row.slug,
			lang: row.lang,
			translatedFromNoteId: row.translatedFromNoteId,
			status: row.status,
			tz: row.tz,
			publishedAt: row.publishedAt,
			pinAt: row.pinAt,
			topicId: row.topicId,
			mood: row.mood,
			weatherCode: row.weatherCode,
			temperatureC: row.temperatureC,
			coordinates: row.coordinates,
			location: row.location,
			coverImage: row.coverImage,
			coverAlt: row.coverAlt,
			content: row.content,
			locked: row.passwordHash !== null,
			allowComment: row.allowComment,
			emotions: Array.isArray(row.meta?.emotions) ? (row.meta.emotions as string[]) : [],
			license: normalizeContentLicenseOverride(row.meta?.license ?? null),
			placeholder: isNotePlaceholderSlug(row.slug),
			createdAt: row.createdAt,
			updatedAt: row.updatedAt
		};

		const [draftRow, sourceRow] = await Promise.all([
			loadNoteDraftByNoteId(row.id),
			// A translation row's own id is never the group source: the drawer
			// and the hreflang set key off the row the group was created from.
			db
				.select({ id: notes.id, lang: notes.lang, title: notes.title, content: notes.content })
				.from(notes)
				.where(
					and(eq(notes.translationGroup, row.translationGroup), isNull(notes.translatedFromNoteId))
				)
				.limit(1)
		]);
		if (draftRow) {
			draft = {
				id: draftRow.id,
				version: draftRow.version,
				title: draftRow.title,
				slug: draftRow.slug,
				topicId: draftRow.topicId,
				mood: draftRow.mood,
				weatherCode: draftRow.weatherCode,
				temperatureC: draftRow.temperatureC,
				coordinates: draftRow.coordinates,
				location: draftRow.location,
				coverImage: draftRow.coverImage,
				coverAlt: draftRow.coverAlt,
				content: draftRow.content,
				updatedAt: draftRow.updatedAt
			};
		}
		translationGroup = row.translationGroup;
		translationSource = sourceRow[0] ?? null;
		[translationCandidates, translationPresence] = await Promise.all([
			listCandidatesForGroup('note', row.translationGroup),
			translationPresenceForGroup('note', row.translationGroup)
		]);
	}

	// Readiness, not "is a provider named": the drawer's Generate has to be able
	// to say *why* it is disabled (provider off, key missing, no model).
	const [aiAssignments, providerRows] = await Promise.all([
		getOption('ai.assignments'),
		db
			.select({
				name: aiProviders.name,
				enabled: aiProviders.enabled,
				apiKeyEnv: aiProviders.apiKeyEnv,
				models: aiProviders.models
			})
			.from(aiProviders)
	]);
	const readiness = computeReadiness({
		providers: providerRows,
		assignments: aiAssignments,
		hasEnv: (name) => Boolean(env[name])
	});

	return {
		headerTitle: m.admin_nav_notes(),
		headerActions: [
			{
				label: m.admin_common_back(),
				iconName: 'arrow-left',
				variant: 'outline',
				href: '/admin/notes'
			},
			// Save/publish live in the admin header (posts parity); the page
			// binds the ids to its autosave/publish handlers.
			{
				label: m.admin_posts_edit_save_draft(),
				iconName: 'device-floppy',
				variant: 'outline',
				actionId: 'notes:edit:save'
			},
			{
				label: m.admin_posts_edit_publish(),
				iconName: 'cloud-upload',
				variant: 'default',
				actionId: 'notes:edit:publish'
			}
		],
		topics: allTopics,
		langs,
		defaultLang,
		note,
		draft,
		translationGroup,
		translationSource,
		translationCandidates,
		translationPresence,
		readiness
	};
};

export const actions: Actions = {
	/**
	 * Autosave (`autosave=1`) and the manual "Save draft" share this action;
	 * conflicts answer 409 so the client refuses to overwrite.
	 */
	save: async ({ request, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		const read = readNoteDraftForm(form);
		if ('error' in read) return fail(400, { message: read.error });

		const result = await saveNoteDraftWork({
			draftId: read.draftId,
			noteId: read.noteId,
			expectedVersion: read.expectedVersion,
			lang: read.lang,
			payload: read.payload,
			author: locals.admin?.userId ?? locals.user?.id ?? null,
			autosave: form.get('autosave') === '1'
		});

		switch (result.kind) {
			case 'saved':
				return {
					saved: true,
					draftId: result.draftId,
					draftVersion: result.version,
					noteId: result.noteId || null,
					updatedAt: result.updatedAt
				};
			case 'unchanged':
				return {
					saved: false,
					reason: result.kind,
					draftId: result.draftId,
					draftVersion: result.version,
					noteId: result.noteId || null
				};
			case 'throttled':
				return {
					saved: false,
					reason: result.kind,
					draftId: result.draftId,
					draftVersion: result.version,
					noteId: result.noteId || null,
					retryAfterMs: result.retryAfterMs
				};
			case 'not-found':
				return fail(404, { message: m.admin_notes_edit_err_not_found() });
			case 'invalid':
				// Graded write-side constraint failure (e.g. a topic deleted while
				// the editor held its id): a form error, not a 500.
				return fail(400, {
					errors: result.errors,
					message: m.admin_notes_edit_err_save_validation()
				});
			case 'conflict':
				return fail(409, {
					conflict: true,
					server: result.server,
					message: m.admin_posts_edit_err_conflict_long()
				});
		}
	},

	/**
	 * Publish in ONE request: persist the working copy and publish
	 * it in the same action. The save is manual, so it bypasses the autosave
	 * throttle and the publish always sees exactly what was posted - the old
	 * two-request flow needed a draft to already exist and left one behind
	 * (placeholder slug) whenever it did not.
	 */
	publish: async ({ request, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		const read = readNoteDraftForm(form);
		if ('error' in read) return fail(400, { message: read.error });
		const author = locals.admin?.userId ?? locals.user?.id ?? null;

		const saved = await saveNoteDraftWork({
			draftId: read.draftId,
			noteId: read.noteId,
			expectedVersion: read.expectedVersion,
			lang: read.lang,
			payload: read.payload,
			author,
			autosave: false
		});
		switch (saved.kind) {
			case 'not-found':
				return fail(404, { message: m.admin_notes_edit_err_not_found() });
			case 'invalid':
				// The save side already graded the fields; keep the draft and
				// surface the errors instead of publishing a stale body.
				return fail(400, {
					errors: saved.errors,
					message: m.admin_notes_edit_err_save_validation()
				});
			case 'conflict':
				return fail(409, {
					conflict: true,
					server: saved.server,
					message: m.admin_posts_edit_err_conflict_long()
				});
			// A manual save must never be throttled; if the window is still closed
			// the publish would ship a stale body, so refuse rather than guess.
			case 'throttled':
				return fail(409, { message: m.admin_posts_edit_err_busy() });
			case 'saved':
			case 'unchanged':
				break;
		}

		const result = await publishNoteDraft(saved.draftId);
		switch (result.kind) {
			case 'published':
				await enqueueTranslationsAfterPublish('note', result.noteId);
				throw redirect(303, `/admin/notes/edit?id=${result.noteId}&published=1`);
			case 'invalid':
				// Publish-side validation keeps the draft (it is still on disk).
				return fail(400, {
					errors: result.errors,
					message: m.admin_posts_edit_err_publish_validation()
				});
			case 'slug-taken':
				return fail(400, { errors: { slug: m.admin_notes_edit_err_slug_taken() } });
			case 'busy':
				return fail(409, { message: m.admin_posts_edit_err_busy() });
			case 'not-found':
				return fail(404, { message: m.admin_posts_edit_err_draft_not_found() });
		}
	},

	/** Explicit discard: a never-published note goes with its draft. */
	discard: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const draftId = str(form, 'draftId').trim();
		if (!draftId || !isUuid(draftId))
			return fail(400, { message: m.admin_posts_edit_err_bad_draft_id() });

		const result = await discardNoteDraft(draftId);
		if (result.kind === 'not-found')
			return fail(404, { message: m.admin_posts_edit_err_draft_not_found() });
		if (result.kind === 'busy') return fail(409, { message: m.admin_posts_edit_err_busy() });
		if (result.removedPlaceholder) throw redirect(303, '/admin/notes?discarded=1');
		if (result.noteId) throw redirect(303, `/admin/notes/edit?id=${result.noteId}&discarded=1`);
		throw redirect(303, '/admin/notes?discarded=1');
	},

	/** Row-level status actions: move to private / move to trash / restore from trash. */
	status: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		const action = str(form, 'action').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		if (action !== 'private' && action !== 'trash' && action !== 'restore') {
			return fail(400, { message: m.admin_notes_edit_err_bad_action() });
		}

		const result = await setNoteStatus(id, action);
		if (result.kind === 'not-found')
			return fail(404, { message: m.admin_notes_edit_err_not_found() });
		if (action === 'trash') throw redirect(303, '/admin/notes?trashed=1');
		throw redirect(
			303,
			`/admin/notes/edit?id=${id}&${action === 'private' ? 'private' : 'restored'}=1`
		);
	},

	/** Pin toggle (publish parameter - never staged in drafts). */
	pin: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		const result = await setNotePin(id, str(form, 'value') === '1');
		if (result.kind === 'not-found')
			return fail(404, { message: m.admin_notes_edit_err_not_found() });
		return { success: true };
	},

	/** Per-note comment switch (publish parameter - never staged). */
	comments: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		const result = await setNoteAllowComment(id, str(form, 'value') === '1');
		if (result.kind === 'not-found')
			return fail(404, { message: m.admin_notes_edit_err_not_found() });
		return { success: true };
	},

	/** Emotions live in meta (fail-closed against the 38-token vocabulary). */
	emotions: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		const tokens = form.getAll('emotions').map((value) => value.toString());
		const result = await setNoteEmotions(id, tokens);
		if (result.kind === 'not-found')
			return fail(404, { message: m.admin_notes_edit_err_not_found() });
		if (result.kind === 'invalid') return fail(400, { message: result.message });
		return { success: true };
	},

	/** License override lives in meta (inherit / none / concrete license). */
	license: async ({ locals, request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		const parsed = readLicenseOverrideForm((name) => form.get(name)?.toString() ?? null);
		if (!parsed.ok) return fail(400, { message: m.admin_license_invalid() });
		const ok = await setNoteLicense(id, parsed.override);
		if (!ok) return fail(404, { message: m.admin_notes_edit_err_not_found() });
		await recordActivity(db, {
			event: 'note.license_update',
			actorId: locals.admin?.userId ?? locals.user?.id ?? null,
			refType: 'note',
			refId: id,
			payload: { override: parsed.override },
			deliver: false
		});
		return { licenseSaved: true };
	},

	/** Password gate arm/disarm ('' clears; a change revokes every unlock). */
	password: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		const password = str(form, 'password');
		const result = await setNotePassword(id, form.get('clear') === '1' ? '' : password);
		if (result.kind === 'not-found')
			return fail(404, { message: m.admin_notes_edit_err_not_found() });
		if (result.kind === 'invalid') return fail(400, { message: result.message });
		return { success: true };
	},

	/* ── Translation drawer ───────────────────────────────────────────────
	 * The same action contract the posts editor exposes; the service layer
	 * already speaks `sourceType: 'note'`, so these are thin validators.
	 */

	/** Queue an AI candidate for one language and answer with its id. */
	requestTranslation: async ({ request, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		const lang = str(form, 'lang').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		if (!(OPTION_LANGS as readonly string[]).includes(lang)) {
			return fail(400, { message: m.admin_posts_edit_target_lang() });
		}
		const result = await requestTranslation({
			sourceType: 'note',
			sourceId: id,
			targetLang: lang,
			manual: true,
			// Attribution rides on the row: the job runs later, in another
			// process, so only this frame knows who asked.
			requestedBy: locals.admin?.userId ?? locals.user?.id ?? null
		});
		switch (result.kind) {
			case 'queued':
			case 'exists':
				return { candidateId: result.id };
			default:
				return fail(400, {
					message: requestMessage(result.kind, 'reason' in result ? result.reason : undefined)
				});
		}
	},

	/** Copy-source path: create a target row + draft the author translates by hand. */
	createTranslation: async ({ request, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		const lang = str(form, 'lang').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		if (!(OPTION_LANGS as readonly string[]).includes(lang)) {
			return fail(400, { message: m.admin_posts_edit_target_lang() });
		}
		const result = await createNoteTranslationDraft(
			id,
			lang,
			locals.admin?.userId ?? locals.user?.id ?? null
		);
		switch (result.kind) {
			case 'created':
				throw redirect(303, `/admin/notes/edit?id=${result.noteId}&translation=1`);
			case 'same-lang':
				return fail(400, { message: m.admin_posts_edit_err_same_lang() });
			case 'lang-exists':
				return fail(400, { message: m.admin_posts_edit_err_lang_exists() });
			case 'not-source':
				return fail(400, { message: m.admin_posts_edit_err_from_source() });
			case 'not-found':
				return fail(404, { message: m.admin_posts_edit_err_not_found() });
		}
	},

	/** This note's translation state: candidates, presence, liveness, budget. */
	translationStatus: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const noteId = str(form, 'noteId').trim();
		const lang = str(form, 'lang').trim();
		if (!noteId || !isUuid(noteId)) {
			return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		}
		const [row] = await db
			.select({ translationGroup: notes.translationGroup })
			.from(notes)
			.where(eq(notes.id, noteId))
			.limit(1);
		if (!row) return fail(404, { message: m.admin_notes_edit_err_not_found() });
		const [candidates, presence, job, budget] = await Promise.all([
			listCandidatesForGroup('note', row.translationGroup),
			translationPresenceForGroup('note', row.translationGroup),
			translationJobState(),
			readBudgetState(db as never).catch(() => null)
		]);
		const current = (OPTION_LANGS as readonly string[]).includes(lang)
			? candidates.find(
					(candidate) => candidate.targetLang === lang && candidate.status === 'draft'
				)
			: undefined;
		return {
			candidates,
			presence,
			job,
			stage: current?.stage ?? null,
			waitingReason: current?.waitingReason ?? null,
			budget: budget
				? {
						paused: budget.paused,
						monthly: budget.monthly,
						spent: budget.spent,
						currency: budget.currency
					}
				: null
		};
	},

	/** Confirm-and-replace a draft target's body with a fresh AI candidate. */
	retranslateDraft: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		const lang = str(form, 'lang').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		if (!(OPTION_LANGS as readonly string[]).includes(lang)) {
			return fail(400, { message: m.admin_posts_edit_target_lang() });
		}
		const result = await requestRetranslation({
			sourceType: 'note',
			sourceId: id,
			targetLang: lang
		});
		switch (result.kind) {
			case 'queued':
				return { candidateId: result.id };
			case 'target-published':
				return fail(409, { message: m.admin_translations_err_target_published() });
			case 'not-found':
				return fail(404, { message: m.admin_notes_edit_err_not_found() });
			case 'same-lang':
				return fail(400, { message: m.admin_posts_edit_err_same_lang() });
			case 'skipped':
				return fail(400, { message: requestMessage('skipped', result.reason) });
		}
	},

	/** Accept a candidate into the language's working copy (never publishes). */
	acceptTranslation: async ({ request, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		const currentId = str(form, 'noteId').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_notes_edit_err_bad_id() });
		const result = await acceptTranslation(id, locals.admin?.userId ?? locals.user?.id ?? null);
		switch (result.kind) {
			case 'accepted':
				return { targetId: result.targetId, isCurrent: result.targetId === currentId };
			case 'not-found':
				return fail(404, { message: m.admin_translations_err_candidate_missing() });
			case 'busy':
				return fail(409, { message: m.admin_posts_edit_err_busy() });
			default:
				return fail(409, { message: acceptMessage(result.kind) });
		}
	},

	retryTranslation: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_translations_err_bad_id() });
		const result = await retryTranslation(id);
		if (result.kind === 'not-found') {
			return fail(404, { message: m.admin_translations_err_candidate_missing() });
		}
		return { success: true };
	},

	discardTranslation: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_translations_err_bad_id() });
		const result = await discardTranslation(id);
		if (result.kind === 'not-found') {
			return fail(404, { message: m.admin_translations_err_candidate_missing() });
		}
		return { success: true };
	},

	resyncTranslation: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id').trim();
		if (!id || !isUuid(id)) return fail(400, { message: m.admin_translations_err_bad_id() });
		const result = await resyncTranslation(id);
		if (result.kind === 'target-published') {
			return fail(409, { message: m.admin_translations_err_resync_published() });
		}
		if (result.kind === 'not-found') {
			return fail(404, { message: m.admin_translations_err_candidate_missing() });
		}
		return { success: true };
	}
};

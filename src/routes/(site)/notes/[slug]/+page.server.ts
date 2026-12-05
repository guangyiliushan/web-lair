import { error, fail, redirect } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { getLocale, localizeHref, locales } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';
import { db } from '$lib/server/db';
import { notes } from '$lib/server/db/content';
import { requireUser } from '$lib/server/authz';
import { getCache } from '$lib/server/cache';
import { rateLimit } from '$lib/server/cache/store';
import { getOption } from '$lib/server/config/options-registry';
import { requestIp } from '$lib/server/security/request-address';
import { geoFromHeaders } from '$lib/server/security/geoip';
import { renderMarkdownToHtml } from '$lib/server/markdown';
import { submitComment } from '$lib/server/services/comments';
import {
	commentDeleteAction,
	commentEditAction,
	commentSubmitResponse,
	readCommentAnchorDraft
} from '$lib/server/services/comments-actions';
import { renderDiscussion } from '$lib/server/services/comment-render';
import { effectiveLicense, loadSiteLicenseSettings } from '$lib/server/services/content-license';
import {
	findVisibleNote,
	getNoteBody,
	getNoteGateRecord,
	getNoteMeta,
	listVisibleGroupVersions,
	listVisibleNoteLanguages,
	type NoteUnlockedMeta
} from '$lib/server/services/notes';
import { visibleNoteCondition } from '$lib/server/services/note-visibility';
import {
	noteGateTtlSeconds,
	noteUnlockCookieName,
	NOTE_GATE_RATE_LIMIT,
	signNoteUnlockToken,
	verifyNotePassword,
	verifyNoteUnlockToken
} from '$lib/server/services/note-gate';
import { findSlugTargetId } from '$lib/server/services/slug-resolver';
import { noteDateLabel } from '$lib/utils/note-date';
import { estimateReadingSeconds } from '$lib/utils/reading-time';
import { firstImageFromMarkdown } from '$lib/utils/excerpt';
import type { Cookies } from '@sveltejs/kit';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

/**
 * Public note detail: the row must exist in the URL's locale and pass
 * the shared visibility condition. A retired slug resolves through
 * slug_trackers with one 301 hop (visibility is re-checked on
 * the target). A missing language version 404s with a hint listing the
 * languages that do have the slug - never an automatic fallback.
 *
 * Password-gated rows render the public shell (title + gate form) only;
 * `findVisibleNote` already withholds body AND diary metadata, and the body
 * is re-read through `getNoteBody` only after the unlock cookie verifies.
 */
export const load: PageServerLoad = async ({ cookies, locals, params, url }) => {
	const lang = getLocale();
	const { slug } = params;
	// One timestamp for both visibility checks (mirrors the posts detail
	// page): a boundary row cannot be hidden here yet listed as available
	// in the hint query.
	const now = new Date();
	const siteTz = await getOption('site.timezone');

	const note = await findVisibleNote(lang, slug, now);
	if (!note) {
		// Slug fallback chain: a retired slug resolves through slug_trackers
		// (single hop - trackers point at the row id). An invisible, missing
		// or self-referencing target is a plain 404: never redirect into
		// hidden content or a loop.
		const trackedId = await findSlugTargetId('note', lang, slug);
		if (trackedId) {
			const [target] = await db
				.select({ slug: notes.slug })
				.from(notes)
				.where(and(eq(notes.id, trackedId), eq(notes.lang, lang), visibleNoteCondition(now)))
				.limit(1);
			if (target && target.slug !== slug) {
				// Preserve the original query string (tracking params etc.).
				redirect(
					301,
					localizeHref(`/notes/${target.slug}${url.search}`, {
						locale: lang as (typeof locales)[number]
					})
				);
			}
		}

		const others = await listVisibleNoteLanguages(slug, lang, now);
		const order = locales as readonly string[];
		if (others.length > 0) {
			const available = [...new Set(others)]
				.filter((tag) => order.includes(tag))
				.sort((a, b) => order.indexOf(a) - order.indexOf(b))
				.map((tag) => ({
					lang: tag,
					href: localizeHref(`/notes/${slug}`, { locale: tag as (typeof locales)[number] })
				}));
			error(404, { message: m.error_note_language_hint(), available });
		}
		error(404, 'Not found');
	}

	// Unlock state: the cookie token is verified against the CURRENT stored hash, so
	// a password change revokes it. Verified unlocks re-read the body AND the diary
	// metadata server-side; re-reading only the body leaves mood/weather permanently
	// missing from the SSR page.
	let unlocked = false;
	let unlockedBody: string | null = null;
	let unlockedMeta: NoteUnlockedMeta | null = null;
	if (note.locked) {
		unlocked = await isUnlockVerified(cookies, note.id, now);
		if (unlocked) {
			[unlockedBody, unlockedMeta] = await Promise.all([
				getNoteBody(note.id),
				getNoteMeta(note.id)
			]);
		}
	}

	const body = note.locked ? (unlocked ? (unlockedBody ?? '') : '') : (note.content ?? '');
	// Locked-but-not-unlocked rows keep every field withheld (findVisibleNote
	// already nulled them); unlocked rows read them from the verified pass.
	const meta: NoteUnlockedMeta | null = note.locked
		? unlockedMeta
		: {
				tz: note.tz,
				mood: note.mood,
				emotions: note.emotions,
				weatherCode: note.weatherCode,
				temperatureC: note.temperatureC,
				coordinates: note.coordinates,
				location: note.location,
				coverImage: note.coverImage,
				coverAlt: note.coverAlt
			};
	// hreflang set: every visible language of the translation group, in
	// locale order - self included; x-default stays deferred.
	const localeOrder = locales as readonly string[];
	const siblings = await listVisibleGroupVersions(note.translationGroup, now);
	const alternates = siblings
		.filter((sibling) => localeOrder.includes(sibling.lang))
		.sort((a, b) => localeOrder.indexOf(a.lang) - localeOrder.indexOf(b.lang))
		.map((sibling) => ({ lang: sibling.lang, path: `/notes/${sibling.slug}` }));
	// The switcher needs the same list plus the group's source marker. A
	// malformed group without a source simply carries no "original" badge.
	const sourceRowId = siblings.find((sibling) => sibling.isSource)?.id ?? null;
	const translations = siblings
		.slice()
		.sort((a, b) => localeOrder.indexOf(a.lang) - localeOrder.indexOf(b.lang))
		.filter((sibling) => localeOrder.includes(sibling.lang))
		.map((sibling) => ({
			lang: sibling.lang,
			path: `/notes/${sibling.slug}`,
			isSource: sibling.id === sourceRowId
		}));

	// Viewer state for the comment section: guests get a login link with a return
	// path; gated rows only render the section after an unlock. The site-wide switch
	// narrows the per-note row; existing approved rows stay readable when either
	// switch is off.
	const user = locals.user;
	const emailVerified = Boolean(user?.emailVerified);
	const open = !note.locked || unlocked;
	const [commentsEnabled, privacy, licenseSettings] = await Promise.all([
		getOption('comments.enabled'),
		getOption('comments.privacy'),
		loadSiteLicenseSettings()
	]);
	const showCountry = privacy.enabled && privacy.collectCountry && privacy.showCountry;
	const commentsOpen = commentsEnabled && note.allowComment && open;
	const canComment = Boolean(user) && emailVerified && commentsOpen;
	const loginUrl = user
		? null
		: `/login?redirectTo=${encodeURIComponent(url.pathname + url.search)}`;

	// Open threads own the render: the block directory and segment marks come from
	// the same tree the reader gets. A closed-but-unlocked thread still renders so
	// approved comments survive the switch; a locked diary has no body, so the plain
	// renderer path stays empty.
	const rendered = open
		? await renderDiscussion({
				markdown: body,
				targetType: 'note',
				targetId: note.id,
				viewerId: user?.id ?? null,
				showCountry
			})
		: null;
	const html = rendered ? rendered.html : body ? await renderMarkdownToHtml(body) : '';
	// One estimate shared by the progress rail and Article JSON-LD.
	const readingSeconds = estimateReadingSeconds(html);

	// Explicit cover only: an auto-promoted body image would render twice
	// (hero + inline). When the author picked the body's own first image the
	// body stays the single place it appears.
	const cover = note.locked ? (unlockedMeta?.coverImage ?? null) : note.coverImage;
	const coverAlt = note.locked ? (unlockedMeta?.coverAlt ?? null) : note.coverAlt;
	const heroImage = cover && cover !== firstImageFromMarkdown(body) ? cover : null;
	// Site default + this row's override. A translation with no explicit
	// override inherits the group source's override before falling back to the
	// site default. The page renders the result in the footer or header meta row.
	const license = effectiveLicense(licenseSettings, note.license ?? note.sourceLicense);

	return {
		seo: {
			path: `/notes/${note.slug}`,
			alternates,
			image: heroImage,
			imageAlt: heroImage ? coverAlt : null
		},
		license,
		licensePlacement: licenseSettings.placement,
		note: {
			id: note.id,
			slug: note.slug,
			lang: note.lang,
			title: note.title,
			date: noteDateLabel(note.publishedAt, meta?.tz ?? null, siteTz),
			publishedAt: note.publishedAt?.toISOString() ?? null,
			mood: meta?.mood ?? null,
			emotions: meta?.emotions ?? null,
			weatherCode: meta?.weatherCode ?? null,
			temperatureC: meta?.temperatureC ?? null,
			location: meta?.location ?? null,
			coverImage: heroImage,
			coverAlt: heroImage ? coverAlt : null,
			pinAt: note.pinAt,
			topic: note.topic
		},
		html,
		headings: rendered ? rendered.headings : [],
		readingSeconds,
		translations,
		gate: { locked: note.locked, unlocked },
		viewer: {
			emailVerified,
			canComment,
			loginUrl,
			privacyNotice: true,
			commentsClosed: !commentsOpen,
			countryOptIn: showCountry
		},
		discussion:
			rendered && (commentsOpen || rendered.discussion.visibleCount > 0)
				? rendered.discussion
				: null
	};
};

function clientIp(event: RequestEvent): string {
	try {
		return event.getClientAddress() ?? '';
	} catch {
		return '';
	}
}

/**
 * Verify this request's unlock cookie for one row against the CURRENT stored
 * hash (a password change revokes outstanding unlocks). Shared by the page
 * load and the comment actions so both layers agree on what "unlocked"
 * means.
 */
async function isUnlockVerified(cookies: Cookies, noteId: string, now: Date): Promise<boolean> {
	const token = cookies.get(noteUnlockCookieName(noteId));
	if (!token) return false;
	const gate = await getNoteGateRecord(noteId);
	return Boolean(
		gate?.passwordHash && verifyNoteUnlockToken(noteId, gate.passwordHash, token, now)
	);
}

/**
 * Unlock action: the password is verified against the stored hash, then an
 * HMAC-signed cookie is set for this row only. The rate limit counts FAILED
 * attempts (a correct password never eats the budget) and shares the
 * platform limiter's fail-open contract.
 */
async function handleUnlock(event: RequestEvent) {
	const lang = getLocale();
	const { slug } = event.params;
	const now = new Date();
	const note = await findVisibleNote(lang, slug, now);
	if (!note || !note.locked) return fail(404, { message: m.notes_unlock_unavailable() });

	const form = await event.request.formData();
	const password = form.get('password')?.toString() ?? '';
	const gate = await getNoteGateRecord(note.id);

	if (!gate?.passwordHash || !(await verifyNotePassword(password, gate.passwordHash))) {
		const rate = await rateLimit(
			getCache(),
			`limits:note-gate:${clientIp(event)}`,
			NOTE_GATE_RATE_LIMIT.limit,
			NOTE_GATE_RATE_LIMIT.windowSeconds
		);
		if (!rate.allowed) return fail(429, { message: m.notes_unlock_limited() });
		if (rate.count === 0) {
			// rateLimit() fail-open signature (the store threw): deliberate
			// per the platform contract, but never silently.
			console.warn('[note-gate] rate limiter store unavailable; failing open');
		}
		return fail(403, { message: m.notes_unlock_wrong() });
	}

	const ttlSeconds = await noteGateTtlSeconds();
	const token = signNoteUnlockToken(
		note.id,
		gate.passwordHash,
		Math.floor(now.getTime() / 1000) + ttlSeconds
	);
	event.cookies.set(noteUnlockCookieName(note.id), token, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: event.url.protocol === 'https:',
		maxAge: ttlSeconds
	});
	// The browser replaces the document query with the action suffix (`?/unlock`),
	// so `event.url.search` is never the original query; redirect to the clean
	// canonical URL or the action suffix lands in the address bar.
	redirect(
		303,
		localizeHref(`/notes/${note.slug}`, {
			locale: lang as (typeof locales)[number]
		})
	);
}

/**
 * Locked-diary gate shared by the reader write actions (submit / edit / delete):
 * the note must be visible and either unlocked or carrying a valid unlock cookie;
 * everything else stays fail-closed.
 */
async function resolveGatedNote(event: RequestEvent, now: Date) {
	const lang = getLocale();
	const note = await findVisibleNote(lang, event.params.slug, now);
	if (!note) return null;
	const unlockVerified = !note.locked || (await isUnlockVerified(event.cookies, note.id, now));
	return unlockVerified ? { note, unlockVerified } : null;
}

/**
 * Shared submit path for the comment/reply actions (mirrors the posts
 * detail page): the target is resolved from the URL slug server-side, and
 * the service re-validates it authoritatively.
 */
async function handleSubmit(event: RequestEvent, isReply: boolean) {
	const user = requireUser();
	if (!user.emailVerified) {
		return fail(403, { message: m.comment_verify_hint() });
	}

	const form = await event.request.formData();
	const text = form.get('text')?.toString() ?? '';
	const parentId = isReply ? (form.get('parentId')?.toString() ?? null) : null;

	const now = new Date();
	const lang = getLocale();
	// Resolve the target ourselves so the gate state is known before the service
	// re-validates: an unlocked gated row is commentable, everything else stays
	// fail-closed.
	const gate = await resolveGatedNote(event, now);
	if (!gate) return fail(404, { message: m.comment_error_unavailable() });

	// Anchors belong to roots: replies never carry one, even if the
	// form smuggles the fields in.
	const anchorRead = isReply ? ({ kind: 'none' } as const) : readCommentAnchorDraft(form);
	if (anchorRead.kind === 'invalid') return fail(400, { message: m.comment_error_generic() });

	const profile = event.locals.profile;
	const result = await submitComment({
		targetType: 'note',
		targetId: gate.note.id,
		lang,
		unlockVerified: gate.unlockVerified,
		parentId,
		anchor: anchorRead.kind === 'ok' ? anchorRead.draft : null,
		text,
		user,
		author: profile?.displayName ?? user.name ?? 'Reader',
		avatar: profile?.avatarUrl ?? user.image ?? null,
		ip: requestIp(event.getClientAddress),
		geo: geoFromHeaders(event.request.headers),
		showCountry: form.get('showCountry') !== null,
		now
	});

	return commentSubmitResponse(result, event);
}

export const actions = {
	unlock: handleUnlock,
	comment: (event) => handleSubmit(event, false),
	reply: (event) => handleSubmit(event, true),
	// The reader write actions keep the locked-diary gate as a page-level UX layer;
	// the authoritative gate is the ownership CAS in the service. Auth runs first so
	// anonymous requests get the login redirect, not a 404 that pretends the note is
	// gone.
	edit: async (event) => {
		requireUser();
		if (!(await resolveGatedNote(event, new Date()))) {
			return fail(404, { message: m.comment_error_unavailable() });
		}
		return commentEditAction(event);
	},
	delete: async (event) => {
		requireUser();
		if (!(await resolveGatedNote(event, new Date()))) {
			return fail(404, { message: m.comment_error_unavailable() });
		}
		return commentDeleteAction(event);
	}
} satisfies Actions;

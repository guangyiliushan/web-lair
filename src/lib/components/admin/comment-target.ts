import { localizeHref, locales } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';

/**
 * Admin comment-queue target display: resolve the
 * exclusive-arc target of a queue row into a type label, a human title and a
 * best-effort front link. Admin-only: the type labels come from the message
 * catalog (A2) - it lives next to the admin components so
 * site code does not grow a second copy.
 */
export type CommentTargetKind = 'post' | 'note' | 'page';

export interface CommentTargetRow {
	postId: string | null;
	postTitle: string | null;
	postSlug: string | null;
	postLang: string | null;
	noteId: string | null;
	noteTitle: string | null;
	noteSlug: string | null;
	noteLang: string | null;
	pageId: string | null;
	pageTitle: Partial<Record<string, string>> | null;
	pageSlug: string | null;
	/** Comment language: page threads carry it; post/note rows are NULL. */
	lang: string | null;
}

export interface CommentTargetDisplay {
	label: string;
	title: string;
	/** Front link; null when the row has no slug yet (best effort). */
	href: string | null;
}

// Message getters, not pre-evaluated strings: the locale resolves per request.
const LABELS: Record<CommentTargetKind, () => string> = {
	post: m.admin_nav_posts,
	note: m.admin_nav_notes,
	page: m.admin_nav_pages
};

/**
 * Locale fallback order for the pages jsonb title: the repo's language order
 * (paraglide `locales`), so it cannot drift from the site configuration.
 */
function firstText(value: Partial<Record<string, string>> | null): string | null {
	if (!value) return null;
	for (const locale of locales) {
		const text = value[locale];
		if (text) return text;
	}
	return null;
}

/** Keep a short id hint: it is the only manual-location clue for a torn arc. */
function missingTitle(id: string): string {
	return m.admin_comments_unknown_target({ id: id.slice(0, 8) });
}

/**
 * Content pages resolve (lang, slug): link with the row's own language so the
 * admin cookie locale cannot hijack the target.
 */
function frontHref(path: string, lang: string | null): string {
	if (lang && (locales as readonly string[]).includes(lang)) {
		return localizeHref(path, { locale: lang as (typeof locales)[number] });
	}
	return path;
}

export function commentTargetDisplay(entry: CommentTargetRow): CommentTargetDisplay | null {
	if (entry.postId) {
		return {
			label: LABELS.post(),
			title: entry.postTitle ?? missingTitle(entry.postId),
			href: entry.postSlug ? frontHref(`/posts/${entry.postSlug}`, entry.postLang) : null
		};
	}
	if (entry.noteId) {
		return {
			label: LABELS.note(),
			title: entry.noteTitle ?? missingTitle(entry.noteId),
			href: entry.noteSlug ? frontHref(`/notes/${entry.noteSlug}`, entry.noteLang) : null
		};
	}
	if (entry.pageId) {
		return {
			label: LABELS.page(),
			title: firstText(entry.pageTitle) ?? missingTitle(entry.pageId),
			// The page row carries every locale: link the comment's own
			// language version so the admin cookie locale cannot hijack it.
			href: entry.pageSlug ? frontHref(`/${entry.pageSlug}`, entry.lang) : null
		};
	}
	return null;
}

import { drawerStateFor } from './translation-drawer-state.ts';

/**
 * One language slot in an editor's language ruler. The algebra lives here so
 * the posts and notes editors cannot disagree about ordering, the source slot
 * or which languages are missing; the copy (`en·Published`) stays in the page,
 * which owns the message catalogue.
 */
export type LangCell = {
	lang: string;
	kind: 'current' | 'sibling' | 'missing';
	id: string | null;
	status: string | null;
};

/**
 * One cell per supported language. The group source always leads; the rest
 * follow alphabetically so the ruler never reorders itself as translations
 * appear. A row outside the option list (legacy data) still gets its slot.
 */
export function buildLangCells(input: {
	langs: readonly string[];
	currentLang: string;
	sourceLang: string;
	presence: Record<string, { targetId: string; status: string }>;
	/** The row being edited; its chip is `current` rather than a sibling. */
	current?: { id: string | null; status: string | null };
}): LangCell[] {
	const order = [...input.langs];
	if (!order.includes(input.currentLang)) order.push(input.currentLang);
	if (!order.includes(input.sourceLang)) order.push(input.sourceLang);
	order.sort((a, b) => {
		if (a === input.sourceLang) return -1;
		if (b === input.sourceLang) return 1;
		return a.localeCompare(b, 'en');
	});
	return order.map<LangCell>((lang) => {
		if (lang === input.currentLang) {
			return {
				lang,
				kind: 'current',
				id: input.current?.id ?? null,
				status: input.current?.status ?? null
			};
		}
		const presence = input.presence[lang];
		return presence
			? { lang, kind: 'sibling', id: presence.targetId, status: presence.status }
			: { lang, kind: 'missing', id: null, status: null };
	});
}

/**
 * The ruler's status dot reads the same state the drawer opens on, so a chip
 * and its drawer cannot disagree. An empty string means "no dot at all".
 */
export function chipDotClass(input: {
	lang: string;
	presence: Record<string, { status: string; hasContent: boolean }>;
	candidates: Array<{
		targetLang: string;
		status: string;
		content: string | null;
		error: string | null;
	}>;
}): string {
	const state = drawerStateFor({
		lang: input.lang,
		presence: input.presence,
		candidates: input.candidates
	});
	if (state === 'failed') return 'bg-destructive';
	if (state === 'candidate' || state === 'published') return 'bg-primary-text';
	if (state === 'queued' || state === 'draft') return 'bg-muted-foreground/50';
	return '';
}

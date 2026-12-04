/**
 * Reading-time estimate for rendered article HTML. The reader progress rail
 * and the Article JSON-LD `timeRequired` share this one number, so the tooltip
 * and the search result never disagree. CJK text reads by character
 * (~400/min), other text by word (~220/min); code blocks are stripped first.
 */

export const CJK_CHARS_PER_MINUTE = 400;
export const WORDS_PER_MINUTE = 220;
/** A short note still reads as "under a minute", never 0. */
export const MIN_READING_SECONDS = 30;

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/gu;
const CODE_BLOCK = /<(pre|script|style)\b[\s\S]*?<\/\1>/gi;
const TAG = /<[^>]*>/g;
const ENTITY = /&(?:[a-z][a-z0-9]+|#\d+|#x[0-9a-f]+);/gi;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Whole seconds a reader needs for `html`; tags and code blocks never count. */
export function estimateReadingSeconds(html: string): number {
	const text = html.replace(CODE_BLOCK, ' ').replace(TAG, ' ').replace(ENTITY, ' ');
	const cjk = text.match(CJK)?.length ?? 0;
	const words = text
		.replace(CJK, ' ')
		.split(/\s+/)
		.filter((token) => WORD_CHAR.test(token)).length;
	const minutes = cjk / CJK_CHARS_PER_MINUTE + words / WORDS_PER_MINUTE;
	return Math.max(MIN_READING_SECONDS, Math.round(minutes * 60));
}

/** schema.org `timeRequired` as an ISO 8601 duration (minute precision). */
export function toIsoDuration(seconds: number): string {
	const minutes = Math.max(1, Math.round(seconds / 60));
	return `PT${minutes}M`;
}

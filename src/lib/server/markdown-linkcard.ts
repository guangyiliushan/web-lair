import { createHash } from 'node:crypto';
import { parse as parseHtml } from 'parse5';
import { cached, type CacheStore } from '$lib/server/cache/store';
import { fetchUnit, LinkFetchError, type FetchUnitDeps } from '$lib/server/links/fetch';
import { extractOpenGraph } from '$lib/server/projects/import-url';
import {
	isPrivateAddress,
	isPrivateHost,
	resolvePublicAddresses,
	type ResolvedAddress
} from '$lib/server/security/ssrf-guard';

/**
 * Link-card metadata: the server half of the generic `!` embed fallback
 * (title from alt, zero requests until the card is enriched).
 * One guarded GET per URL through the links fetch unit (https only, manual
 * redirects re-validated per hop, connection pinning, one total deadline,
 * streaming byte cap), a whitelist projection of the OpenGraph fields, and a
 * cache-aside layer that only stores successful results. Every failure is a
 * typed reason, never a throw: callers answer 204 like `/api/embed-meta`.
 */

const MAX_URL_LENGTH = 2048;
const MAX_TITLE_LENGTH = 300;
const MAX_DESCRIPTION_LENGTH = 1000;
const MAX_SITE_NAME_LENGTH = 100;
const MAX_IMAGE_URL_LENGTH = 2048;
const DEFAULT_TIMEOUT_MS = 3_000;
const DEFAULT_MAX_BYTES = 256 * 1024;
const DEFAULT_TTL_SECONDS = 86_400;
const USER_AGENT = 'web-lair-link-card/0.0.1';

/** Whitelisted projection: unknown page fields never reach the client. */
export interface LinkCardMetadata {
	url: string;
	title: string;
	description?: string;
	siteName?: string;
	imageUrl?: string;
}

export type LinkCardFailureReason =
	| 'invalid-url'
	| 'blocked'
	| 'timeout'
	| 'network'
	| 'not-html'
	| 'too-large'
	| 'not-found'
	| 'parse';

export type LinkCardFetchResult =
	{ ok: true; metadata: LinkCardMetadata } | { ok: false; reason: LinkCardFailureReason };

export interface LinkCardOptions {
	/** Total deadline for the whole fetch unit. */
	timeoutMs?: number;
	/** Streaming body cap; truncation is not a failure by itself. */
	maxBytes?: number;
	/** Cache TTL for successful metadata. */
	ttlSeconds?: number;
	/** Cache injection (tests); defaults to the process-wide store. */
	cache?: CacheStore;
	/** Transport/resolver injection (tests); defaults to the SSRF guard. */
	deps?: FetchUnitDeps;
}

/** Pure URL gate: https only, no credentials, non-empty host, bounded length. */
export function normalizeLinkCardUrl(raw: string): URL | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return null;
	}
	if (parsed.protocol !== 'https:') return null;
	if (parsed.username !== '' || parsed.password !== '') return null;
	if (parsed.hostname.length === 0) return null;
	if (parsed.href.length > MAX_URL_LENGTH) return null;
	return parsed;
}

export interface LinkCardProjection {
	title?: string;
	description?: string;
	siteName?: string;
	imageUrl?: string;
}

/**
 * Pure HTML → card projection. Text fields strip control/bidi characters and
 * collapse whitespace; length caps are code-point safe. Images must resolve to
 * an absolute http(s) URL (javascript:/data: are dropped).
 */
export function projectLinkCardMetadata(html: string, baseUrl: string | URL): LinkCardProjection {
	const og = extractOpenGraph(html);
	const title = cleanText(og.title, MAX_TITLE_LENGTH);
	const description = cleanText(og.description, MAX_DESCRIPTION_LENGTH);
	const siteName = extractSiteName(html);
	const imageUrl = resolveHttpImage(og.icon, baseUrl);
	return {
		...(title ? { title } : {}),
		...(description ? { description } : {}),
		...(siteName ? { siteName } : {}),
		...(imageUrl ? { imageUrl } : {})
	};
}

export async function fetchLinkCardMetadata(
	rawUrl: string,
	options: LinkCardOptions = {}
): Promise<LinkCardFetchResult> {
	const normalized = normalizeLinkCardUrl(rawUrl);
	if (!normalized) return { ok: false, reason: 'invalid-url' };

	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
	const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
	const requestUrl = normalized.href;
	const cacheKey = `linkcard:${createHash('sha1').update(requestUrl).digest('hex')}`;

	// `cached` fail-opens on cache reads and only stores non-null values, so a
	// failed fetch is never cached — the closure carries the reason out.
	let failure: LinkCardFetchResult | null = null;
	try {
		const store = options.cache ?? (await import('$lib/server/cache')).getCache();
		const metadata = await cached<LinkCardMetadata | null>(
			store,
			cacheKey,
			ttlSeconds,
			async () => {
				const result = await loadMetadata(requestUrl, { timeoutMs, maxBytes, deps: options.deps });
				if (!result.ok) {
					failure = result;
					return null;
				}
				return result.metadata;
			}
		);
		if (metadata) return { ok: true, metadata };
		return failure ?? { ok: false, reason: 'network' };
	} catch {
		return { ok: false, reason: 'network' };
	}
}

/**
 * Route-shaped response helper (the route itself stays untouched):
 * missing `url` → 400; success → 200 JSON + cache-control; every failure → 204.
 */
export async function handleLinkCardRequest(
	requestUrl: URL,
	options: LinkCardOptions = {}
): Promise<Response> {
	const raw = requestUrl.searchParams.get('url');
	if (raw === null) {
		return new Response(JSON.stringify({ error: 'missing url' }), {
			status: 400,
			headers: { 'content-type': 'application/json', 'x-content-type-options': 'nosniff' }
		});
	}
	const result = await fetchLinkCardMetadata(raw, options);
	if (!result.ok) return new Response(null, { status: 204 });
	const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
	return new Response(JSON.stringify(result.metadata), {
		status: 200,
		headers: {
			'content-type': 'application/json',
			'cache-control': `public, max-age=${ttlSeconds}`,
			'x-content-type-options': 'nosniff'
		}
	});
}

interface LoadContext {
	timeoutMs: number;
	maxBytes: number;
	deps?: FetchUnitDeps;
}

async function loadMetadata(url: string, context: LoadContext): Promise<LinkCardFetchResult> {
	try {
		// fetchUnit already arms AbortSignal.timeout, but a transport that ignores
		// its signal would still hang this request; the outer race makes the
		// deadline unconditional (and keeps the never-throw contract).
		const page = await withDeadline(
			fetchUnit(
				url,
				{
					userAgent: USER_AGENT,
					timeoutMs: context.timeoutMs,
					maxBytes: context.maxBytes,
					wantBody: true
				},
				guardedDeps(context.deps)
			),
			context.timeoutMs
		);

		if (page.status === 404 || page.status === 410) return { ok: false, reason: 'not-found' };
		if (page.status < 200 || page.status >= 300) return { ok: false, reason: 'network' };
		if (!isHtmlContentType(page.contentType)) return { ok: false, reason: 'not-html' };
		if (!page.body) return { ok: false, reason: 'parse' };

		const html = decodeHtml(page.body, page.contentType);
		const projected = projectLinkCardMetadata(html, page.finalUrl);
		const hasMetadata = Boolean(
			projected.title || projected.description || projected.siteName || projected.imageUrl
		);
		// Truncation is a cap, not a failure: a page that still yielded metadata
		// is fine. Only "cut at maxBytes and nothing usable parsed" is too-large.
		if (page.truncated && !hasMetadata) return { ok: false, reason: 'too-large' };

		const hostname = hostnameOf(page.finalUrl) ?? hostnameOf(url) ?? '';
		return {
			ok: true,
			metadata: {
				url,
				title: projected.title ?? projected.siteName ?? hostname,
				...(projected.description ? { description: projected.description } : {}),
				...(projected.siteName ? { siteName: projected.siteName } : {}),
				...(projected.imageUrl ? { imageUrl: projected.imageUrl } : {})
			}
		};
	} catch (error) {
		return { ok: false, reason: classifyFailure(error) };
	}
}

/** Wraps the injected resolver so private answers fail closed as `blocked`. */
function guardedDeps(deps: FetchUnitDeps | undefined): FetchUnitDeps {
	const resolve = deps?.resolveHost ?? resolvePublicAddresses;
	return {
		fetch: deps?.fetch,
		resolveHost: async (host: string): Promise<ResolvedAddress[] | null> => {
			if (isPrivateHost(host)) return null;
			const addresses = await resolve(host);
			if (!addresses || addresses.length === 0) return null;
			if (addresses.some((entry) => isPrivateAddress(entry.address))) return null;
			return addresses;
		}
	};
}

function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new DOMException('link card fetch timed out', 'TimeoutError')),
			timeoutMs
		);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				reject(error);
			}
		);
	});
}

function classifyFailure(error: unknown): LinkCardFailureReason {
	if (isTimeoutError(error)) return 'timeout';
	if (error instanceof LinkFetchError) {
		if (error.code === 'ssrf' || error.code === 'non-https') return 'blocked';
		if (error.code === 'bad-url') return 'invalid-url';
		return 'network';
	}
	return 'network';
}

function isTimeoutError(error: unknown, depth = 0): boolean {
	if (depth > 3 || error === null || typeof error !== 'object') return false;
	const name = (error as { name?: unknown }).name;
	if (name === 'TimeoutError' || name === 'AbortError') return true;
	const code = (error as { code?: unknown }).code;
	if (
		code === 'ETIMEDOUT' ||
		code === 'UND_ERR_CONNECT_TIMEOUT' ||
		code === 'UND_ERR_HEADERS_TIMEOUT' ||
		code === 'UND_ERR_BODY_TIMEOUT'
	) {
		return true;
	}
	const cause = (error as { cause?: unknown }).cause;
	return cause !== undefined && isTimeoutError(cause, depth + 1);
}

function isHtmlContentType(contentType: string | null): boolean {
	if (!contentType) return true;
	return /^text\/html\b/i.test(contentType) || /^application\/xhtml\+xml\b/i.test(contentType);
}

/** Same charset policy as the projects import scraper (header, then meta). */
function decodeHtml(bytes: Uint8Array, contentType: string | null): string {
	let charset = /charset=["']?([\w-]+)/i.exec(contentType ?? '')?.[1];
	if (!charset) {
		const head = new TextDecoder('utf-8').decode(bytes.subarray(0, 2048));
		charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
	}
	try {
		return new TextDecoder(charset ?? 'utf-8').decode(bytes);
	} catch {
		return new TextDecoder('utf-8').decode(bytes);
	}
}

interface HtmlNode {
	nodeName: string;
	tagName?: string;
	attrs?: { name: string; value: string }[];
	childNodes?: HtmlNode[];
}

/**
 * `extractOpenGraph` exposes title/description/image only; site name has to be
 * read from the same parse5 tree. Iterative (a recursive walk overflowed on
 * deep markup in the import scraper).
 */
function extractSiteName(html: string): string | undefined {
	let document: HtmlNode;
	try {
		document = parseHtml(html) as unknown as HtmlNode;
	} catch {
		return undefined;
	}
	const stack: HtmlNode[] = [document];
	while (stack.length > 0) {
		const node = stack.pop() as HtmlNode;
		if (node.tagName === 'meta' && Array.isArray(node.attrs)) {
			const attr = (name: string): string | undefined =>
				node.attrs?.find((entry) => entry.name === name)?.value;
			const key = (attr('property') ?? attr('name') ?? '').toLowerCase();
			if (key === 'og:site_name') {
				const cleaned = cleanText(attr('content'), MAX_SITE_NAME_LENGTH);
				if (cleaned) return cleaned;
			}
		}
		const children = node.childNodes ?? [];
		for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
	}
	return undefined;
}

function resolveHttpImage(raw: string | null, baseUrl: string | URL): string | undefined {
	if (!raw) return undefined;
	let resolved: URL;
	try {
		resolved = new URL(raw, baseUrl);
	} catch {
		return undefined;
	}
	if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined;
	return resolved.href.length > MAX_IMAGE_URL_LENGTH
		? resolved.href.slice(0, MAX_IMAGE_URL_LENGTH)
		: resolved.href;
}

function hostnameOf(value: string): string | undefined {
	try {
		return new URL(value).hostname || undefined;
	} catch {
		return undefined;
	}
}

/**
 * Single-line display text: strip control + bidi formatting, collapse
 * whitespace, trim, code-point-safe cap (house rule, mirrors import-url).
 */
function cleanText(value: string | null | undefined, maxLen: number): string | undefined {
	if (value === null || value === undefined) return undefined;
	const cleaned = value
		.replaceAll(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ')
		.replaceAll(/\s+/g, ' ')
		.trim();
	if (cleaned.length === 0) return undefined;
	const points = [...cleaned];
	return points.length > maxLen ? points.slice(0, maxLen).join('') : cleaned;
}

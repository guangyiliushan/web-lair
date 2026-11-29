import { createHash } from 'node:crypto';
import { error } from '@sveltejs/kit';
import { canonicalHost } from '$lib/components/markdown/embed/registry';
import type { TweetMedia, TweetMeta } from '$lib/components/markdown/embed/tweet-types';
import { cached, type CacheStore } from '$lib/server/cache/store';

/**
 * X/Twitter post metadata proxy.
 *
 * The card used to load platform.twitter.com/embed/Tweet.html directly, which
 * gives us no resize handshake and therefore a 550px white frame with a large
 * empty area. This endpoint projects just the public data needed by the static
 * tweet card from the public syndication endpoint. The request is issued only
 * after the user chooses to load the post; no third-party script is injected.
 *
 * The upstream host is fixed to cdn.syndication.twimg.com: the user-controlled
 * URL only supplies a numeric tweet id. Media URLs are re-checked against X's
 * CDN hosts before they reach the client.
 */
const TWEET_HOSTS = new Set(['x.com', 'twitter.com']);
const MEDIA_HOSTS = new Set(['pbs.twimg.com', 'abs.twimg.com']);
const VIDEO_HOSTS = new Set(['video.twimg.com']);
const TOKEN_USER_AGENT = 'web-lair-tweet-card/0.0.1';
const TIMEOUT_MS = 5000;
const CACHE_TTL_SECONDS = 60 * 60;
const MAX_TEXT_LENGTH = 10_000;
const MAX_NAME_LENGTH = 100;
const MAX_ALT_LENGTH = 1_000;
const MAX_MEDIA = 4;
const TWEET_ID = /^[1-9]\d{0,19}$/;
const SCREEN_NAME = /^[A-Za-z0-9_]{1,15}$/;

export interface TweetTarget {
	id: string;
}

export interface TweetMetaOptions {
	/** Injected in tests; defaults to the platform fetch. */
	fetch?: typeof globalThis.fetch;
	cache?: CacheStore;
	ttlSeconds?: number;
}

/** Extracts the numeric id from a public x.com/twitter.com status URL. */
export function parseTweetTarget(raw: string): TweetTarget | null {
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		return null;
	}
	if (parsed.protocol !== 'https:') return null;
	if (parsed.username !== '' || parsed.password !== '') return null;
	const host = canonicalHost(parsed.hostname);
	if (!TWEET_HOSTS.has(host)) return null;
	const segments = parsed.pathname.split('/').filter(Boolean);
	const at = segments.indexOf('status');
	const id = at >= 0 ? segments[at + 1] : undefined;
	return id && TWEET_ID.test(id) ? { id } : null;
}

/**
 * Token used by X's public syndication endpoint. This mirrors the public
 * react-tweet algorithm; it is deterministic and derived only from the id.
 */
export function syndicationToken(id: string): string {
	return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

function text(value: unknown, max: number): string | undefined {
	if (typeof value !== 'string') return undefined;
	const cleaned = value
		// eslint-disable-next-line no-control-regex -- deliberately strip control characters
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
		.replace(/\r\n/g, '\n')
		.trim();
	if (!cleaned) return undefined;
	return [...cleaned].slice(0, max).join('');
}

function number(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0
		? Math.floor(value)
		: undefined;
}

function bool(value: unknown): boolean {
	return value === true;
}

function safeHttpsUrl(value: unknown, hosts: ReadonlySet<string>): string | undefined {
	if (typeof value !== 'string') return undefined;
	try {
		const parsed = new URL(value);
		if (parsed.protocol !== 'https:') return undefined;
		if (parsed.username !== '' || parsed.password !== '') return undefined;
		return hosts.has(canonicalHost(parsed.hostname)) ? parsed.href : undefined;
	} catch {
		return undefined;
	}
}

function isoDate(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function videoUrl(value: unknown): string | undefined {
	if (!Array.isArray(value)) return undefined;
	const variants = value
		.map((variant) => (variant && typeof variant === 'object' ? variant : null))
		.filter(
			(variant): variant is Record<string, unknown> =>
				variant !== null && variant.content_type === 'video/mp4'
		)
		.sort((left, right) => (number(right.bitrate) ?? 0) - (number(left.bitrate) ?? 0));
	for (const variant of variants) {
		const url = safeHttpsUrl(variant.url, VIDEO_HOSTS);
		if (url) return url;
	}
	return undefined;
}

function projectMedia(raw: Record<string, unknown>): TweetMedia[] {
	const details = Array.isArray(raw.mediaDetails) ? raw.mediaDetails : [];
	const media: TweetMedia[] = [];
	for (const item of details) {
		if (media.length >= MAX_MEDIA) break;
		if (!item || typeof item !== 'object') continue;
		const record = item as Record<string, unknown>;
		const alt = text(record.ext_alt_text, MAX_ALT_LENGTH);
		const poster = safeHttpsUrl(record.media_url_https, MEDIA_HOSTS);
		if (record.type === 'photo') {
			const url = safeHttpsUrl(record.media_url_https, MEDIA_HOSTS);
			if (url) media.push({ kind: 'photo', url, ...(alt ? { alt } : {}) });
			continue;
		}
		if (record.type === 'video' || record.type === 'animated_gif') {
			const info = record.video_info as Record<string, unknown> | undefined;
			const url = videoUrl(info?.variants);
			if (url) {
				media.push({
					kind: 'video',
					url,
					...(poster ? { poster } : {}),
					...(alt ? { alt } : {}),
					...(record.type === 'animated_gif' ? { gif: true } : {})
				});
			}
		}
	}
	if (media.length > 0) return media;

	const photos = Array.isArray(raw.photos) ? raw.photos : [];
	for (const item of photos) {
		if (media.length >= MAX_MEDIA) break;
		const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
		const url = safeHttpsUrl(record?.url ?? record?.media_url_https, MEDIA_HOSTS);
		if (url) media.push({ kind: 'photo', url });
	}
	return media;
}

/** Whitelist projection: unknown syndication fields never reach the client. */
export function projectTweetPayload(payload: unknown, target: TweetTarget): TweetMeta | null {
	if (!payload || typeof payload !== 'object') return null;
	const raw = payload as Record<string, unknown>;
	if (raw.__typename === 'TweetWithVisibilityResults' && raw.tweet) {
		return projectTweetPayload(raw.tweet, target);
	}
	if (raw.id_str !== undefined && raw.id_str !== target.id) return null;

	const user = raw.user as Record<string, unknown> | undefined;
	const name = text(user?.name, MAX_NAME_LENGTH);
	const screenName = text(user?.screen_name, 15);
	if (!name || !screenName || !SCREEN_NAME.test(screenName)) return null;

	const body = text(raw.text, MAX_TEXT_LENGTH);
	const media = projectMedia(raw);
	if (!body && media.length === 0) return null;

	const avatarUrl = safeHttpsUrl(user?.profile_image_url_https, MEDIA_HOSTS);
	const createdAt = isoDate(raw.created_at);
	const lang = text(raw.lang, 35);
	const favoriteCount = number(raw.favorite_count);
	const replyCount = number(raw.conversation_count);
	const verified =
		bool(raw.is_blue_verified) || bool(user?.is_blue_verified) || bool(user?.verified);

	return {
		id: target.id,
		text: body ?? '',
		...(lang ? { lang } : {}),
		...(createdAt ? { createdAt } : {}),
		user: {
			name,
			screenName,
			...(avatarUrl ? { avatarUrl } : {}),
			...(verified ? { verified: true } : {})
		},
		...(favoriteCount !== undefined ? { favoriteCount } : {}),
		...(replyCount !== undefined ? { replyCount } : {}),
		media
	};
}

async function fetchTweetPayload(
	target: TweetTarget,
	fetchImpl: typeof globalThis.fetch
): Promise<TweetMeta | null> {
	const token = syndicationToken(target.id);
	if (!token) return null;
	const upstream = `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(target.id)}&lang=en&token=${encodeURIComponent(token)}`;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
	try {
		const response = await fetchImpl(upstream, {
			signal: controller.signal,
			headers: { accept: 'application/json', 'user-agent': TOKEN_USER_AGENT },
			redirect: 'error'
		});
		if (!response.ok) return null;
		const json: unknown = await response.json().catch(() => null);
		return projectTweetPayload(json, target);
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

export async function handleTweetMetaRequest(
	requestUrl: URL,
	options: TweetMetaOptions = {}
): Promise<Response> {
	const raw = requestUrl.searchParams.get('url');
	if (raw === null) throw error(400, 'missing url');
	const target = parseTweetTarget(raw);
	if (!target) throw error(403, 'not a tweet url');

	const ttlSeconds = options.ttlSeconds ?? CACHE_TTL_SECONDS;
	const store = options.cache ?? (await import('$lib/server/cache')).getCache();
	const cacheKey = `tweet:${createHash('sha1').update(target.id).digest('hex')}`;
	const payload = await cached(store, cacheKey, ttlSeconds, () =>
		fetchTweetPayload(target, options.fetch ?? globalThis.fetch)
	);
	if (!payload) return new Response(null, { status: 204 });

	return new Response(JSON.stringify(payload), {
		headers: {
			'content-type': 'application/json',
			'cache-control': `public, max-age=${ttlSeconds}`,
			'x-content-type-options': 'nosniff'
		}
	});
}

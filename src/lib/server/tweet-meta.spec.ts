import { describe, expect, it, vi } from 'vitest';
import { MemoryCacheStore } from '$lib/server/cache/memory';
import {
	handleTweetMetaRequest,
	parseTweetTarget,
	projectTweetPayload,
	syndicationToken
} from '$lib/server/tweet-meta';

function requestFor(url: string): URL {
	return new URL(`http://localhost/api/tweet-meta?url=${encodeURIComponent(url)}`);
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

function freshStore(): MemoryCacheStore {
	return new MemoryCacheStore();
}

const SAMPLE = {
	__typename: 'Tweet',
	id_str: '1234567890',
	text: 'Hello from X\nThe second line.',
	created_at: '2009-02-21T16:55:22.000Z',
	lang: 'en',
	favorite_count: 7532,
	conversation_count: 14516,
	user: {
		name: 'Pathfinder Sports',
		screen_name: 'pathfinderSport',
		profile_image_url_https: 'https://pbs.twimg.com/profile_images/71248884/icon_normal.jpg',
		is_blue_verified: true
	},
	mediaDetails: [
		{
			type: 'photo',
			media_url_https: 'https://pbs.twimg.com/media/example.jpg',
			ext_alt_text: 'A test image'
		}
	],
	secret_injected_field: 'must-not-leak'
};

describe('parseTweetTarget', () => {
	it('extracts ids from the normal and /i/web status forms', () => {
		expect(parseTweetTarget('https://x.com/someone/status/1234567890')).toEqual({
			id: '1234567890'
		});
		expect(parseTweetTarget('https://twitter.com/i/web/status/42')).toEqual({ id: '42' });
	});

	it('rejects non-status, non-numeric, non-https and untrusted hosts', () => {
		expect(parseTweetTarget('https://x.com/someone')).toBeNull();
		expect(parseTweetTarget('https://x.com/someone/status/not-a-number')).toBeNull();
		expect(parseTweetTarget('http://x.com/someone/status/42')).toBeNull();
		expect(parseTweetTarget('https://evilx.com/someone/status/42')).toBeNull();
		expect(parseTweetTarget('https://x.com.evil.example/someone/status/42')).toBeNull();
		expect(parseTweetTarget('https://x.com/status/0')).toBeNull();
		expect(parseTweetTarget('not a url')).toBeNull();
	});
});

describe('syndicationToken', () => {
	it('derives the public token from the numeric id', () => {
		expect(syndicationToken('1234567890')).toBe('6iio5bzbwyw');
	});
});

describe('projectTweetPayload', () => {
	it('projects only the card fields and keeps the photo alt', () => {
		const projected = projectTweetPayload(SAMPLE, { id: '1234567890' });
		expect(projected).toEqual({
			id: '1234567890',
			text: 'Hello from X\nThe second line.',
			lang: 'en',
			createdAt: '2009-02-21T16:55:22.000Z',
			user: {
				name: 'Pathfinder Sports',
				screenName: 'pathfinderSport',
				avatarUrl: 'https://pbs.twimg.com/profile_images/71248884/icon_normal.jpg',
				verified: true
			},
			favoriteCount: 7532,
			replyCount: 14516,
			media: [
				{
					kind: 'photo',
					url: 'https://pbs.twimg.com/media/example.jpg',
					alt: 'A test image'
				}
			]
		});
		expect(projected).not.toHaveProperty('secret_injected_field');
	});

	it('chooses the highest-bitrate mp4 variant and keeps the poster', () => {
		const projected = projectTweetPayload(
			{
				...SAMPLE,
				mediaDetails: [
					{
						type: 'video',
						media_url_https: 'https://pbs.twimg.com/media/poster.jpg',
						video_info: {
							variants: [
								{ content_type: 'video/mp4', bitrate: 100, url: 'https://video.twimg.com/low.mp4' },
								{
									content_type: 'video/mp4',
									bitrate: 900,
									url: 'https://video.twimg.com/high.mp4'
								},
								{
									content_type: 'application/x-mpegURL',
									url: 'https://video.twimg.com/playlist.m3u8'
								}
							]
						}
					}
				]
			},
			{ id: '1234567890' }
		);
		expect(projected?.media).toEqual([
			{
				kind: 'video',
				url: 'https://video.twimg.com/high.mp4',
				poster: 'https://pbs.twimg.com/media/poster.jpg'
			}
		]);
	});

	it('drops media from untrusted hosts and rejects mismatched ids', () => {
		const projected = projectTweetPayload(
			{
				...SAMPLE,
				mediaDetails: [
					{
						type: 'photo',
						media_url_https: 'https://evil.example/photo.jpg'
					}
				]
			},
			{ id: '1234567890' }
		);
		expect(projected?.media).toEqual([]);
		expect(projectTweetPayload({ ...SAMPLE, id_str: '999' }, { id: '1234567890' })).toBeNull();
	});
});

describe('handleTweetMetaRequest', () => {
	it('fetches the fixed syndication endpoint, projects the response and sets cache headers', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(SAMPLE));
		const res = await handleTweetMetaRequest(
			requestFor('https://x.com/someone/status/1234567890'),
			{ fetch: fetchMock, cache: freshStore() }
		);
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
		const body = await res.json();
		expect(body.user.name).toBe('Pathfinder Sports');
		expect(body.media[0].kind).toBe('photo');
		expect(fetchMock).toHaveBeenCalledOnce();
		expect(fetchMock.mock.calls[0][0]).toBe(
			'https://cdn.syndication.twimg.com/tweet-result?id=1234567890&lang=en&token=6iio5bzbwyw'
		);
	});

	it('caches a successful response by id', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(SAMPLE));
		const cache = freshStore();
		await handleTweetMetaRequest(requestFor('https://x.com/a/status/1234567890'), {
			fetch: fetchMock,
			cache
		});
		const second = await handleTweetMetaRequest(
			requestFor('https://twitter.com/b/status/1234567890'),
			{
				fetch: fetchMock,
				cache
			}
		);
		expect(second.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('turns upstream failures into an uncached 204', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
		const cache = freshStore();
		const first = await handleTweetMetaRequest(requestFor('https://x.com/a/status/1234567890'), {
			fetch: fetchMock,
			cache
		});
		const second = await handleTweetMetaRequest(requestFor('https://x.com/a/status/1234567890'), {
			fetch: fetchMock,
			cache
		});
		expect(first.status).toBe(204);
		expect(second.status).toBe(204);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('rejects invalid urls before any outbound request', async () => {
		const fetchMock = vi.fn();
		await expect(
			handleTweetMetaRequest(requestFor('https://example.com/status/42'), {
				fetch: fetchMock,
				cache: freshStore()
			})
		).rejects.toThrow();
		await expect(
			handleTweetMetaRequest(new URL('http://localhost/api/tweet-meta'), {
				fetch: fetchMock,
				cache: freshStore()
			})
		).rejects.toThrow();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

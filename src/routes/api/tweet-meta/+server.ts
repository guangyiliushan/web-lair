import type { RequestHandler } from './$types';
import { handleTweetMetaRequest } from '$lib/server/tweet-meta';

export const prerender = false;

export const GET: RequestHandler = ({ url }) => handleTweetMetaRequest(url);

export const fallback: RequestHandler = ({ request }) =>
	new Response(`${request.method} method not allowed`, {
		status: 405,
		headers: { allow: 'GET' }
	});

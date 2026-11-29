import type { RequestHandler } from './$types';
import { handleLinkCardRequest } from '$lib/server/markdown-linkcard';

/**
 * Link-card metadata endpoint for a bare URL: one guarded GET per URL.
 *
 * The route is an adapter only - URL normalization, the SSRF guard, the
 * per-hop redirect revalidation, the fetch deadline and the cache all live in
 * `$lib/server/markdown-linkcard.ts`. Every failure answer (400 for a missing
 * `url`, 204 for an unusable target) is decided there too, so `/api/link-card`
 * and `/api/embed-meta` share one response shape.
 */
export const prerender = false;

export const GET: RequestHandler = ({ url }) => handleLinkCardRequest(url);

/**
 * Method gate: SvelteKit answers 405 for an unexported verb anyway; exporting
 * it (same body and `Allow` header as the framework default) makes the
 * contract testable instead of implicit.
 */
export const fallback: RequestHandler = ({ request }) =>
	new Response(`${request.method} method not allowed`, {
		status: 405,
		headers: { allow: 'GET' }
	});

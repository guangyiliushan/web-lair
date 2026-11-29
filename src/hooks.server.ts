import { sequence } from '@sveltejs/kit/hooks';
import { building, dev } from '$app/environment';
import { redirect } from '@sveltejs/kit';
import { auth } from '$lib/server/auth';
import { svelteKitHandler } from 'better-auth/svelte-kit';
import type { Handle, HandleServerError, ServerInit } from '@sveltejs/kit';
import { getTextDirection } from '$lib/paraglide/runtime';
import { paraglideMiddleware } from '$lib/paraglide/server';
import { db } from '$lib/server/db';
import { userProfiles } from '$lib/server/db/account/user-profile.schema';
import { eq } from 'drizzle-orm';
import { adminContextFor } from '$lib/server/authz';
import {
	ADMIN_BASE_PATH,
	getAdminConfig,
	isAdminPath,
	logAdminSetupTokenSource
} from '$lib/server/config/admin';
import { assertBootEnv, warnReadyTokenMissing } from '$lib/server/config/env-contract';
import { shouldAttemptTailscaleSignIn } from '$lib/server/security/tailscale-auth';
import { signUpGate } from '$lib/server/auth-gate';
import { isMailDeliveryAvailableLive } from '$lib/server/mail/transport';
import { isCsrfForbidden } from '$lib/server/security/csrf';
import { isSubscriptionToken } from '$lib/server/services/subscription-token';
import { createRequestLogHandle } from '$lib/server/observability/request-log';

/**
 * Fail fast on boot when a required key is missing: without one, opt-out hashes
 * cannot be re-derived (`SUPPRESSION_HMAC_KEY`) and confirmation links cannot be
 * minted (`SUBSCRIBE_TOKEN_SECRET`). `building` is exempt because SvelteKit may
 * run `init` during prerender; dev boots keyless, but subscribe/confirm/
 * unsubscribe (reads included) fail until both keys are set.
 *
 * `warnReadyTokenMissing` runs from the same block but never throws: production
 * without `READY_TOKEN` already answers 404 on `/api/ready`, so the operator
 * gets one machine-readable line (`{"evt":"boot","readyTokenMissing":true}`)
 * instead of a container that will not start.
 *
 * `logAdminSetupTokenSource` reports where the one-time setup token came from
 * (`file` mounted secret, `env` fallback, or `none`) and never the value: a
 * deployment that thinks it mounted a secret, but silently fell back to the
 * environment, is exactly what that line exists to expose.
 *
 * The list itself lives in `$lib/server/config/env-contract`, next to the
 * contract test that keeps it equal to the `enforcedBy: boot` entries installers
 * are told to provide.
 */
export const init: ServerInit = () => {
	if (!dev && !building) {
		assertBootEnv();
		warnReadyTokenMissing();
		logAdminSetupTokenSource();
	}
};

/**
 * SvelteKit's CSRF check runs before any hook, so it cannot exempt the RFC 8058
 * one-click unsubscribe endpoint. `svelte.config.js` turns the framework check
 * off (`csrf.trustedOrigins: ['*']`) and this hook re-implements it for every
 * other form request; keep `$lib/server/security/csrf` aligned with upstream.
 * The exempted POST is token-authenticated and carries no ambient authority.
 */
const ONE_CLICK_PATH = '/api/unsubscribe/one-click';

const handleCsrf: Handle = async ({ event, resolve }) => {
	if (
		!dev &&
		isCsrfForbidden({ request: event.request, selfOrigin: event.url.origin }) &&
		!(
			event.request.method === 'POST' &&
			event.url.pathname === ONE_CLICK_PATH &&
			isSubscriptionToken(event.url.searchParams.get('token') ?? '')
		)
	) {
		const message = `Cross-site ${event.request.method} form submissions are forbidden`;
		return event.request.headers.get('accept') === 'application/json'
			? new Response(JSON.stringify({ message }), {
					status: 403,
					headers: { 'content-type': 'application/json' }
				})
			: new Response(message, { status: 403 });
	}
	return resolve(event);
};

const handleParaglide: Handle = async ({ event, resolve }) =>
	paraglideMiddleware(event.request, async ({ request, locale }) => {
		event.request = request;

		const response = await resolve(event, {
			transformPageChunk: ({ html }) =>
				html.replace('%lang%', locale).replace('%dir%', getTextDirection(locale))
		});

		// The page depends on the locale cookie and, on a first visit, on
		// Accept-Language, so shared caches must key on both. Rebuild the response
		// rather than mutate it: Headers can be immutable on some runtimes.
		if (!response.headers.get('content-type')?.includes('text/html')) return response;
		const headers = new Headers(response.headers);
		const tokens = (headers.get('vary') ?? '')
			.split(',')
			.map((token) => token.trim())
			.filter(Boolean);
		for (const required of ['Cookie', 'Accept-Language']) {
			if (!tokens.includes(required)) tokens.push(required);
		}
		headers.set('vary', tokens.join(', '));
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers
		});
	});

function clientAddress(event: Parameters<Handle>[0]['event']): string {
	try {
		return event.getClientAddress() ?? '';
	} catch {
		return '';
	}
}

const handleBetterAuth: Handle = async ({ event, resolve }) => {
	// Probe SMTP only for a sign-up: the gate's thunk is what keeps the mailbox
	// dial out of every request (a swallowed send error would create an account
	// that can never be verified).
	const gate = await signUpGate(
		{ method: event.request.method, pathname: event.url.pathname },
		isMailDeliveryAvailableLive
	);
	if (gate) return gate;

	const session = await auth.api.getSession({ headers: event.request.headers });
	event.locals.admin = null;

	if (session) {
		const [profile] = await db
			.select()
			.from(userProfiles)
			.where(eq(userProfiles.userId, session.user.id))
			.limit(1);

		// Block the app surface for soft-deleted accounts, but keep /api/* reachable
		// so the session can still be terminated (sign-out, password change, ...).
		if (profile?.status === 'deleted' && !event.url.pathname.startsWith('/api/')) {
			return new Response('Account deleted', { status: 403 });
		}

		event.locals.session = session.session;
		event.locals.user = session.user;
		// Roles come from the better-auth admin plugin; the workspace guard reads this.
		event.locals.admin = adminContextFor(session.user);
		if (profile) {
			event.locals.profile = {
				displayName: profile.displayName,
				slug: profile.slug,
				bio: profile.bio,
				avatarUrl: profile.avatarUrl,
				status: profile.status
			};
		}
	}

	// Tailnet sign-in: with no session, hand /admin to the official plugin endpoint,
	// which resolves the identity and issues a real session + cookie. No session row
	// is inserted here.
	if (!session && isAdminPath(event.url.pathname)) {
		const { loginPath, twoFactorPath } = getAdminConfig();
		const isLoginPage = event.url.pathname.startsWith(loginPath);
		const isSetupPage = event.url.pathname.startsWith(`${ADMIN_BASE_PATH}/setup`);
		// The 2FA page is where the second factor is enforced; auto-signing in via
		// the Tailnet hand-off would silently skip it on trusted devices.
		const isTwoFactorPage = event.url.pathname.startsWith(twoFactorPath);

		if (!isLoginPage && !isSetupPage && !isTwoFactorPage) {
			const shouldSignIn = shouldAttemptTailscaleSignIn(
				clientAddress(event),
				event.request.headers
			);
			if (shouldSignIn) {
				const returnTo = event.url.pathname + event.url.search;
				redirect(303, `/api/auth/tailscale-sign-in?returnTo=${encodeURIComponent(returnTo)}`);
			}
		}
	}

	return svelteKitHandler({ event, resolve, auth, building });
};

/**
 * Correlation is outermost so it also covers the responses that never reach a
 * route: the CSRF rejection above, and anything the later hooks short-circuit.
 * The duration therefore spans locale negotiation and session lookup as well as
 * rendering, which is the number an operator actually wants when a request is
 * slow. `/api/health` and `/api/ready` are skipped inside the hook.
 */
const handleRequestLog = createRequestLogHandle();

export const handle: Handle = sequence(
	handleRequestLog,
	handleCsrf,
	handleParaglide,
	handleBetterAuth
);

/**
 * Kit's default error hook logs the raw error; a `DrizzleQueryError` embeds the
 * SQL and bound parameters, so draft titles and bodies would land in the server
 * log. Log status + route id + PG code only and answer with a generic message.
 *
 * The correlation id comes from `locals`, set by the outermost hook: it is the
 * only way to join this line to the `[req]` line and to the edge's
 * `request_uuid`, and it is the one field here that survives redaction.
 */
export const handleError: HandleServerError = ({ error, event, status, message }) => {
	const code =
		(error as { cause?: { code?: string }; code?: string } | null)?.cause?.code ??
		(error as { code?: string } | null)?.code;
	console.warn(
		'[error]',
		`id=${event.locals.requestId ?? '-'}`,
		status,
		event.url.pathname,
		event.route.id ?? '-',
		code ?? message ?? '-'
	);
	return { message: 'Internal server error' };
};

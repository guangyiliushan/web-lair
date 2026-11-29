/**
 * Public sign-up is only meaningful when a verification mail can be sent.
 *
 * better-auth creates the user first and calls `sendVerificationEmail`
 * afterwards (node_modules/better-auth/dist/api/routes/sign-up.mjs:224,252);
 * when the transport is unconfigured that call throws inside the background
 * runner, so an API sign-up answers 200 and leaves an account that can never
 * be verified. The register form already returns 503 in that state — this
 * predicate gives the API the same contract without touching auth internals.
 */
export const SIGN_UP_PATH = '/api/auth/sign-up/email';

export function isSignUpRequest(input: { method: string; pathname: string }): boolean {
	return input.method === 'POST' && input.pathname === SIGN_UP_PATH;
}

/**
 * The gate itself, extracted so it can be tested without the whole hook chain
 * (hooks.server.ts imports the database, better-auth and the Paraglide
 * middleware, none of which a unit test wants to stand up).
 *
 * The probe is a thunk on purpose: it dials SMTP, so it must only run for a
 * sign-up request. Passing a boolean instead would probe on every request that
 * reaches `handleBetterAuth`.
 */
export async function signUpGate(
	request: { method: string; pathname: string },
	probeMail: () => Promise<boolean>
): Promise<Response | null> {
	if (!isSignUpRequest(request)) return null;
	if (await probeMail()) return null;
	// `no-store`: the answer depends on live SMTP health, and a cached 503 would
	// outlive the misconfiguration it reports.
	return new Response(JSON.stringify({ code: 'mail_unavailable' }), {
		status: 503,
		headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
	});
}

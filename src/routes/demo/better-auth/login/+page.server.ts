import { fail, redirect } from '@sveltejs/kit';
import type { Actions } from './$types';
import type { PageServerLoad } from './$types';
import { auth, githubOAuthEnabled } from '$lib/server/auth';
import { APIError } from 'better-auth/api';
import { isMailDeliveryAvailableLive } from '$lib/server/mail/transport';
import { getCache } from '$lib/server/cache';
import { rateLimit } from '$lib/server/cache/store';
import { requestAddress } from '$lib/server/security/request-address';
import { m } from '$lib/paraglide/messages';

export const load: PageServerLoad = (event) => {
	if (event.locals.user) {
		return redirect(302, '/demo/better-auth');
	}
	return { githubEnabled: githubOAuthEnabled };
};

export const actions: Actions = {
	signInEmail: async (event) => {
		const formData = await event.request.formData();
		const email = formData.get('email')?.toString() ?? '';
		const password = formData.get('password')?.toString() ?? '';

		try {
			await auth.api.signInEmail({
				body: {
					email,
					password,
					callbackURL: '/auth/verification-success'
				}
			});
		} catch (error) {
			if (error instanceof APIError) {
				return fail(400, { message: error.message || 'Signin failed' });
			}
			return fail(500, { message: 'Unexpected error' });
		}

		return redirect(302, '/demo/better-auth');
	},
	signUpEmail: async (event) => {
		// The API gate only covers /api/auth/sign-up/email; this demo action calls
		// better-auth directly and would otherwise create an unverifiable account.
		const address = requestAddress(event.getClientAddress);
		const rate = await rateLimit(getCache(), `limits:signup:${address}`, 5, 60 * 60);
		if (!rate.allowed) return fail(429, { message: 'Too many attempts. Try again later.' });
		if (!(await isMailDeliveryAvailableLive())) {
			// Same catalog key as the register page: the demo action used to answer
			// with an English literal, so a zh-cn/ja reader got a message in a
			// language the rest of the page does not use.
			return fail(503, { message: m.auth_register_mail_unconfigured() });
		}
		const formData = await event.request.formData();
		const email = formData.get('email')?.toString() ?? '';
		const password = formData.get('password')?.toString() ?? '';
		const name = formData.get('name')?.toString() ?? '';

		try {
			await auth.api.signUpEmail({
				body: {
					email,
					password,
					name,
					callbackURL: '/auth/verification-success'
				}
			});
		} catch (error) {
			if (error instanceof APIError) {
				return fail(400, { message: error.message || 'Registration failed' });
			}
			return fail(500, { message: 'Unexpected error' });
		}

		return redirect(302, '/demo/better-auth');
	},
	signInSocial: async (event) => {
		const formData = await event.request.formData();
		const provider = formData.get('provider')?.toString() ?? 'github';
		// A stale form must not reach better-auth when the provider was never
		// registered; that would surface as an unhandled 500.
		if (provider !== 'github' || !githubOAuthEnabled) {
			return fail(400, { message: 'This sign-in method is not available' });
		}
		const callbackURL = formData.get('callbackURL')?.toString() ?? '/demo/better-auth';

		const result = await auth.api.signInSocial({
			body: {
				provider,
				callbackURL
			}
		});

		if (result.url) {
			return redirect(302, result.url);
		}
		return fail(400, { message: 'Social sign-in failed' });
	}
};

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isRedirect } from '@sveltejs/kit';

/**
 * The sign-in page is the landing spot for both the reset success marker and
 * the OAuth error codes; a wrong ternary would silently drop the only admin
 * explanation. The action guard is the only thing between a stale form and an
 * unregistered-provider 500, so it is pinned here too.
 */
const state = vi.hoisted(() => ({
	githubEnabled: false,
	signInSocial: vi.fn()
}));

vi.mock('$lib/server/auth', () => ({
	get githubOAuthEnabled() {
		return state.githubEnabled;
	},
	auth: { api: { signInSocial: state.signInSocial } }
}));

import { actions, load } from './+page.server';

type LoadResult = {
	resetSuccess: boolean;
	oauthError: 'admin_blocked' | 'failed' | null;
	githubEnabled: boolean;
};

beforeEach(() => {
	state.githubEnabled = false;
	state.signInSocial.mockReset();
});

function callLoad(url: string, user: unknown = null) {
	const result = (load as (event: never) => unknown)({
		locals: { user },
		url: new URL(url)
	} as never);
	return result as LoadResult;
}

function callSignInSocial(fields: Record<string, string>) {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) body.set(key, value);
	const handler = actions.signInSocial as (event: never) => Promise<unknown>;
	return handler({
		request: new Request('http://localhost/login?/signInSocial', { method: 'POST', body })
	} as never);
}

describe('login page load', () => {
	it('renders no banner on a plain visit', () => {
		expect(callLoad('http://localhost/login')).toEqual({
			resetSuccess: false,
			oauthError: null,
			githubEnabled: false
		});
	});

	it('maps the reset success marker', () => {
		expect(callLoad('http://localhost/login?message=password-reset-success')).toEqual({
			resetSuccess: true,
			oauthError: null,
			githubEnabled: false
		});
	});

	it('maps the admin/GitHub refusal to its own explanation', () => {
		expect(callLoad('http://localhost/login?error=admin_github_sign_in_blocked')).toEqual({
			resetSuccess: false,
			oauthError: 'admin_blocked',
			githubEnabled: false
		});
	});

	it('falls back to the generic message for any other OAuth error', () => {
		expect(callLoad('http://localhost/login?error=state_not_found')).toEqual({
			resetSuccess: false,
			oauthError: 'failed',
			githubEnabled: false
		});
	});

	it('offers GitHub only when the provider is registered', () => {
		expect(callLoad('http://localhost/login').githubEnabled).toBe(false);

		state.githubEnabled = true;
		expect(callLoad('http://localhost/login').githubEnabled).toBe(true);
	});
});

describe('login page signInSocial action', () => {
	it('rejects a non-GitHub provider without calling better-auth', async () => {
		state.githubEnabled = true;

		const result = (await callSignInSocial({ provider: 'google' })) as {
			status: number;
			data: { message: string };
		};

		expect(result.status).toBe(400);
		expect(result.data.message).toBe('This sign-in method is not available');
		expect(state.signInSocial).not.toHaveBeenCalled();
	});

	it('rejects GitHub when no credentials registered the provider', async () => {
		const result = (await callSignInSocial({ provider: 'github' })) as {
			status: number;
			data: { message: string };
		};

		expect(result.status).toBe(400);
		expect(state.signInSocial).not.toHaveBeenCalled();
	});

	it('redirects to the provider URL when GitHub is registered', async () => {
		state.githubEnabled = true;
		state.signInSocial.mockResolvedValueOnce({
			url: 'https://github.com/login/oauth/authorize?client_id=abc'
		});

		const thrown = await callSignInSocial({
			provider: 'github',
			redirectTo: '/en/posts/keep'
		}).then(
			() => null,
			(error: unknown) => error
		);

		expect(isRedirect(thrown)).toBe(true);
		const redirect = thrown as { status: number; location: string };
		expect(redirect.status).toBe(302);
		expect(redirect.location).toBe('https://github.com/login/oauth/authorize?client_id=abc');
		expect(state.signInSocial).toHaveBeenCalledWith({
			body: {
				provider: 'github',
				callbackURL: '/en/posts/keep',
				errorCallbackURL: '/login'
			}
		});
	});
});

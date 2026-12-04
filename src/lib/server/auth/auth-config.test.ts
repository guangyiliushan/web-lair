import { describe, expect, it, vi } from 'vitest';

/**
 * The security options are inert if auth.ts stops wiring them; the unit
 * specs for the policy module alone cannot see that. `betterAuth` is captured
 * as a plain options object (no adapter/context init), so this pins exactly the
 * config auth.ts hands to better-auth.
 */
vi.mock('better-auth/minimal', () => ({
	betterAuth: (options: Record<string, unknown>) => ({ options })
}));
const mockEnv = vi.hoisted(() => ({
	ORIGIN: 'http://localhost:4173',
	BETTER_AUTH_SECRET: 'unit-test-secret-0123456789abcdef',
	GITHUB_CLIENT_ID: '',
	GITHUB_CLIENT_SECRET: ''
}));
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));
vi.mock('$app/server', () => ({ getRequestEvent: vi.fn() }));
vi.mock('$lib/server/db', () => ({ db: {}, authDb: {} }));
vi.mock('$lib/server/db/auth.schema', () => ({ verification: {} }));
vi.mock('$lib/server/db/account/user-profile.schema', () => ({ userProfiles: {} }));
vi.mock('$lib/server/mail/transport', () => ({ sendMailOrDevLog: vi.fn() }));
vi.mock('$lib/server/auth/site-organization', () => ({
	getSiteOrganizationId: vi.fn(async () => null)
}));
vi.mock('$lib/server/auth/tailscale-plugin', () => ({
	tailscaleSignIn: () => ({ id: 'tailscale' })
}));
vi.mock('@better-auth/drizzle-adapter', () => ({
	drizzleAdapter: () => ({ id: 'test-adapter' })
}));
vi.mock('@better-auth/drizzle-adapter/relations-v2', () => ({
	drizzleAdapter: () => ({ id: 'test-adapter' })
}));

import { auth } from '../auth';
import { validateUserProvisioning } from './admin-login-policy';
import { hashAccountPassword, verifyAccountPassword } from './password';
import { sendMailOrDevLog } from '$lib/server/mail/transport';

interface OrgPluginOptions {
	invitationExpiresIn?: number;
	sendInvitationEmail?: (
		data: {
			id: string;
			email: string;
			role: string;
			organization: { id: string; name: string };
			inviter: { user: { name?: string | null } };
		},
		request?: Request
	) => Promise<void>;
}

interface AuthOptions {
	user?: { validateUserInfo?: unknown; additionalFields?: Record<string, unknown> };
	account?: { encryptOAuthTokens?: unknown };
	database?: unknown;
	onAPIError?: { errorURL?: unknown };
	emailAndPassword?: {
		revokeSessionsOnPasswordReset?: unknown;
		onPasswordReset?: unknown;
		password?: { hash?: unknown; verify?: unknown };
	};
	session?: { expiresIn?: unknown; updateAge?: unknown };
	socialProviders?: Record<string, unknown>;
	plugins?: Array<{ id?: string; options?: OrgPluginOptions }>;
}

describe('auth config security wiring', () => {
	it('keeps the admin GitHub gate, OAuth encryption, reset revocation and error URL wired', () => {
		const options = auth.options as AuthOptions;

		expect(options.user?.validateUserInfo).toBe(validateUserProvisioning);
		expect(options.account?.encryptOAuthTokens).toBe(true);
		expect(options.emailAndPassword?.revokeSessionsOnPasswordReset).toBe(true);
		expect(typeof options.emailAndPassword?.onPasswordReset).toBe('function');
		expect(options.onAPIError?.errorURL).toBe('/login');
	});

	it('declares the app-owned user field through the official option', () => {
		// `default_lang` must come from `additionalFields`, not a hand edit to
		// auth.schema.ts - that is what makes `pnpm auth:schema` reproducible.
		const options = auth.options as AuthOptions;
		expect(options.user?.additionalFields).toEqual({
			defaultLang: { type: 'string', required: false, input: false }
		});
		// The adapter stays the official drizzle adapter (mocked by id): no
		// wrapper that would change better-auth's own storage semantics.
		expect(options.database).toEqual({ id: 'test-adapter' });
	});

	it('wires the password hash/verify hooks and the 30-day/24-hour session policy', () => {
		const options = auth.options as AuthOptions;
		expect(options.emailAndPassword?.password?.hash).toBe(hashAccountPassword);
		expect(options.emailAndPassword?.password?.verify).toBe(verifyAccountPassword);
		expect(options.session).toEqual({
			expiresIn: 30 * 24 * 60 * 60,
			updateAge: 24 * 60 * 60
		});
	});

	it('registers the GitHub provider exactly when both trimmed credentials exist', async () => {
		expect((auth.options as AuthOptions).socialProviders).toEqual({});

		// A trailing-space placeholder must not register a broken provider; real
		// values are trimmed before they reach better-auth.
		mockEnv.GITHUB_CLIENT_ID = '  client-id  ';
		mockEnv.GITHUB_CLIENT_SECRET = 'client-secret';
		vi.resetModules();
		const fresh = await import('../auth');

		expect(fresh.githubOAuthEnabled).toBe(true);
		expect((fresh.auth.options as AuthOptions).socialProviders).toEqual({
			github: { clientId: 'client-id', clientSecret: 'client-secret' }
		});
	});

	it('pins the 48-hour invitation lifetime and mails the accept link', async () => {
		const options = auth.options as AuthOptions;
		const org = options.plugins?.find((plugin) => plugin.id === 'organization');
		expect(org?.options?.invitationExpiresIn).toBe(48 * 60 * 60);

		const send = org?.options?.sendInvitationEmail;
		expect(typeof send).toBe('function');
		await send?.(
			{
				id: 'inv-9',
				email: 'reader@example.com',
				role: 'member,reviewer',
				organization: { id: 'org-1', name: 'Web Lair' },
				inviter: { user: { name: 'Owner' } }
			},
			new Request('http://localhost:4173/api/auth/organization/invite-member')
		);

		const mail = vi.mocked(sendMailOrDevLog).mock.calls.at(-1)?.[0];
		expect(mail?.to).toBe('reader@example.com');
		expect(mail?.subject).toContain('Web Lair');
		// The invitation id IS the link: a mail without it would be dead on arrival.
		expect(mail?.text).toContain('/invitation/inv-9');
		// The copy states the same lifetime the plugin was configured with.
		expect(mail?.text).toContain('48 hours');
	});
});

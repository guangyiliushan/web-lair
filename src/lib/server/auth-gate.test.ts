import { describe, expect, it } from 'vitest';
import { isSignUpRequest, SIGN_UP_PATH, signUpGate } from './auth-gate';

describe('API sign-up gate', () => {
	it('matches only a POST to the public sign-up path', () => {
		expect(isSignUpRequest({ method: 'POST', pathname: SIGN_UP_PATH })).toBe(true);
	});

	it('never matches other auth endpoints or methods', () => {
		expect(isSignUpRequest({ method: 'GET', pathname: SIGN_UP_PATH })).toBe(false);
		expect(isSignUpRequest({ method: 'POST', pathname: '/api/auth/sign-in/email' })).toBe(false);
		expect(isSignUpRequest({ method: 'POST', pathname: '/api/auth/sign-out' })).toBe(false);
		expect(isSignUpRequest({ method: 'POST', pathname: `${SIGN_UP_PATH}/` })).toBe(false);
	});
});

describe('sign-up 503 gate', () => {
	it('refuses a sign-up with 503 while mail cannot deliver', async () => {
		const response = (await signUpGate(
			{ method: 'POST', pathname: SIGN_UP_PATH },
			async () => false
		))!;
		expect(response.status).toBe(503);
		expect(response.headers.get('content-type')).toBe('application/json');
		// A cached 503 would outlive the misconfiguration it reports.
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toEqual({ code: 'mail_unavailable' });
	});

	it('lets the sign-up through once the mailbox answers', async () => {
		const response = await signUpGate({ method: 'POST', pathname: SIGN_UP_PATH }, async () => true);
		expect(response).toBeNull();
	});

	it('never probes SMTP for a non-sign-up request', async () => {
		let probes = 0;
		const probe = async () => {
			probes += 1;
			return false;
		};
		expect(await signUpGate({ method: 'GET', pathname: SIGN_UP_PATH }, probe)).toBeNull();
		expect(
			await signUpGate({ method: 'POST', pathname: '/api/auth/sign-in/email' }, probe)
		).toBeNull();
		expect(probes).toBe(0);
	});
});

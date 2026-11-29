import { describe, expect, it } from 'vitest';
import { classifyInvitation } from './state';

/**
 * The three readable terminal states the accept page promises. better-auth
 * answers all of them with INVITATION_NOT_FOUND, so this table IS the contract
 * the UI renders from — keep it exhaustive.
 */
const future = new Date(Date.now() + 60_000);
const past = new Date(Date.now() - 60_000);

function row(overrides: Partial<{ status: string; expiresAt: Date; email: string }> = {}) {
	return {
		status: 'pending',
		expiresAt: future,
		email: 'reader@example.com',
		...overrides
	};
}

describe('classifyInvitation', () => {
	it('accepts a pending, unexpired invitation for the signed-in address', () => {
		expect(classifyInvitation(row(), 'reader@example.com')).toBe('ready');
	});

	it('matches the email case-insensitively and trims it', () => {
		expect(classifyInvitation(row({ email: ' Reader@Example.com ' }), 'reader@example.com')).toBe(
			'ready'
		);
	});

	it('reads an expired pending row as expired', () => {
		expect(classifyInvitation(row({ expiresAt: past }), 'reader@example.com')).toBe('expired');
	});

	it('reads a canceled row as revoked', () => {
		expect(classifyInvitation(row({ status: 'canceled' }), 'reader@example.com')).toBe('revoked');
	});

	it('reads a rejected row as revoked (no separate screen for a dead invite)', () => {
		expect(classifyInvitation(row({ status: 'rejected' }), 'reader@example.com')).toBe('revoked');
	});

	it('reads an accepted row as accepted, not as revoked', () => {
		expect(classifyInvitation(row({ status: 'accepted' }), 'reader@example.com')).toBe('accepted');
	});

	it('refuses when the signed-in address is not the recipient', () => {
		expect(classifyInvitation(row(), 'someone-else@example.com')).toBe('wrong_email');
	});

	it('reads a missing row as not_found', () => {
		expect(classifyInvitation(null, 'reader@example.com')).toBe('not_found');
	});

	it('fails closed on an unknown status', () => {
		expect(classifyInvitation(row({ status: 'weird' }), 'reader@example.com')).toBe('revoked');
	});

	it('prefers the terminal status over expiry (an accepted expired row stays accepted)', () => {
		expect(classifyInvitation(row({ status: 'accepted', expiresAt: past }), 'x@y.z')).toBe(
			'accepted'
		);
	});
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { error } from '@sveltejs/kit';

/**
 * Route-level guard for /admin/readers invitation actions.
 *
 * The owner-only rule is the point of this file: an org admin can pass
 * better-auth's `invitation:create` permission, so the server guard must be the
 * site role. A regression that swaps `requireOwnerRole` for
 * `requireAdminRole` has to fail here, not in production.
 */

const { mocks } = vi.hoisted(() => {
	const mocks = {
		requireOwnerRole: vi.fn(async () => {}),
		inviteReader: vi.fn(),
		revokeInvitation: vi.fn(),
		resendInvitation: vi.fn()
	};
	return { mocks };
});

vi.mock('$lib/server/authz', () => ({ requireOwnerRole: mocks.requireOwnerRole }));
vi.mock('$lib/server/invitations/service', () => ({
	inviteReader: mocks.inviteReader,
	revokeInvitation: mocks.revokeInvitation,
	resendInvitation: mocks.resendInvitation
}));

import { actions } from './+page.server';

type ActionResult = { status?: number; data?: Record<string, unknown> };

function makeEvent(fields: Record<string, string> = {}, path = '/admin/readers') {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) body.set(key, value);
	const url = new URL(`http://localhost:4173${path}`);
	return {
		request: new Request(url, { method: 'POST', body }),
		locals: { user: { id: 'owner-1' } },
		url
	};
}

async function callAction(name: string, fields: Record<string, string> = {}) {
	try {
		return (await (actions as Record<string, (event: never) => Promise<unknown>>)[name](
			makeEvent(fields) as never
		)) as ActionResult;
	} catch (thrown) {
		return { thrown } as unknown as ActionResult & { thrown: unknown };
	}
}

beforeEach(() => {
	mocks.requireOwnerRole.mockReset();
	mocks.requireOwnerRole.mockImplementation(async () => {});
	mocks.inviteReader.mockReset();
	mocks.revokeInvitation.mockReset();
	mocks.resendInvitation.mockReset();
});

describe('owner-only guard', () => {
	it('rejects every action for a non-owner before the service runs', async () => {
		for (const name of ['invite', 'revoke', 'resend']) {
			mocks.requireOwnerRole.mockImplementationOnce(async () => {
				throw error(403, { message: 'Owner permission required.' });
			});
			const result = await callAction(name, { email: 'a@b.c', role: 'member', invitationId: 'x' });
			expect((result as { thrown?: { status?: number } }).thrown?.status).toBe(403);
		}
		expect(mocks.inviteReader).not.toHaveBeenCalled();
		expect(mocks.revokeInvitation).not.toHaveBeenCalled();
		expect(mocks.resendInvitation).not.toHaveBeenCalled();
	});
});

describe('invite', () => {
	it('rejects a role the owner may not hand out', async () => {
		const result = await callAction('invite', { email: 'a@b.c', role: 'owner' });
		expect(result.status).toBe(400);
		expect(mocks.inviteReader).not.toHaveBeenCalled();
	});

	it('rejects a blank email without calling the service', async () => {
		const result = await callAction('invite', { email: '   ', role: 'member' });
		expect(result.status).toBe(400);
		expect(mocks.inviteReader).not.toHaveBeenCalled();
	});

	it('maps a duplicate invitation to 409', async () => {
		mocks.inviteReader.mockResolvedValue({ kind: 'already_invited' });
		const result = await callAction('invite', { email: 'a@b.c', role: 'member' });
		expect(result.status).toBe(409);
		expect(String(result.data?.error)).not.toBe('');
	});

	it('maps unconfigured mail to 503 and a created invitation to success', async () => {
		mocks.inviteReader.mockResolvedValueOnce({ kind: 'mail_unavailable' });
		expect((await callAction('invite', { email: 'a@b.c', role: 'member' })).status).toBe(503);

		mocks.inviteReader.mockResolvedValueOnce({
			kind: 'invited',
			invitationId: 'inv-1',
			expiresAt: new Date()
		});
		const success = await callAction('invite', { email: 'a@b.c', role: 'reviewer' });
		expect(success.status).toBeUndefined();
		expect(success).toMatchObject({ invited: true, email: 'a@b.c' });
		expect(mocks.inviteReader).toHaveBeenCalledWith(
			expect.objectContaining({
				email: 'a@b.c',
				role: 'reviewer',
				actorId: 'owner-1'
			})
		);
	});
});

describe('revoke / resend', () => {
	it('requires the invitation id', async () => {
		expect((await callAction('revoke', {})).status).toBe(400);
		expect((await callAction('resend', {})).status).toBe(400);
		expect(mocks.revokeInvitation).not.toHaveBeenCalled();
		expect(mocks.resendInvitation).not.toHaveBeenCalled();
	});

	it('maps a stale invitation to 409 for both actions', async () => {
		mocks.revokeInvitation.mockResolvedValue({ kind: 'not_pending' });
		mocks.resendInvitation.mockResolvedValue({ kind: 'not_pending' });
		expect((await callAction('revoke', { invitationId: 'inv-1' })).status).toBe(409);
		expect((await callAction('resend', { invitationId: 'inv-1' })).status).toBe(409);
	});

	it('returns success payloads on the happy path', async () => {
		mocks.revokeInvitation.mockResolvedValue({ kind: 'revoked' });
		mocks.resendInvitation.mockResolvedValue({ kind: 'resent', expiresAt: new Date() });
		expect(await callAction('revoke', { invitationId: 'inv-1' })).toMatchObject({
			revoked: true
		});
		expect(await callAction('resend', { invitationId: 'inv-1' })).toMatchObject({
			resent: true
		});
		expect(mocks.resendInvitation).toHaveBeenCalledWith(
			expect.objectContaining({ invitationId: 'inv-1', actorId: 'owner-1' })
		);
	});
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Accept page contract: signed-out visitors are sent to login with a return
 * path; the three terminal states are decided from the row (the plugin answers
 * all of them with INVITATION_NOT_FOUND); a successful accept lands the user
 * where their new role can actually be used.
 */

const { mocks } = vi.hoisted(() => ({
	mocks: {
		describeInvitation: vi.fn(),
		acceptInvitationForUser: vi.fn()
	}
}));

vi.mock('$lib/server/invitations/service', () => ({
	describeInvitation: mocks.describeInvitation,
	acceptInvitationForUser: mocks.acceptInvitationForUser
}));

import { actions, load } from './+page.server';

const future = new Date(Date.now() + 3_600_000);
const past = new Date(Date.now() - 3_600_000);

function view(overrides: Record<string, unknown> = {}) {
	return {
		id: 'inv-1',
		email: 'reader@example.com',
		role: 'member',
		status: 'pending',
		organizationId: 'org-1',
		inviterId: 'owner-1',
		expiresAt: future,
		createdAt: past,
		organizationName: 'Web Lair',
		inviterName: 'Owner',
		...overrides
	};
}

async function callLoad(locals: Record<string, unknown>) {
	try {
		return (await (load as (event: never) => Promise<unknown>)({
			params: { id: 'inv-1' },
			locals,
			url: new URL('http://localhost:4173/invitation/inv-1')
		} as never)) as Record<string, unknown>;
	} catch (thrown) {
		return { thrown } as unknown as Record<string, unknown>;
	}
}

interface AcceptCallResult {
	status?: number;
	data?: Record<string, unknown>;
	thrown?: { status?: number; location?: string };
}

async function callAccept(locals: Record<string, unknown>): Promise<AcceptCallResult> {
	const url = new URL('http://localhost:4173/invitation/inv-1');
	try {
		return (await (actions.accept as (event: never) => Promise<unknown>)({
			params: { id: 'inv-1' },
			locals,
			url,
			request: new Request(url, { method: 'POST' })
		} as never)) as AcceptCallResult;
	} catch (thrown) {
		return { thrown: thrown as AcceptCallResult['thrown'] };
	}
}

const reader = { id: 'reader-1', email: 'reader@example.com', emailVerified: true };

beforeEach(() => {
	mocks.describeInvitation.mockReset();
	mocks.acceptInvitationForUser.mockReset();
});

describe('load', () => {
	it('sends a signed-out visitor to login and keeps the return path', async () => {
		const result = await callLoad({ user: null });
		const thrown = (result as { thrown?: { status?: number; location?: string } }).thrown;
		expect(thrown?.status).toBe(303);
		expect(thrown?.location).toBe('/login?redirectTo=%2Finvitation%2Finv-1');
	});

	it('renders the ready state for the invited address', async () => {
		mocks.describeInvitation.mockResolvedValue(view());
		const result = await callLoad({ user: reader });
		expect(result.state).toBe('ready');
		expect(result.emailVerified).toBe(true);
	});

	it('keeps the three terminal states apart', async () => {
		mocks.describeInvitation.mockResolvedValueOnce(view({ expiresAt: past }));
		expect((await callLoad({ user: reader })).state).toBe('expired');

		mocks.describeInvitation.mockResolvedValueOnce(view({ status: 'canceled' }));
		expect((await callLoad({ user: reader })).state).toBe('revoked');

		mocks.describeInvitation.mockResolvedValueOnce(view({ status: 'accepted' }));
		expect((await callLoad({ user: reader })).state).toBe('accepted');
	});

	it('flags a different signed-in account', async () => {
		mocks.describeInvitation.mockResolvedValue(view());
		const result = await callLoad({ user: { ...reader, email: 'other@example.com' } });
		expect(result.state).toBe('wrong_email');
	});

	it('answers not_found when the row is gone', async () => {
		mocks.describeInvitation.mockResolvedValue(null);
		expect((await callLoad({ user: reader })).state).toBe('not_found');
	});
});

describe('accept action', () => {
	it('redirects a plain member home and a reviewer to the queue they can now use', async () => {
		mocks.acceptInvitationForUser.mockResolvedValueOnce({ kind: 'accepted', role: 'member' });
		const member = await callAccept({ user: reader });
		expect((member as { thrown?: { status?: number; location?: string } }).thrown).toMatchObject({
			status: 303,
			location: '/'
		});

		mocks.acceptInvitationForUser.mockResolvedValueOnce({ kind: 'accepted', role: 'reviewer' });
		const reviewer = await callAccept({ user: reader });
		expect((reviewer as { thrown?: { status?: number; location?: string } }).thrown).toMatchObject({
			status: 303,
			location: '/admin/comments'
		});
	});

	it('maps each terminal outcome to a readable failure', async () => {
		for (const [kind, status] of [
			['expired', 400],
			['revoked', 400],
			['accepted_already', 400],
			['wrong_email', 403],
			['email_unverified', 403],
			['not_found', 404]
		] as const) {
			mocks.acceptInvitationForUser.mockResolvedValueOnce({ kind });
			const result = await callAccept({ user: reader });
			expect(result.status).toBe(status);
			expect(String(result.data?.error)).not.toBe('');
		}
	});

	it('sends a signed-out POST to login instead of accepting', async () => {
		const result = await callAccept({ user: null });
		expect((result as { thrown?: { status?: number } }).thrown?.status).toBe(303);
		expect(mocks.acceptInvitationForUser).not.toHaveBeenCalled();
	});
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APIError } from 'better-auth/api';

/**
 * Invitation service contract: outcomes the UI maps to readable states, audit
 * rows for every action, and the resend that renews the SAME row (the plugin
 * would mint a second one for an expired invitation).
 */

const { state, mocks } = vi.hoisted(() => {
	const state = {
		selectResults: [] as unknown[][],
		updateResult: [{ id: 'inv-1' }] as Array<{ id: string }>,
		inserted: [] as Array<Record<string, unknown>>,
		deleted: [] as string[],
		mailAvailable: true,
		organizationId: 'org-1' as string | null
	};
	const mocks = {
		createInvitation: vi.fn(),
		cancelInvitation: vi.fn(),
		acceptInvitation: vi.fn(),
		recordActivity: vi.fn(async () => {}),
		sendInvitationMail: vi.fn(async () => {}),
		getSiteOrganizationId: vi.fn(async () => state.organizationId),
		isMailDeliveryAvailable: vi.fn(() => state.mailAvailable)
	};
	return { state, mocks };
});

vi.mock('drizzle-orm', () => ({
	and: vi.fn((...parts: unknown[]) => parts),
	eq: vi.fn((column: unknown, value: unknown) => ({ column, value })),
	desc: vi.fn((column: unknown) => column)
}));

vi.mock('$lib/server/auth', () => ({
	auth: {
		api: {
			createInvitation: mocks.createInvitation,
			cancelInvitation: mocks.cancelInvitation,
			acceptInvitation: mocks.acceptInvitation
		}
	}
}));

vi.mock('$lib/server/auth/site-organization', () => ({
	getSiteOrganizationId: mocks.getSiteOrganizationId
}));

vi.mock('$lib/server/audit', () => ({ recordActivity: mocks.recordActivity }));

vi.mock('$lib/server/mail/transport', () => ({
	isMailDeliveryAvailable: mocks.isMailDeliveryAvailable
}));

vi.mock('./mail', () => ({ sendInvitationMail: mocks.sendInvitationMail }));

vi.mock('$lib/server/db/auth.schema', () => ({
	invitation: {
		id: 'id',
		email: 'email',
		role: 'role',
		status: 'status',
		organizationId: 'organizationId',
		inviterId: 'inviterId',
		expiresAt: 'expiresAt',
		createdAt: 'createdAt'
	},
	organization: { id: 'id', name: 'name' },
	user: { id: 'id', name: 'name', email: 'email' },
	member: { id: 'id', organizationId: 'organizationId', userId: 'userId' }
}));

/** Thenable select chain: the service awaits `.where()`, or `.orderBy().limit()`. */
function selectChain() {
	const result = state.selectResults.shift() ?? [];
	const chain = {
		orderBy: () => chain,
		limit: async () => result,
		then: (resolve: (value: unknown[]) => unknown, reject?: (reason: unknown) => unknown) =>
			Promise.resolve(result).then(resolve, reject)
	};
	return chain;
}

vi.mock('$lib/server/db', () => ({
	db: {
		select: vi.fn(() => ({
			from: vi.fn(() => ({ where: vi.fn(() => selectChain()) }))
		})),
		insert: vi.fn(() => ({
			values: vi.fn(async (values: Record<string, unknown>) => {
				state.inserted.push(values);
			})
		})),
		delete: vi.fn(() => ({
			where: vi.fn(async () => {
				state.deleted.push('deleted');
			})
		})),
		update: vi.fn(() => ({
			set: vi.fn(() => ({
				where: vi.fn(() => ({
					returning: vi.fn(async () => state.updateResult)
				}))
			}))
		}))
	}
}));

import {
	acceptInvitationForUser,
	inviteReader,
	resendInvitation,
	revokeInvitation
} from './service';

const HEADERS = new Headers({ cookie: 'session=test' });
const future = new Date(Date.now() + 3_600_000);
const past = new Date(Date.now() - 3_600_000);

function invitationRow(overrides: Record<string, unknown> = {}) {
	return {
		id: 'inv-1',
		email: 'reader@example.com',
		role: 'member',
		status: 'pending',
		organizationId: 'org-1',
		inviterId: 'owner-1',
		expiresAt: future,
		createdAt: past,
		...overrides
	};
}

function apiError(code: string) {
	return APIError.from('BAD_REQUEST', { message: code, code });
}

beforeEach(() => {
	state.selectResults = [];
	state.updateResult = [{ id: 'inv-1' }];
	state.inserted = [];
	state.deleted = [];
	state.mailAvailable = true;
	state.organizationId = 'org-1';
	mocks.createInvitation.mockReset();
	mocks.cancelInvitation.mockReset();
	mocks.acceptInvitation.mockReset();
	mocks.recordActivity.mockClear();
	mocks.sendInvitationMail.mockReset();
	mocks.sendInvitationMail.mockImplementation(async () => {});
	mocks.getSiteOrganizationId.mockClear();
	mocks.isMailDeliveryAvailable.mockClear();
});

describe('inviteReader', () => {
	it('rejects a malformed email before touching the database', async () => {
		const outcome = await inviteReader({
			email: 'not-an-email',
			role: 'member',
			actorId: 'owner-1'
		});
		expect(outcome).toEqual({ kind: 'invalid_email' });
		expect(state.inserted).toEqual([]);
	});

	it('refuses when mail is unavailable, so no unmailable row is created', async () => {
		state.mailAvailable = false;
		const outcome = await inviteReader({
			email: 'reader@example.com',
			role: 'member',
			actorId: 'owner-1'
		});
		expect(outcome).toEqual({ kind: 'mail_unavailable' });
		expect(state.inserted).toEqual([]);
	});

	it('refuses an address that already belongs to an org member', async () => {
		state.selectResults = [[{ id: 'user-1' }], [{ id: 'member-1' }]];
		const outcome = await inviteReader({
			email: 'reader@example.com',
			role: 'member',
			actorId: 'owner-1'
		});
		expect(outcome).toEqual({ kind: 'already_member' });
		expect(state.inserted).toEqual([]);
	});

	it('refuses while an unexpired invitation is still pending', async () => {
		state.selectResults = [[], [{ id: 'inv-0', expiresAt: future }]];
		const outcome = await inviteReader({
			email: 'reader@example.com',
			role: 'member',
			actorId: 'owner-1'
		});
		expect(outcome).toEqual({ kind: 'already_invited' });
		expect(state.inserted).toEqual([]);
	});

	it('creates the row with the 48-hour expiry, mails the link and audits it', async () => {
		state.selectResults = [[], [], [{ name: 'Web Lair' }], [{ name: 'Owner' }]];
		const outcome = await inviteReader({
			email: ' Reader@Example.com ',
			role: 'reviewer',
			actorId: 'owner-1',
			origin: 'http://localhost:4173'
		});

		expect(outcome).toMatchObject({ kind: 'invited' });
		expect(state.inserted).toHaveLength(1);
		const row = state.inserted[0];
		expect(row).toMatchObject({
			email: 'reader@example.com',
			role: 'reviewer',
			status: 'pending',
			organizationId: 'org-1',
			inviterId: 'owner-1'
		});
		const ttlHours = ((row.expiresAt as Date).getTime() - Date.now()) / 3_600_000;
		expect(ttlHours).toBeGreaterThan(47.9);
		expect(ttlHours).toBeLessThan(48.1);

		expect(mocks.sendInvitationMail).toHaveBeenCalledWith(
			expect.objectContaining({
				id: row.id,
				email: 'reader@example.com',
				role: 'reviewer',
				organizationName: 'Web Lair',
				inviterName: 'Owner'
			})
		);
		expect(mocks.recordActivity).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				event: 'invitation.create',
				actorId: 'owner-1',
				payload: expect.objectContaining({
					invitation_id: row.id,
					email: 'reader@example.com',
					role: 'reviewer'
				})
			})
		);
	});

	it('renews an expired pending row instead of refusing it as a duplicate', async () => {
		state.selectResults = [[], [{ id: 'inv-0', expiresAt: past }], [{ name: 'Web Lair' }], []];
		const outcome = await inviteReader({
			email: 'reader@example.com',
			role: 'member',
			actorId: 'owner-1'
		});
		expect(outcome.kind).toBe('invited');
		expect(state.inserted).toHaveLength(1);
	});

	it('rolls the row back when the transport refuses the message', async () => {
		state.selectResults = [[], [], [{ name: 'Web Lair' }], [{ name: 'Owner' }]];
		mocks.sendInvitationMail.mockRejectedValueOnce(new Error('smtp down'));

		const outcome = await inviteReader({
			email: 'reader@example.com',
			role: 'member',
			actorId: 'owner-1'
		});

		expect(outcome).toEqual({ kind: 'mail_failed', message: 'smtp down' });
		expect(state.deleted).toHaveLength(1);
		expect(mocks.recordActivity).not.toHaveBeenCalled();
	});

	it('reports a missing site organization instead of throwing', async () => {
		state.organizationId = null;
		expect(
			await inviteReader({ email: 'reader@example.com', role: 'member', actorId: 'owner-1' })
		).toEqual({ kind: 'no_organization' });
	});
});

describe('revokeInvitation', () => {
	it('cancels a pending row and audits it', async () => {
		state.selectResults = [[invitationRow()]];
		mocks.cancelInvitation.mockResolvedValue({ id: 'inv-1' });

		const outcome = await revokeInvitation({
			invitationId: 'inv-1',
			actorId: 'owner-1',
			headers: HEADERS
		});

		expect(outcome).toEqual({ kind: 'revoked' });
		expect(mocks.cancelInvitation).toHaveBeenCalledWith({
			body: { invitationId: 'inv-1' },
			headers: HEADERS
		});
		expect(mocks.recordActivity).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ event: 'invitation.revoke', actorId: 'owner-1' })
		);
	});

	it('refuses to cancel an already accepted invitation', async () => {
		state.selectResults = [[invitationRow({ status: 'accepted' })]];
		expect(
			await revokeInvitation({ invitationId: 'inv-1', actorId: 'owner-1', headers: HEADERS })
		).toEqual({ kind: 'not_pending' });
		expect(mocks.cancelInvitation).not.toHaveBeenCalled();
	});

	it('answers not_found for an unknown id', async () => {
		state.selectResults = [[]];
		expect(
			await revokeInvitation({ invitationId: 'nope', actorId: 'owner-1', headers: HEADERS })
		).toEqual({ kind: 'not_found' });
	});
});

describe('resendInvitation', () => {
	it('renews the same expired row instead of creating a second invitation', async () => {
		state.selectResults = [
			[invitationRow({ expiresAt: past })], // findInvitation
			[{ name: 'Web Lair' }], // organization name
			[{ name: 'Owner' }] // inviter name
		];

		const outcome = await resendInvitation({
			invitationId: 'inv-1',
			actorId: 'owner-1',
			origin: 'http://localhost:4173'
		});

		expect(outcome.kind).toBe('resent');
		if (outcome.kind === 'resent') {
			expect(outcome.expiresAt.getTime()).toBeGreaterThan(Date.now());
		}
		expect(mocks.sendInvitationMail).toHaveBeenCalledWith(
			expect.objectContaining({
				id: 'inv-1',
				email: 'reader@example.com',
				organizationName: 'Web Lair',
				origin: 'http://localhost:4173'
			})
		);
		expect(mocks.recordActivity).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ event: 'invitation.resend', actorId: 'owner-1' })
		);
	});

	it('does not resend a row that is no longer pending', async () => {
		state.selectResults = [[invitationRow({ status: 'canceled' })], [], []];
		expect(await resendInvitation({ invitationId: 'inv-1', actorId: 'owner-1' })).toEqual({
			kind: 'not_pending'
		});
		expect(mocks.sendInvitationMail).not.toHaveBeenCalled();
	});

	it('reports a mail failure and still leaves the row renewed', async () => {
		state.selectResults = [[invitationRow({ expiresAt: past })], [{ name: 'Web Lair' }], []];
		mocks.sendInvitationMail.mockRejectedValueOnce(new Error('smtp down'));

		const outcome = await resendInvitation({ invitationId: 'inv-1', actorId: 'owner-1' });
		expect(outcome).toEqual({ kind: 'failed', message: 'smtp down' });
	});
});

describe('acceptInvitationForUser', () => {
	const user = { id: 'reader-1', email: 'reader@example.com', emailVerified: true };

	it('refuses a different signed-in address without calling the plugin', async () => {
		state.selectResults = [[invitationRow()]];
		const outcome = await acceptInvitationForUser({
			invitationId: 'inv-1',
			user: { ...user, email: 'other@example.com' },
			headers: HEADERS
		});
		expect(outcome).toEqual({ kind: 'wrong_email' });
		expect(mocks.acceptInvitation).not.toHaveBeenCalled();
	});

	it('requires a verified email before accepting', async () => {
		state.selectResults = [[invitationRow()]];
		const outcome = await acceptInvitationForUser({
			invitationId: 'inv-1',
			user: { ...user, emailVerified: false },
			headers: HEADERS
		});
		expect(outcome).toEqual({ kind: 'email_unverified' });
		expect(mocks.acceptInvitation).not.toHaveBeenCalled();
	});

	it('accepts through the plugin and audits the member role', async () => {
		state.selectResults = [[invitationRow({ role: 'reviewer' })]];
		mocks.acceptInvitation.mockResolvedValue({
			invitation: invitationRow({ role: 'reviewer', status: 'accepted' }),
			member: { id: 'member-1', role: 'reviewer' }
		});

		const outcome = await acceptInvitationForUser({
			invitationId: 'inv-1',
			user,
			headers: HEADERS
		});

		expect(outcome).toEqual({ kind: 'accepted', role: 'reviewer' });
		expect(mocks.recordActivity).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				event: 'invitation.accept',
				actorId: 'reader-1',
				payload: expect.objectContaining({ role: 'reviewer', member_id: 'member-1' })
			})
		);
	});

	it('keeps the three terminal states apart before the plugin is called', async () => {
		state.selectResults = [[invitationRow({ expiresAt: past })], [], []];
		expect(
			await acceptInvitationForUser({ invitationId: 'inv-1', user, headers: HEADERS })
		).toEqual({ kind: 'expired' });

		state.selectResults = [[invitationRow({ status: 'canceled' })]];
		expect(
			await acceptInvitationForUser({ invitationId: 'inv-1', user, headers: HEADERS })
		).toEqual({ kind: 'revoked' });

		state.selectResults = [[invitationRow({ status: 'accepted' })]];
		expect(
			await acceptInvitationForUser({ invitationId: 'inv-1', user, headers: HEADERS })
		).toEqual({ kind: 'accepted_already' });
		expect(mocks.acceptInvitation).not.toHaveBeenCalled();
	});

	it('maps the plugin race (row vanished between read and write) to not_found', async () => {
		state.selectResults = [[invitationRow()]];
		mocks.acceptInvitation.mockRejectedValueOnce(apiError('INVITATION_NOT_FOUND'));
		expect(
			await acceptInvitationForUser({ invitationId: 'inv-1', user, headers: HEADERS })
		).toEqual({ kind: 'not_found' });
	});
});

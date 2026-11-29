import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Route-level tests for the /admin/maintenance/runs actions: guard-first for
 * the typecheck enqueue, the audit row it records, and the failure mapping
 * (an enqueue rejection answers 400, never a 500 form page).
 */

const { mocks, state } = vi.hoisted(() => {
	const state = {
		enqueueCalls: [] as unknown[][],
		auditCalls: [] as Record<string, unknown>[]
	};
	const mocks = {
		requireAdminRole: vi.fn(async () => {}),
		enqueueJob: vi.fn(async (...args: unknown[]) => {
			state.enqueueCalls.push(args);
			return { id: 'run-1', deduplicated: false };
		}),
		recordActivity: vi.fn(async (_executor: unknown, input: Record<string, unknown>) => {
			state.auditCalls.push(input);
		})
	};
	return { mocks, state };
});

vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/db/system', () => ({ jobRuns: {} }));
vi.mock('$lib/server/authz', () => ({ requireAdminRole: mocks.requireAdminRole }));
vi.mock('$lib/server/audit', () => ({ recordActivity: mocks.recordActivity }));
vi.mock('$lib/server/config/options-registry', () => ({
	getOption: vi.fn(async () => 'Etc/UTC')
}));
vi.mock('$lib/server/jobs/data-dir', () => ({ resolveDataDir: () => '/data' }));
vi.mock('$lib/server/jobs/script-source', () => ({
	createJobScriptsSource: () => ({ list: async () => [] })
}));
vi.mock('$lib/server/jobs/queue', () => ({ enqueueJob: mocks.enqueueJob }));

import { actions } from './+page.server';

const guardMock = vi.mocked(mocks.requireAdminRole);

async function callTypecheck() {
	try {
		const result = (await (
			actions as unknown as Record<string, (event: never) => Promise<unknown>>
		).typecheck({ locals: { user: { id: 'admin-1' } } } as never)) as Record<string, unknown>;
		return { result, thrown: undefined as unknown };
	} catch (thrown) {
		return { result: undefined, thrown };
	}
}

describe('admin maintenance runs actions', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		state.enqueueCalls = [];
		state.auditCalls = [];
	});

	it('typecheck requires the admin role before enqueueing', async () => {
		guardMock.mockRejectedValueOnce(new Error('redirect: no session'));
		const { thrown } = await callTypecheck();
		expect(thrown).toBeInstanceOf(Error);
		expect(state.enqueueCalls).toHaveLength(0);
	});

	it('typecheck enqueues jobs.typecheck and audits job.run', async () => {
		const { result } = await callTypecheck();
		expect(result).toMatchObject({ queued: true, name: 'jobs.typecheck' });
		expect(state.enqueueCalls[0]).toEqual([{}, 'jobs.typecheck', 'manual']);
		expect(state.auditCalls[0]).toMatchObject({
			event: 'job.run',
			actorId: 'admin-1',
			payload: { name: 'jobs.typecheck', trigger: 'manual', deduplicated: false }
		});
	});

	it('an enqueue failure answers 400 with no audit row', async () => {
		mocks.enqueueJob.mockRejectedValueOnce(new Error('job does not allow manual runs'));
		const { result } = await callTypecheck();
		expect(result).toMatchObject({ status: 400 });
		expect(state.auditCalls).toHaveLength(0);
	});
});

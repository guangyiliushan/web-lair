import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Route-level tests for /admin/debug: the guard runs first, the database
 * section is the masked read the Storage page already uses, the storage card
 * carries a digest instead of the raw fingerprint, and every section
 * degrades to `null` instead of taking the page down.
 */

const { mocks, state } = vi.hoisted(() => {
	const state = {
		executeCalls: 0,
		countCalls: 0,
		ledgerRows: [{ applied: 7, latest: 1767225600000 }] as Array<Record<string, unknown>>,
		runRows: [] as Array<{ status: string; count: number }>,
		scriptCount: 0,
		activeResult: null as unknown,
		executeError: null as unknown,
		countError: null as unknown
	};
	/** Reads the literal SQL text out of a drizzle `sql` template object. */
	const sqlText = (query: unknown): string => {
		const chunks = (query as { queryChunks?: unknown[] })?.queryChunks ?? [];
		return chunks
			.map((chunk) => {
				const value = (chunk as { value?: unknown })?.value;
				if (typeof value === 'string') return value;
				if (Array.isArray(value)) return value.join('');
				return '';
			})
			.join('');
	};
	const mocks = {
		requireAdminRole: vi.fn(async () => {}),
		getOption: vi.fn(async () => state.activeResult),
		execute: vi.fn(async (query: unknown) => {
			state.executeCalls++;
			if (state.executeError) throw state.executeError;
			return sqlText(query).includes('__drizzle_migrations') ? state.ledgerRows : state.runRows;
		}),
		count: vi.fn(async () => {
			state.countCalls++;
			if (state.countError) throw state.countError;
			return state.scriptCount;
		})
	};
	return { mocks, state };
});

vi.mock('$env/dynamic/private', () => ({
	env: { DATABASE_URL: 'postgres://app:super-secret@db.example.com:5432/lair?sslmode=require' }
}));
vi.mock('$lib/server/db', () => ({
	db: { execute: mocks.execute, $count: mocks.count }
}));
vi.mock('$lib/server/authz', () => ({ requireAdminRole: mocks.requireAdminRole }));
vi.mock('$lib/server/config/options-registry', () => ({ getOption: mocks.getOption }));

import { load } from './+page.server';

const ACTIVE = {
	config: {
		driver: 's3',
		providerType: 'r2',
		endpoint: 'https://account.r2.cloudflarestorage.com',
		region: 'auto',
		bucket: 'lair-media',
		forcePathStyle: true,
		publicBaseUrl: 'https://cdn.example'
	},
	previous: null,
	activatedAt: '2026-01-02T03:04:05.000Z'
};

async function callLoad() {
	return (await load({} as never)) as unknown as {
		headerTitle: string;
		app: { version: string; runtime: string };
		database: {
			mode: string;
			host: string;
			displayHost: string;
			database: string;
			sslMode: string | null;
			migrations: {
				applied: number;
				latestAt: string | null;
				upToDate: boolean | null;
				expected: number | null;
			};
		} | null;
		storage: {
			driver: string;
			providerType: string | null;
			fingerprint: string;
			activatedAt: string | null;
		} | null;
		jobs: {
			scripts: number;
			runs: { total: number; queued: number; running: number; failed: number };
		} | null;
	};
}

describe('admin debug load', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		state.executeCalls = 0;
		state.countCalls = 0;
		state.runRows = [
			{ status: 'succeeded', count: 7 },
			{ status: 'failed', count: 2 },
			{ status: 'queued', count: 1 }
		];
		state.scriptCount = 4;
		state.activeResult = ACTIVE;
		state.executeError = null;
		state.countError = null;
	});

	it('requires the admin role before reading anything', async () => {
		mocks.requireAdminRole.mockRejectedValueOnce(new Error('redirect: no session'));
		await expect(callLoad()).rejects.toThrow('redirect: no session');
		expect(state.executeCalls).toBe(0);
		expect(state.countCalls).toBe(0);
		expect(mocks.getOption).not.toHaveBeenCalled();
	});

	it('reports the app version and a masked database target', async () => {
		const data = await callLoad();

		expect(data.headerTitle).toBeTruthy();
		expect(data.app.version).toMatch(/^\d+\.\d+\.\d+/);
		expect(data.app.runtime).toMatch(/^Node\.js v\d+/);
		expect(data.database).toMatchObject({
			mode: 'external',
			host: 'db.…',
			displayHost: 'db.…:5432',
			database: 'lair',
			sslMode: 'require'
		});
		expect(data.database?.migrations.applied).toBe(7);
		expect(data.database?.migrations.expected).toBeGreaterThan(0);
		// Nothing that reaches the page may carry the password or the raw host.
		const serialized = JSON.stringify(data);
		expect(serialized).not.toContain('super-secret');
		expect(serialized).not.toContain('db.example.com');
	});

	it('shows a digest for the live storage provider, never the raw fingerprint', async () => {
		const data = await callLoad();

		expect(data.storage?.driver).toBe('r2');
		expect(data.storage?.providerType).toBe('r2');
		expect(data.storage?.fingerprint).toMatch(/^[0-9a-f]{12}$/);
		expect(data.storage?.activatedAt).toBe('2026-01-02T03:04:05.000Z');
		const serialized = JSON.stringify(data.storage);
		expect(serialized).not.toContain('cloudflarestorage');
		expect(serialized).not.toContain('lair-media');
	});

	it('folds the job ledger by status and counts the script rows', async () => {
		const data = await callLoad();

		expect(data.jobs).toEqual({
			scripts: 4,
			runs: { total: 10, queued: 1, running: 0, failed: 2 }
		});
	});

	it('degrades each section to null instead of failing the page', async () => {
		state.executeError = new Error('relation "job_runs" does not exist');
		state.countError = new Error('relation "job_scripts" does not exist');
		mocks.getOption.mockRejectedValueOnce(new Error('options table missing'));

		const data = await callLoad();

		expect(data.jobs).toBeNull();
		expect(data.storage).toBeNull();
		// readDatabaseStatus degrades internally: applied 0, no up-to-date claim.
		expect(data.database).toMatchObject({ mode: 'external', host: 'db.…' });
		expect(data.database?.migrations.applied).toBe(0);
		expect(data.database?.migrations.upToDate).toBeNull();
		expect(data.app.version).toBeTruthy();
	});
});

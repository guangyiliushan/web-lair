import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notes, posts } from '$lib/server/db/content';
import { getOption } from '$lib/server/config/options-registry';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

/**
 * License writes are single-key meta merges: `jsonb_set` keeps a concurrent
 * `meta.emotions` writer intact, `#-` removes a cleared override, and the
 * timestamp stays pinned so a metadata-only change cannot mark a post as
 * edited.
 */
const { dbMock, state } = vi.hoisted(() => ({
	dbMock: {} as Record<string, unknown>,
	state: {
		updates: [] as { table: unknown; values: Record<string, unknown> }[],
		results: [] as unknown[][]
	}
}));

vi.mock('$lib/server/db', () => ({ db: dbMock }));
vi.mock('$lib/server/config/options-registry', () => ({
	getOption: vi.fn(async () => ({ license: null, placement: 'footer' }))
}));

import {
	effectiveLicense,
	loadSiteLicenseSettings,
	setNoteLicense,
	setPostLicense
} from './content-license';
import { DEFAULT_SITE_LICENSE } from '$lib/utils/content-license';

const dialect = new PgDialect();
const render = (expression: unknown) => dialect.sqlToQuery(expression as SQL);

let currentTable: unknown;

const updateChain = {
	set(values: Record<string, unknown>) {
		state.updates.push({ table: currentTable, values });
		return { where: () => ({ returning: () => Promise.resolve(state.results.shift() ?? []) }) };
	}
};

beforeEach(() => {
	state.updates = [];
	state.results = [];
	currentTable = undefined;
	dbMock.update = (table: unknown) => {
		currentTable = table;
		return updateChain;
	};
});

describe('setPostLicense / setNoteLicense', () => {
	it('merges a license into posts.meta and pins updated_at', async () => {
		state.results = [[{ id: 'p1' }]];
		const ok = await setPostLicense('p1', { kind: 'spdx', id: 'MIT' });
		expect(ok).toBe(true);
		expect(state.updates[0].table).toBe(posts);
		const meta = render(state.updates[0].values.meta);
		expect(meta.sql).toContain('jsonb_set');
		expect(meta.sql).toContain(`'{license}'`);
		expect(meta.sql).toContain(`'{"kind":"spdx","id":"MIT"}'::jsonb`);
		const updatedAt = render(state.updates[0].values.updatedAt);
		expect(updatedAt.sql).toContain('"updated_at"');
	});

	it('removes the key when the override is cleared', async () => {
		state.results = [[{ id: 'p1' }]];
		await setPostLicense('p1', null);
		const meta = render(state.updates[0].values.meta);
		expect(meta.sql).toContain(`#-`);
		expect(meta.sql).toContain(`'{license}'`);
	});

	it('writes the suppression marker and targets the notes table', async () => {
		state.results = [[{ id: 'n1' }]];
		const ok = await setNoteLicense('n1', { kind: 'none' });
		expect(ok).toBe(true);
		expect(state.updates[0].table).toBe(notes);
		expect(render(state.updates[0].values.meta).sql).toContain(`'{"kind":"none"}'::jsonb`);
	});

	it('reports a missing row', async () => {
		state.results = [[]];
		expect(await setNoteLicense('gone', null)).toBe(false);
	});
});

describe('loadSiteLicenseSettings', () => {
	it('normalizes a malformed option back to off', async () => {
		vi.mocked(getOption).mockResolvedValueOnce({
			license: { kind: 'nope' },
			placement: 'footer'
		} as never);
		expect(await loadSiteLicenseSettings()).toEqual(DEFAULT_SITE_LICENSE);
	});
});

describe('effectiveLicense', () => {
	it('inherits the site default unless the content overrides it', () => {
		const site = { license: { kind: 'cc0' as const }, placement: 'footer' as const };
		expect(effectiveLicense(site, null)).toEqual({ kind: 'cc0' });
		expect(effectiveLicense(site, { kind: 'none' })).toBeNull();
		expect(effectiveLicense(site, { kind: 'spdx', id: 'MIT' })).toEqual({
			kind: 'spdx',
			id: 'MIT'
		});
	});

	it('suppresses an unknown stored value instead of inheriting the site default', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const site = { license: { kind: 'cc0' as const }, placement: 'footer' as const };
		expect(effectiveLicense(site, { kind: 'bogus' })).toBeNull();
		expect(warn).toHaveBeenCalledWith('[content-license] suppressing malformed stored override', {
			kind: 'bogus'
		});
		warn.mockRestore();
	});
});

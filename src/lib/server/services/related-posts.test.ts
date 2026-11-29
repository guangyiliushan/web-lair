import { describe, expect, it } from 'vitest';
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core';
import { postRelatedPosts } from '../db/content/index.ts';

/**
 * Unit tests for the related-posts service: the pure id normalizer, the read
 * shapes, and the write contract (unknown ids dropped, order preserved,
 * positions rewritten inside one transaction). The public read is pinned to
 * the shared visibility condition - a table full of drafts must never leak a
 * "read next" link to hidden content.
 */

import {
	MAX_RELATED_POSTS,
	normalizeRelatedIds,
	readRelatedForPublic,
	readRelatedSelection,
	saveRelatedSelection,
	type RelatedExecutor
} from './related-posts';

const dialect = new PgDialect();

const POST_ID = '33333333-3333-3333-3333-333333333333';
const ID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ID_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

interface Recorder {
	where: unknown[];
	orderBy: unknown[][];
	limit: unknown[];
}

function recorder(): Recorder {
	return { where: [], orderBy: [], limit: [] };
}

/** Chainable stand-in for a drizzle select builder that resolves to `result`. */
function selectChain(result: unknown[], rec: Recorder) {
	const self: Record<string, unknown> = {};
	for (const name of ['from', 'innerJoin', 'leftJoin']) self[name] = () => self;
	self.where = (condition: unknown) => {
		rec.where.push(condition);
		return self;
	};
	self.orderBy = (...args: unknown[]) => {
		rec.orderBy.push(args);
		return self;
	};
	self.limit = (value: unknown) => {
		rec.limit.push(value);
		return self;
	};
	self.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
		Promise.resolve(result).then(resolve, reject);
	return self;
}

interface ExecutorHarness {
	executor: RelatedExecutor;
	deletes: unknown[];
	inserts: unknown[][];
}

function makeExecutor(results: unknown[][], recs: Recorder[] = []): ExecutorHarness {
	let index = 0;
	const deletes: unknown[] = [];
	const inserts: unknown[][] = [];
	const executor = {
		select: () => selectChain(results[index] ?? [], recs[index++] ?? recorder()),
		transaction: async (callback: (tx: unknown) => unknown) => {
			const tx = {
				delete: () => ({
					where: (condition: unknown) => {
						deletes.push(condition);
						return Promise.resolve();
					}
				}),
				insert: () => ({
					values: (rows: unknown[]) => {
						inserts.push(rows);
						return Promise.resolve();
					}
				})
			};
			return callback(tx);
		}
	};
	return { executor: executor as unknown as RelatedExecutor, deletes, inserts };
}

const sqlText = (value: unknown): string => dialect.sqlToQuery(value as never).sql;

describe('normalizeRelatedIds', () => {
	it('keeps the author order, drops blanks, self references and duplicates', () => {
		expect(
			normalizeRelatedIds(POST_ID, [ID_B, '', ` ${ID_A} `, POST_ID, ID_B, 'not-a-uuid'])
		).toEqual([ID_B, ID_A]);
	});

	it('caps the list at the shared maximum', () => {
		const ids = Array.from(
			{ length: MAX_RELATED_POSTS + 3 },
			(_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
		);
		expect(normalizeRelatedIds(POST_ID, ids)).toHaveLength(MAX_RELATED_POSTS);
	});
});

describe('readRelatedSelection', () => {
	it('reads the author list for one post in position order', async () => {
		const rec = recorder();
		const rows = [
			{ id: ID_A, title: 'A', slug: 'a', lang: 'en', status: 'published', position: 0 }
		];
		const { executor } = makeExecutor([rows], [rec]);

		await expect(readRelatedSelection(executor, POST_ID)).resolves.toEqual(rows);
		expect(sqlText(rec.where[0])).toContain('"post_id"');
		expect(rec.orderBy[0].map(sqlText).join(' ')).toMatch(/"position" asc/);
	});
});

describe('saveRelatedSelection', () => {
	it('drops ids that no longer resolve, keeps the author order and rewrites positions', async () => {
		// The existence select answers in the WRONG order on purpose: the stored
		// positions must follow the submitted list, not the row order.
		const { executor, deletes, inserts } = makeExecutor([[{ id: ID_B }, { id: ID_A }]]);

		const kept = await saveRelatedSelection(executor, POST_ID, [ID_A, ID_C, ID_B]);

		expect(kept).toEqual([ID_A, ID_B]);
		expect(deletes).toHaveLength(1);
		expect(inserts[0]).toEqual([
			{ postId: POST_ID, relatedPostId: ID_A, position: 0 },
			{ postId: POST_ID, relatedPostId: ID_B, position: 1 }
		]);
	});

	it('clears the list without inserting when nothing survives', async () => {
		const { executor, deletes, inserts } = makeExecutor([[]]);

		await expect(saveRelatedSelection(executor, POST_ID, ['nope'])).resolves.toEqual([]);
		expect(deletes).toHaveLength(1);
		expect(inserts).toHaveLength(0);
	});

	it('an empty selection only deletes (the section disappears)', async () => {
		const { executor, deletes, inserts } = makeExecutor([]);

		await expect(saveRelatedSelection(executor, POST_ID, [])).resolves.toEqual([]);
		expect(deletes).toHaveLength(1);
		expect(inserts).toHaveLength(0);
	});
});

describe('readRelatedForPublic', () => {
	it('filters to visible posts, prefers the reader language and caps the list', async () => {
		const rec = recorder();
		const rows = [{ slug: 'b', title: 'B', summary: 'Brief', lang: 'en' }];
		const { executor } = makeExecutor([rows], [rec]);

		const now = new Date('2026-05-01T00:00:00Z');
		await expect(
			readRelatedForPublic(executor, { postId: POST_ID, lang: 'en', limit: 2, now })
		).resolves.toEqual(rows);

		expect(rec.limit).toEqual([2]);
		const where = sqlText(rec.where[0]);
		expect(where).toContain('"status" in');
		expect(where).toContain('"published_at" <=');
		const order = rec.orderBy[0].map(sqlText).join(' | ');
		expect(order).toContain('case when');
		expect(order).toContain('"lang"');
		expect(order).toMatch(/"position" asc/);
	});
});

describe('post_related_posts schema', () => {
	it('cascades both edges, so deleting either post cleans the list up', () => {
		const { foreignKeys } = getTableConfig(postRelatedPosts);
		const rules = foreignKeys.map((fk) => (fk as unknown as { onDelete?: string }).onDelete);
		expect(rules).toHaveLength(2);
		expect(rules.every((rule) => rule === 'cascade')).toBe(true);
	});
});

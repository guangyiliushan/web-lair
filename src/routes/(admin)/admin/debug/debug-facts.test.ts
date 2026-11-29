import { describe, expect, it } from 'vitest';
import { formatDatabaseHost, maskStorageFingerprint, summarizeJobRuns } from './debug-facts';

/**
 * The /admin/debug page must never echo addressing details: the storage card
 * shows a digest of the provider fingerprint, and the counters must not drift
 * from the run total when a status is unknown.
 */
describe('debug facts', () => {
	it('maskStorageFingerprint is stable, short and drops the raw addressing', () => {
		const raw =
			's3|r2|https://account.r2.cloudflarestorage.com|lair-media|path|https://cdn.example';
		const masked = maskStorageFingerprint(raw);

		expect(masked).toMatch(/^[0-9a-f]{12}$/);
		expect(masked).toBe(maskStorageFingerprint(raw));
		expect(masked).not.toContain('cloudflarestorage');
		expect(masked).not.toContain('|');
		// A different endpoint must move the digest.
		expect(maskStorageFingerprint(raw.replace('https://cdn.example', 'https://other'))).not.toBe(
			masked
		);
	});

	it('summarizeJobRuns folds statuses and keeps the total honest', () => {
		expect(
			summarizeJobRuns([
				{ status: 'succeeded', count: 41 },
				{ status: 'failed', count: 2 },
				{ status: 'queued', count: 1 },
				{ status: 'running', count: 1 },
				{ status: 'skipped', count: 5 }
			])
		).toEqual({ total: 50, queued: 1, running: 1, failed: 2 });
	});

	it('summarizeJobRuns tolerates an empty ledger and unknown statuses', () => {
		expect(summarizeJobRuns([])).toEqual({ total: 0, queued: 0, running: 0, failed: 0 });
		expect(summarizeJobRuns([{ status: 'cancelled', count: 3 }])).toEqual({
			total: 3,
			queued: 0,
			running: 0,
			failed: 0
		});
	});

	it('formatDatabaseHost appends the port only when DATABASE_URL carried one', () => {
		expect(formatDatabaseHost('db.…', '5432')).toBe('db.…:5432');
		expect(formatDatabaseHost('localhost', null)).toBe('localhost');
	});
});

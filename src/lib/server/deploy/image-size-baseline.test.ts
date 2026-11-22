import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Image size freeze.
 *
 * `deploy/image-size-baseline.json` is enforced by the PR gate
 * (`deploy/image-size-check.sh` in `image.yml`) and read by both release legs,
 * and it is owned in `.github/CODEOWNERS`. This suite is the executable half of
 * that rule, so the baseline cannot drift into a weaker gate in a JSON-only PR
 * that nobody reviews:
 *
 * - `arch_pending` is a *first measurement* exemption. An arch listed there
 *   makes its release leg report `PASS (measured)` instead of enforcing a
 *   number, so the list may only shrink. The freeze list below is written down
 *   on purpose: widening it has to edit this test, which is a reviewed change.
 * - every placeholder must be dated, because `image-size-check.sh --mode
 *   release` is what turns an old exemption into a red release.
 * - the file must stay in CODEOWNERS with an exact path and no `*` catch-all.
 */
const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** Freeze list: `arch_pending` must stay a subset of this. */
const ARCHITECTURES = ['amd64', 'arm64'] as const;

const baseline = JSON.parse(readFileSync(`${root}deploy/image-size-baseline.json`, 'utf8')) as {
	arch_pending: string[];
	pending_since: Record<string, string>;
	pending_max_age_days: number;
	recorded_at: string;
};

const codeowners = readFileSync(`${root}.github/CODEOWNERS`, 'utf8')
	.split(/\r?\n/)
	.map((line) => line.replace(/(^|\s)#.*$/, '').trim())
	.filter((line) => line.length > 0)
	.map((line) => {
		const [pattern, ...owners] = line.split(/\s+/);
		return { pattern, owners };
	});

describe('image-size-baseline.json', () => {
	it('keeps arch_pending inside the closed freeze list', () => {
		const unknown = baseline.arch_pending.filter(
			(arch) => !(ARCHITECTURES as readonly string[]).includes(arch)
		);
		expect(
			unknown,
			'arch_pending may only shrink: a new arch needs a measured baseline, not a placeholder'
		).toEqual([]);
	});

	it('lists each pending arch once', () => {
		expect(new Set(baseline.arch_pending).size).toBe(baseline.arch_pending.length);
	});

	it('dates every pending arch and books no orphan dates', () => {
		for (const arch of baseline.arch_pending) {
			expect(baseline.pending_since[arch], `pending_since.${arch} missing`).toMatch(
				/^\d{4}-\d{2}-\d{2}$/
			);
		}
		expect(Object.keys(baseline.pending_since).sort()).toEqual([...baseline.arch_pending].sort());
	});

	it('bounds how long a placeholder may stay pending', () => {
		// The gate falls back to `recorded_at` when `pending_since` is absent, so
		// both dates have to be real: an undated placeholder never expires.
		expect(Number.isInteger(baseline.pending_max_age_days)).toBe(true);
		expect(baseline.pending_max_age_days).toBeGreaterThan(0);
		expect(Number.isNaN(Date.parse(`${baseline.recorded_at}T00:00:00Z`))).toBe(false);
	});
});

describe('.github/CODEOWNERS', () => {
	it('owns the baseline by exact path', () => {
		const rule = codeowners.find((entry) => entry.pattern === '/deploy/image-size-baseline.json');
		expect(rule, 'deploy/image-size-baseline.json has no CODEOWNERS rule').toBeDefined();
		expect(rule!.owners.length).toBeGreaterThan(0);
		for (const owner of rule!.owners) expect(owner).toMatch(/^@[A-Za-z0-9][A-Za-z0-9/_-]*$/);
	});

	it('has no catch-all pattern', () => {
		// A `*` rule would put the owner on every PR; with "require review from
		// Code Owners" that blocks changes unrelated to the size budget.
		expect(codeowners.filter((entry) => entry.pattern === '*' || entry.pattern === '/*')).toEqual(
			[]
		);
	});
});

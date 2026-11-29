import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Governance locks for the contract freeze.
 *
 * The consistency tests prove the contract agrees with its consumers. These
 * prove the *process* around it: that every contract artifact has a named
 * owner, that the post-merge guard records failures somewhere durable, and that
 * the guard cannot quietly acquire write access to pull requests or be pinned
 * by a mutable tag. They are cheap text assertions on files GitHub itself
 * reads; a rename or a "temporary" loosening shows up as a red test instead of
 * a governance hole.
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (relative: string): string => readFileSync(`${root}${relative}`, 'utf8');

/** Root-relative paths whose change alters the install contract. */
const FROZEN = [
	'deploy/contract.json',
	'deploy/contract.schema.json',
	'deploy/contract.md',
	'deploy/host-requirements.md',
	'deploy/secret-inventory.json',
	'deploy/verify-contract.sh',
	// The Gatus fragments are contract consumers: they interpolate READY_TOKEN,
	// BARK_URL, HC_*_URL and DRAIN_HEARTBEAT_TOKEN, so a change here can move a
	// credential or silently drop a probe without touching the JSON.
	'deploy/monitoring/fragments/app-ready.yaml',
	'deploy/monitoring/fragments/domain.yaml',
	'deploy/monitoring/fragments/drain.yaml',
	'src/lib/server/config/env-contract.ts',
	'.env.example'
];

interface Rule {
	pattern: string;
	owners: string[];
}

function codeownersRules(): Rule[] {
	return read('.github/CODEOWNERS')
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith('#'))
		.map((line) => {
			const [pattern, ...owners] = line.split(/\s+/);
			return { pattern, owners };
		});
}

describe('contract freeze governance', () => {
	it('gives every frozen artifact an owner in CODEOWNERS', () => {
		const rules = codeownersRules();
		for (const path of FROZEN) {
			// GitHub evaluates CODEOWNERS last-match-wins; the file uses exact
			// root-relative lines, so requiring the literal line keeps the
			// check honest without re-implementing pattern precedence.
			const rule = rules.find((candidate) => candidate.pattern === `/${path}`);
			expect(rule, `CODEOWNERS must name /${path}`).toBeDefined();
			expect(rule?.owners.length, `/${path} needs at least one owner`).toBeGreaterThan(0);
			for (const owner of rule?.owners ?? []) {
				expect(owner, `/${path} owner must be a GitHub handle or team`).toMatch(
					/^@[\w.-]+\/[\w.-]+$|^@[\w.-]+$/
				);
			}
		}
	});

	it('freezes only paths that exist', () => {
		// A typo in FROZEN would otherwise own nothing and still pass: the
		// CODEOWNERS line matching `/deploy/contract.josn` is a rule no change
		// can ever hit.
		for (const path of FROZEN) {
			expect(existsSync(`${root}${path}`), `FROZEN path ${path} must exist`).toBe(true);
		}
	});

	it('freezes every Gatus fragment, not only the ones there today', () => {
		// FROZEN and CODEOWNERS use exact paths (no `*`), so a new fragment
		// would land unowned unless the list grows with the directory. Reading
		// the directory is what keeps that promise true the next time a probe
		// file is added; the ownership loop above then covers it too.
		const fragments = readdirSync(`${root}deploy/monitoring/fragments`)
			.filter((name) => !name.startsWith('.'))
			.map((name) => `deploy/monitoring/fragments/${name}`);
		expect(fragments.length).toBeGreaterThan(0);
		for (const fragment of fragments) {
			expect(FROZEN, `${fragment} must be frozen to have an owner`).toContain(fragment);
		}
	});

	it('keeps the freeze narrow instead of owning the whole repository', () => {
		// A catch-all would make one reviewer the bottleneck and deadlock every
		// pull request once code-owner review is required.
		const patterns = codeownersRules().map((rule) => rule.pattern);
		expect(patterns).not.toContain('*');
		expect(patterns).not.toContain('/*');
	});

	it('records post-merge regressions without writing pull requests', () => {
		const workflow = read('.github/workflows/contract-regression.yml');
		expect(workflow).toMatch(/^\s{2}push:/m);
		expect(workflow).toContain('issues: write');
		expect(workflow).not.toMatch(/pull-requests:\s*write/);
		expect(workflow).not.toMatch(/contents:\s*write/);
		// The two gates the issue ledger stands for.
		expect(workflow).toContain('contract-docs.ts --check');
		expect(workflow).toContain('vitest run src/lib/server/contract');
	});

	it('pins every action in the guard workflow to a commit', () => {
		const lines = read('.github/workflows/contract-regression.yml').split(/\r?\n/);
		const uses = lines
			.map((line) => /^\s*-?\s*uses:\s*(\S+)/.exec(line))
			.filter((match): match is RegExpExecArray => match !== null)
			.map((match) => match[1]);
		expect(uses.length).toBeGreaterThan(0);
		for (const reference of uses) {
			// A self-repository composite action carries its own `uses:` lines; those
			// are the ones that must be pinned.
			if (reference.startsWith('$/.github/actions/')) {
				const action = read(`${reference.slice(1)}/action.yml`);
				const inner = [...action.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((match) => match[1]);
				expect(inner.length, `${reference} must use at least one action`).toBeGreaterThan(0);
				for (const innerReference of inner) {
					expect(innerReference, `${reference} must pin ${innerReference} by commit SHA`).toMatch(
						/@[0-9a-f]{40}$/
					);
				}
				continue;
			}
			expect(reference, `${reference} must be pinned by commit SHA`).toMatch(/@[0-9a-f]{40}$/);
		}
	});

	it('asks pull requests for both contract gates', () => {
		const template = read('.github/pull_request_template.md');
		expect(template).toContain('node scripts/contract-docs.ts --check');
		expect(template).toContain('vitest run src/lib/server/contract');
	});
});

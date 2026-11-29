import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The contract promises one inventory of environment variables, but an operator
 * meets those variables through generated consumers: `.env.example`, the compose
 * overlays and the Gatus fragments rendered from `.env`. `contract.test.ts`
 * pins the first two key sets; this file pins the remaining promises - the
 * monitoring fragments, the sensitivity flags against the installer's secret
 * inventory, and that a derivation names a producer that really builds it.
 */

interface EnvEntry {
	name: string;
	layer: 'compose' | 'app';
	required: boolean;
	sensitive: boolean;
	lifecycle: 'install' | 'install+upgrade' | 'runtime';
	enforcedBy: 'boot' | 'feature' | 'installer' | 'optional';
	derivedFrom?: { by: string; template: string };
	derivedTo?: string[];
}

interface Contract {
	env: { compose: EnvEntry[]; app: EnvEntry[] };
	probes: { readiness: string; readyAuth: string; readyNoTokenStatus: number };
	installer?: { pullCredential?: { env?: string } };
}

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (relative: string): string => readFileSync(`${root}${relative}`, 'utf8');
const contract = JSON.parse(read('deploy/contract.json')) as Contract;
const byName = new Map(
	[...contract.env.compose, ...contract.env.app].map((entry) => [entry.name, entry])
);

const FRAGMENTS = 'deploy/monitoring/fragments';

describe('monitoring fragments', () => {
	const files = readdirSync(`${root}${FRAGMENTS}`).filter((name) => name.endsWith('.yaml'));

	it('renders only variables the contract declares', () => {
		// Gatus expands `${...}` from its own environment, which the renderer
		// fills from `.env`; a fragment naming an undeclared variable would be
		// an install-time promise with no inventory row to satisfy it.
		expect(files.length).toBeGreaterThanOrEqual(3);
		for (const file of files) {
			for (const [, name] of read(`${FRAGMENTS}/${file}`).matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)) {
				expect(byName.has(name), `${file} interpolates ${name}`).toBe(true);
			}
		}
	});

	it('probes /api/ready the way the contract says', () => {
		const fragment = read(`${FRAGMENTS}/app-ready.yaml`);
		const probe = contract.probes.readiness;

		expect(fragment).toContain(probe);
		expect(contract.probes.readyAuth).toBe('bearer');
		// Endpoint-level `headers` (not `client.headers`, which Gatus drops).
		expect(fragment).toMatch(/headers:\n\s+Authorization: 'Bearer \$\{READY_TOKEN\}'/);

		const token = byName.get('READY_TOKEN');
		expect(token, 'READY_TOKEN is declared').toBeDefined();
		expect(token?.layer).toBe('app');
		expect(token?.sensitive, 'the probe token is a credential').toBe(true);
		// The fragment exists because without a token the route answers this
		// status to everyone; the monitor would otherwise be permanently red.
		expect(fragment).toContain(String(contract.probes.readyNoTokenStatus));
	});

	it('is rendered only when READY_TOKEN is set', () => {
		const renderer = read('deploy/monitoring/render-config.sh');
		const branch = /if \[ -n "\$READY_TOKEN_VALUE" \]; then([\s\S]*?)\nfi/.exec(renderer);

		expect(branch, 'renderer branches on READY_TOKEN').not.toBeNull();
		expect(branch?.[1]).toContain('zz-app-ready.yaml');
		expect(branch?.[1]).toContain('$HERE/fragments/app-ready.yaml');
	});
});

describe('installer secret inventory', () => {
	const inventory = JSON.parse(read('deploy/secret-inventory.json')) as {
		secrets: Array<{
			name: string;
			required: boolean;
			write: string;
			generate: string;
			mirror?: string;
		}>;
		unmanagedSecrets: Array<{ name: string; target: string; note: string }>;
	};

	it('declares every generated secret as sensitive', () => {
		// `contract.test.ts` already checks presence and `required`; a value
		// the installer generates must also be flagged so receipts and logs
		// never print it. `fixed-1` is the exception the inventory itself
		// draws: `SECRETS_KEY_ACTIVE` is the keyring slot number ("1"), an
		// identifier rather than key material.
		const declared = inventory.secrets.filter((secret) => byName.has(secret.name));
		expect(declared.length).toBeGreaterThanOrEqual(10);
		for (const secret of declared) {
			const entry = byName.get(secret.name);
			if (secret.generate === 'fixed-1') {
				expect(entry?.sensitive, `${secret.name} is an identifier`).toBe(false);
				continue;
			}
			expect(entry?.sensitive, `${secret.name} sensitive`).toBe(true);
		}
	});

	it('keeps backup credentials out of the app contract', () => {
		// Restic and backup tuning live in deploy/backup.env, which the
		// app container never reads. Declaring them as app env would invite an
		// installer to mount repository credentials into the app.
		for (const secret of inventory.secrets.filter(
			(candidate) => candidate.write === 'deploy/backup.env'
		)) {
			expect(byName.has(secret.name), `${secret.name} stays in backup.env`).toBe(false);
		}
	});

	it('covers every sensitive contract variable: generated or explicitly unmanaged', () => {
		// M6-15: the generated list alone left BARK_*, SMTP and healthchecks
		// credentials silently outside the inventory. The contract's
		// `sensitive` flag is the rule: a sensitive variable is either
		// generated here or named in `unmanagedSecrets` - never neither.
		const generated = new Set(inventory.secrets.map((secret) => secret.name));
		// No duplicate names inside the list itself: a Set would silently
		// absorb one and hide it from the coverage rule below.
		const unmanagedNames = inventory.unmanagedSecrets.map((secret) => secret.name);
		expect(unmanagedNames.length).toBe(new Set(unmanagedNames).size);
		const unmanaged = new Set(unmanagedNames);
		// Pinned count: the inventory currently carries exactly 35 unmanaged
		// secrets; changing that list must move this number deliberately.
		expect(unmanaged.size).toBe(35);
		for (const name of unmanaged) {
			expect(generated.has(name), `${name} is both generated and unmanaged`).toBe(false);
		}

		for (const entry of [...byName.values()]) {
			if (!entry.sensitive) continue;
			const covered = generated.has(entry.name) || unmanaged.has(entry.name);
			expect(covered, `sensitive ${entry.name} is silently uncovered`).toBe(true);
		}
		// The registry pull credential is sensitive contract surface too.
		const pullEnv = contract.installer?.pullCredential?.env;
		if (pullEnv !== undefined) {
			expect(generated.has(pullEnv) || unmanaged.has(pullEnv), `${pullEnv} uncovered`).toBe(true);
		}

		// The list must name real variables, not stale guesses: every entry
		// resolves to a contract row, a deploy/backup.env.example key, or the
		// pull credential, and says why it stays unmanaged.
		const backupKeys = new Set(
			[...read('deploy/backup.env.example').matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(
				(match) => match[1]
			)
		);
		for (const secret of inventory.unmanagedSecrets) {
			expect(secret.note.length, `${secret.name} explains why it is unmanaged`).toBeGreaterThan(10);
			const known =
				byName.has(secret.name) || backupKeys.has(secret.name) || secret.name === pullEnv;
			expect(known, `${secret.name} is not declared anywhere`).toBe(true);
		}
	});

	it('mirrors the generated database password into deploy/backup.env', () => {
		// M6-17: the backrest hook runs pg_dump inside the container reading
		// deploy/backup.env, and deploy/compose-prod.sh refuses to deploy when
		// that copy differs from .env. The installer keeps the copies equal
		// instead of leaving the operator to copy the value by hand (verified
		// behaviorally: dry-run writes nothing, a re-run is byte-identical).
		const dbPassword = inventory.secrets.find((secret) => secret.name === 'POSTGRES_PASSWORD');
		expect(dbPassword?.mirror).toBe('deploy/backup.env');
		const script = read('deploy/bootstrap-secrets.sh');
		expect(script).toContain('"POSTGRES_PASSWORD|backup"');
		expect(script).toContain('sync_mirror');
	});
});

describe('derived values', () => {
	/** Producers a derivation may name, and the file that performs it. */
	const producers: Record<string, string> = { 'compose-prod': 'compose.prod.yaml' };

	it('names a producer that really builds the value', () => {
		const derived = [...contract.env.compose, ...contract.env.app].filter(
			(entry) => entry.derivedFrom !== undefined
		);
		expect(derived.length).toBeGreaterThanOrEqual(1);

		for (const entry of derived) {
			const producer = producers[entry.derivedFrom!.by];
			expect(producer, `${entry.name} names a known producer`).toBeDefined();
			const source = read(producer);
			expect(source, `${producer} sets ${entry.name}`).toContain(`${entry.name}:`);
			for (const [, placeholder] of entry.derivedFrom!.template.matchAll(
				/\$\{([A-Z][A-Z0-9_]*)\}/g
			)) {
				expect(source, `${producer} interpolates ${placeholder}`).toContain(`\${${placeholder}}`);
			}
		}
	});
});

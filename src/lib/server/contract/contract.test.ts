import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validate } from './json-schema';

/**
 * Consistency tests for the install contract.
 *
 * `deploy/contract.json` is the single source of truth for what an installation
 * must provide. These tests bind it to the JSON Schema next to it, the boot gate
 * `src/hooks.server.ts` runs, and the sources of environment variables an
 * operator reads (`.env.example`, the compose files).
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));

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
	schemaVersion: number;
	contractVersion: string;
	hostRequirements?: string;
	image: { repository: string; platforms: string[]; user: string; port: number };
	env: { compose: EnvEntry[]; app: EnvEntry[] };
	installer: { digestSource: string; pullCredential: { env: string; scope: string } };
	probes: { liveness: string; readiness: string };
	storage: { postgresMin: number };
	migrations: { entry: string };
}

const read = (relative: string): string => readFileSync(`${root}${relative}`, 'utf8');

/** `NAME=` lines an operator-facing env template documents, in file order. */
const documentedNames = (file: string): string[] =>
	read(file)
		.split('\n')
		.map((line) => /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1])
		.filter((name): name is string => name !== undefined);
const contract = JSON.parse(read('deploy/contract.json')) as Contract;
const schema = JSON.parse(read('deploy/contract.schema.json')) as Record<string, unknown>;
const envEntries = [...contract.env.compose, ...contract.env.app];
const envNames = envEntries.map((entry) => entry.name);

/** `assert*` functions `hooks.server.ts` imports and calls, with their module. */
function bootAssertions(): Array<{ name: string; module: string }> {
	const source = read('src/hooks.server.ts');
	const found: Array<{ name: string; module: string }> = [];
	for (const match of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
		const [, bindings, module] = match;
		for (const binding of bindings.split(',')) {
			const name =
				binding
					.trim()
					.split(/\s+as\s+/)[0]
					?.trim() ?? '';
			if (!name.startsWith('assert')) continue;
			// An import that is never called is not a boot requirement.
			if (!new RegExp(`\\b${name}\\s*\\(`).test(source)) continue;
			found.push({ name, module });
		}
	}
	return found;
}

describe('deploy/contract.schema.json', () => {
	it('is a JSON Schema 2020-12 document', () => {
		expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
		expect(schema.$defs).toBeTypeOf('object');
	});

	it('accepts deploy/contract.json', () => {
		expect(validate(schema, contract)).toEqual([]);
	});

	it('rejects documents that break the structure', () => {
		const tampered = (mutate: (copy: Contract & Record<string, unknown>) => void) => {
			const copy = structuredClone(contract) as Contract & Record<string, unknown>;
			mutate(copy);
			return validate(schema, copy);
		};

		expect(tampered((copy) => delete (copy.env.app[0] as Partial<EnvEntry>).name)).toContainEqual(
			expect.stringContaining("missing required property 'name'")
		);
		expect(tampered((copy) => Object.assign(copy.image, { port: '3000' }))).toContainEqual(
			expect.stringContaining('expected integer')
		);
		expect(tampered((copy) => Object.assign(copy, { unexpectedKey: true }))).toContainEqual(
			expect.stringContaining("unexpected property 'unexpectedKey'")
		);
		expect(tampered((copy) => Object.assign(copy.env.app[0], { layer: 'host' }))).toContainEqual(
			expect.stringContaining('is not one of')
		);
		expect(
			tampered((copy) => Object.assign(copy.env.app[0], { derivedFrom: { by: 'nobody' } }))
		).toContainEqual(expect.stringContaining("missing required property 'template'"));
		expect(tampered((copy) => Object.assign(copy.env.app[0], { colour: 'blue' }))).toContainEqual(
			expect.stringContaining("unexpected property 'colour'")
		);
	});

	it('refuses schema keywords the validator cannot enforce', () => {
		expect(() => validate({ type: 'object', oneOf: [] }, {})).toThrow(/unsupported keyword/);
	});
});

describe('env inventory', () => {
	it('names every variable once, uppercase', () => {
		expect(new Set(envNames).size).toBe(envNames.length);
		for (const name of envNames) expect(name).toMatch(/^[A-Z][A-Z0-9_]*$/);
	});

	it('keeps each entry in the array its layer names', () => {
		for (const entry of contract.env.compose) expect(entry.layer).toBe('compose');
		for (const entry of contract.env.app) expect(entry.layer).toBe('app');
	});

	it('marks a required variable as enforced at boot or produced by the installer', () => {
		for (const entry of envEntries.filter((candidate) => candidate.required)) {
			expect(['boot', 'installer']).toContain(entry.enforcedBy);
		}
	});

	it('resolves every derivation to a real source and target', () => {
		const byName = new Map(envEntries.map((entry) => [entry.name, entry]));
		for (const entry of envEntries) {
			for (const target of entry.derivedTo ?? []) {
				const derived = byName.get(target);
				expect(derived, `${entry.name} derives ${target}`).toBeDefined();
				expect(derived?.derivedFrom, `${target} records how it is derived`).toBeDefined();
				expect(derived?.derivedFrom?.template).toContain(`\${${entry.name}}`);
			}
			if (!entry.derivedFrom) continue;
			for (const [, placeholder] of entry.derivedFrom.template.matchAll(
				/\$\{([A-Z][A-Z0-9_]*)\}/g
			)) {
				expect(byName.has(placeholder), `${placeholder} is declared`).toBe(true);
			}
		}
	});
});

describe('boot assertions in src/hooks.server.ts', () => {
	it('takes every boot requirement from the env contract module', () => {
		// The boot list has one home. A second `assert*` import in the hook would
		// make the process refuse to start over something the install contract
		// never told the operator to provide, so the only module allowed here is
		// the contract module (whose contents `env-contract.test.ts` pins to
		// `deploy/contract.json`).
		const assertions = bootAssertions();
		expect(assertions.map((assertion) => assertion.name)).toContain('assertBootEnv');

		for (const assertion of assertions) {
			expect(assertion.module, `${assertion.name} comes from the boot contract`).toBe(
				'$lib/server/config/env-contract'
			);
		}
	});
});

describe('environment sources', () => {
	/**
	 * Compose-layer variables that deliberately stay out of `.env.example`.
	 *
	 * The forward direction (`.env.example` ⊆ contract) catches a forgotten
	 * rename; this is the other half: a variable the contract says the host
	 * supplies may not go undocumented unless the reason is written down here.
	 * Every entry is optional tuning whose value `compose.prod.yaml` already
	 * defaults inline - an operator never has to set it - or a backup variable
	 * whose template is `deploy/backup.env.example`, the file that reads it.
	 *
	 * The second test keeps the map honest: an exemption that stops being a
	 * compose variable, or a name that lands in the template, has to go.
	 */
	const BACKREST_TUNING = 'optional Backrest tuning; compose.prod.yaml defaults it inline';
	const TEMPLATE_EXEMPT: Record<string, string> = {
		BACKUP_DIR:
			'deploy/backup.env.example documents it; the mount defaults to /srv/web-lair/backup',
		BACKREST_IMAGE: BACKREST_TUNING,
		BACKREST_TZ: BACKREST_TUNING,
		BACKREST_INSTANCE: BACKREST_TUNING,
		BACKREST_DATA_CRON: BACKREST_TUNING,
		BACKREST_CONFIG_CRON: BACKREST_TUNING,
		BACKREST_CHECK_CRON: BACKREST_TUNING,
		BACKREST_CONFIG_CHECK_CRON: BACKREST_TUNING,
		BACKREST_PRUNE_CRON: BACKREST_TUNING,
		BACKREST_RENDER_CONFIG: BACKREST_TUNING,
		BACKREST_BUILD_PROXY: BACKREST_TUNING
	};

	it('covers every variable .env.example documents', () => {
		const documented = documentedNames('.env.example');

		expect(documented.length).toBeGreaterThan(50);
		expect(documented.filter((name) => !envNames.includes(name))).toEqual([]);
	});

	it('documents every compose-layer variable, or says why it does not', () => {
		// The reverse of the assertion above: a contract variable the installer
		// must set is an operator-facing promise, so `.env.example` may not
		// quietly omit it. An omission is allowed only through the explicit,
		// reasoned map - never by simply not mentioning the name.
		const documented = new Set(documentedNames('.env.example'));
		const undocumented = contract.env.compose
			.map((entry) => entry.name)
			.filter((name) => !documented.has(name) && !(name in TEMPLATE_EXEMPT));

		expect(contract.env.compose.length).toBeGreaterThan(20);
		expect(undocumented).toEqual([]);
	});

	it('keeps every template exemption real and still needed', () => {
		const documented = new Set(documentedNames('.env.example'));
		const compose = new Set(contract.env.compose.map((entry) => entry.name));
		for (const [name, reason] of Object.entries(TEMPLATE_EXEMPT)) {
			expect(reason.length, `${name} needs a written reason`).toBeGreaterThan(20);
			expect(compose.has(name), `${name} is exempt but is no longer a compose variable`).toBe(true);
			expect(documented.has(name), `${name} is in .env.example now; drop the exemption`).toBe(
				false
			);
		}
	});

	it('covers every variable the compose files interpolate', () => {
		const files = [
			'compose.yaml',
			'compose.prod.yaml',
			'compose.override.yaml',
			'deploy/monitoring/compose.monitoring.yaml',
			'deploy/monitoring/compose.sentinel.yaml'
		];
		const used = new Set<string>();
		for (const file of files) {
			for (const [, name] of read(file).matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)) used.add(name);
		}

		expect(used.size).toBeGreaterThan(20);
		expect([...used].filter((name) => !envNames.includes(name))).toEqual([]);
	});

	it('agrees with the installer secret inventory', () => {
		const inventory = JSON.parse(read('deploy/secret-inventory.json')) as {
			secrets: Array<{ name: string; required: boolean; write: string }>;
		};
		const byName = new Map(envEntries.map((entry) => [entry.name, entry]));
		const generated = inventory.secrets.filter((secret) => secret.write === '.env');
		expect(generated.length).toBeGreaterThanOrEqual(10);

		for (const secret of generated) {
			const entry = byName.get(secret.name);
			expect(entry, `${secret.name} is declared in the contract`).toBeDefined();
			// The inventory records which values the install step writes; the
			// contract must not disagree about whether a value is mandatory.
			expect(entry?.required, `${secret.name} required`).toBe(secret.required);
			// A mandatory generated secret needs an enforcement point. An
			// optional one does not: the one-time `ADMIN_SETUP_TOKEN` is
			// generated by default but may arrive as a mounted file secret the
			// verifier cannot see, and it is removed after /admin/setup - so it
			// has no boot or install gate, and `required` already says so.
			if (!secret.required) continue;
			expect(['boot', 'installer'], `${secret.name} enforcedBy`).toContain(entry?.enforcedBy);
		}
	});
});

describe('deploy/contract.md', () => {
	it('lists every variable in the generated tables', () => {
		const document = read('deploy/contract.md');
		for (const name of envNames) expect(document).toContain(`\`${name}\``);
	});

	it('is in sync with deploy/contract.json', () => {
		let failure: Error | null = null;
		try {
			execFileSync(process.execPath, ['scripts/contract-docs.ts', '--check'], {
				cwd: root,
				encoding: 'utf8',
				stdio: 'pipe'
			});
		} catch (error) {
			failure = error as Error;
		}
		expect(failure?.message ?? null).toBeNull();
	});

	it('points at an existing host requirements document that agrees with the contract', () => {
		expect(contract.hostRequirements).toBe('deploy/host-requirements.md');
		const document = read(contract.hostRequirements as string);
		// Two facts an operator reads from this page: the uid the app runs as and
		// the database generation a first install creates. Drift here means an
		// installer checks the wrong host.
		expect(document).toContain(`\`${contract.image.user}\``);
		expect(document).toContain(`\`postgres:${contract.storage.postgresMin}\``);
		expect(read('deploy/contract.md')).toContain('(host-requirements.md)');
	});
});

describe('contract versions', () => {
	it('is a semver promise on top of an integer structure version', () => {
		expect(Number.isInteger(contract.schemaVersion)).toBe(true);
		expect(contract.schemaVersion).toBeGreaterThanOrEqual(1);
		expect(contract.contractVersion).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+$/);
	});

	it('pins the promises the installer renders', () => {
		expect(contract.image.user).toMatch(/^[0-9]+:[0-9]+$/);
		expect(contract.image.platforms).toEqual(['linux/amd64', 'linux/arm64']);
		expect(contract.probes).toEqual({
			liveness: '/api/health',
			readiness: '/api/ready',
			readyAuth: 'bearer',
			readyNoTokenStatus: 404
		});
		expect(contract.migrations.entry).toBe('node bin/lair db migrate-prod');
		expect(contract.installer.digestSource).toBe('image-label');
	});
});

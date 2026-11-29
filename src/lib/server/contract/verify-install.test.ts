import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
	CHECK_IDS,
	CONTRACT_REQUIRED_ENV,
	CONTRACT_SENSITIVE_ENV,
	LIVE_PROBES,
	VERIFY_SCHEMA,
	createDiskProbe,
	createMigrationsProbe,
	createStorageProbe,
	defaultDiskCandidates,
	exitCodeFor,
	isRequired,
	main,
	requiredEnvNamesFromContract,
	runVerify,
	scrub,
	sensitiveEnvNamesFromContract,
	toEpochMs,
	type ContractEnvEntry,
	type CheckId,
	type CheckOutcome,
	type CheckResult,
	type CliWriters,
	type Env,
	type InstallVerifyReport,
	type Probes,
	type StorageTarget
} from '../../../../scripts/verify-install.ts';

/**
 * Contract tests for the install verifier.
 *
 * The verifier's own value is the aggregate it publishes: which checks are
 * required, how a skip/error/timeout maps into `ok`, and the exit code. Those
 * are pure functions of the probe outcomes, so they are driven here with
 * injected probes and a frozen clock - no database, bucket, SMTP server or
 * running app is involved.
 *
 * The document is the installer's interface: the shape assertions below are
 * meant to fail on an accidental rename or a new unconditional field, not just
 * on a missing one.
 */

const COMPLETE_ENV: Env = {
	DATABASE_URL: 'postgres://web:secret-password@db:5432/web',
	ORIGIN: 'https://example.com',
	BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
	ADMIN_SETUP_TOKEN: 'admin-setup-token',
	READY_TOKEN: 'ready-token',
	SECRETS_KEYS: '1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
	SECRETS_KEY_ACTIVE: '1',
	SUBSCRIBE_HMAC_KEY: 'AwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=',
	SUBSCRIBE_TOKEN_SECRET: 'CwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=',
	SUPPRESSION_HMAC_KEY: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=',
	MAIL_EVENTS_HMAC_KEY: 'DwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=',
	SENTINEL_TOKEN: 'sentinel-token'
};

/** The contract as the verifier reads it, loaded from the file the suite pins. */
const CONTRACT = JSON.parse(
	readFileSync(fileURLToPath(new URL('../../../../deploy/contract.json', import.meta.url)), 'utf8')
) as { env: { compose: ContractEnvEntry[]; app: ContractEnvEntry[] } };

const CHECK_KEYS = ['id', 'required', 'status', 'durationMs'];

/** The same environment with some names removed, to model a partial install. */
function without(env: Env, ...names: string[]): Env {
	const copy = { ...env };
	for (const name of names) delete copy[name];
	return copy;
}

/** Probe table where every id answers with the same outcome. */
function probesOf(outcome: CheckOutcome | (() => CheckOutcome)): Probes {
	const make = () => (typeof outcome === 'function' ? outcome() : outcome);
	return {
		app: make,
		config: make,
		db: make,
		migrations: make,
		valkey: make,
		storage: make,
		mail: make,
		ready: make,
		drain: make,
		disk: make
	};
}

function failingOnly(id: CheckId): Probes {
	return {
		...probesOf({ status: 'pass' }),
		[id]: () => ({ status: 'fail', code: `${id}_failed`, detail: `${id} broke` })
	};
}

const FIXED_DATES = [new Date('2026-11-20T14:00:00.000Z'), new Date('2026-11-20T14:00:03.210Z')];

/** Clock that yields the two fixed instants in order, then stays on the second. */
function fixedClock(): () => Date {
	let index = 0;
	return () => FIXED_DATES[Math.min(index++, FIXED_DATES.length - 1)];
}

function captureWriters(): CliWriters & { out: string[]; err: string[] } {
	const out: string[] = [];
	const err: string[] = [];
	return {
		out,
		err,
		stdout: (line) => out.push(line),
		stderr: (line) => err.push(line)
	};
}

function checkOf(report: InstallVerifyReport, id: CheckId): CheckResult {
	const found = report.checks.find((check) => check.id === id);
	if (!found) throw new Error(`missing check ${id}`);
	return found;
}

const MIGRATION_FIXTURES: string[] = [];

/**
 * Materialise a throwaway v1 image: one `drizzle/<timestamp>_<slug>/migration.sql`
 * per logical tag, hashed the way drizzle-kit stamps the ledger. `whens`
 * overrides the folder timestamps (default: a fixed base + index seconds).
 */
function migrationImage(
	tags: string[],
	whens?: number[]
): {
	drizzleDir: string;
	hashes: Map<string, string>;
	whens: Map<string, number>;
	name: (tag: string) => string;
} {
	const root = mkdtempSync(path.join(tmpdir(), 'lair-migrations-'));
	MIGRATION_FIXTURES.push(root);
	const drizzle = path.join(root, 'drizzle');
	mkdirSync(drizzle, { recursive: true });
	const stamps = new Map<string, number>();
	const names = new Map<string, string>();
	tags.forEach((tag, idx) => {
		const when = whens?.[idx] ?? 1_700_000_000_000 + idx * 1000;
		stamps.set(tag, when);
		const iso = new Date(when)
			.toISOString()
			.replace(/[-:TZ.]/g, '')
			.slice(0, 14);
		const slug = tag.replace(/^\d+_/, '');
		names.set(tag, `${iso}_${slug}`);
	});
	const hashes = new Map<string, string>();
	for (const [idx, tag] of tags.entries()) {
		const sql = `-- ${tag}
select ${idx};
`;
		const dir = path.join(drizzle, names.get(tag)!);
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'migration.sql'), sql);
		hashes.set(tag, createHash('sha256').update(sql).digest('hex'));
	}
	return {
		drizzleDir: drizzle,
		hashes,
		whens: stamps,
		name: (tag: string) => names.get(tag)!
	};
}

/** The journals a pre-squash image ships, oldest first. */
const LEGACY_TAGS = [
	'0000_baseline',
	'0001_secret_store',
	'0002_webhook_secret_nullable',
	'0003_m4_foundation',
	'0004_header_label_bound',
	'0005_comments_region_code',
	'0006_webhook_delivery_retry',
	'0007_storage_secrets',
	'0008_notification_deliveries'
];

afterEach(() => {
	for (const root of MIGRATION_FIXTURES.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('install-verify/v1 document', () => {
	it('reports every check in a stable order with a frozen schema', async () => {
		const report = await runVerify({
			env: COMPLETE_ENV,
			probes: probesOf({ status: 'pass', detail: 'fine' }),
			now: fixedClock()
		});

		expect(report.schema).toBe(VERIFY_SCHEMA);
		expect(report.ok).toBe(true);
		expect(report.startedAt).toBe('2026-11-20T14:00:00.000Z');
		expect(report.finishedAt).toBe('2026-11-20T14:00:03.210Z');
		expect(Object.keys(report)).toEqual([
			'schema',
			'ok',
			'startedAt',
			'finishedAt',
			'app',
			'checks'
		]);
		expect(report.checks.map((check) => check.id)).toEqual([...CHECK_IDS]);
		expect(Object.keys(report.app)).toEqual(['version', 'commit', 'contractVersion']);
		// The image's package.json is the fallback version; commit/contract are
		// only reported when the build publishes them.
		expect(report.app.version).toBe('0.0.1');
		expect(report.app.commit).toBe('');
		expect(report.app.contractVersion).toBe('');
	});

	it('publishes only documented check fields and a valid status', async () => {
		const report = await runVerify({
			env: COMPLETE_ENV,
			probes: probesOf({ status: 'pass' })
		});
		const allowed = new Set(['pass', 'fail', 'skip', 'error', 'timeout']);
		for (const check of report.checks) {
			for (const key of Object.keys(check)) expect(CHECK_KEYS).toContain(key);
			expect(allowed.has(check.status)).toBe(true);
			expect(typeof check.required).toBe('boolean');
			expect(Number.isInteger(check.durationMs)).toBe(true);
			expect(check.durationMs).toBeGreaterThanOrEqual(0);
			expect(check.reason).toBeUndefined();
			expect(check.code).toBeUndefined();
			expect(check.detail).toBeUndefined();
		}
		// Round-tripping the document must not lose or invent anything.
		expect(JSON.parse(JSON.stringify(report))).toEqual(report);
	});

	it('reports app identity supplied by the build without dropping the version', async () => {
		const report = await runVerify({
			env: COMPLETE_ENV,
			probes: probesOf({ status: 'pass' }),
			app: { commit: '614f927d', contractVersion: '1.0.0' }
		});
		expect(report.app).toEqual({
			version: '0.0.1',
			commit: '614f927d',
			contractVersion: '1.0.0'
		});
	});

	it('truncates detail at 500 characters and never echoes a secret value', async () => {
		const secret = COMPLETE_ENV.BETTER_AUTH_SECRET!;
		const report = await runVerify({
			env: COMPLETE_ENV,
			probes: {
				...probesOf({ status: 'pass' }),
				db: () => ({
					status: 'fail',
					code: 'db_unreachable',
					detail: `connect ${COMPLETE_ENV.DATABASE_URL} failed with ${secret} ${'x'.repeat(600)}`
				})
			}
		});
		const detail = checkOf(report, 'db').detail ?? '';
		expect(detail.length).toBeLessThanOrEqual(500);
		expect(detail).not.toContain(secret);
		expect(detail).not.toContain('secret-password');
	});
});

describe('detail scrubbing', () => {
	it('matches the sensitive set in deploy/contract.json in both directions', () => {
		const fromContract = sensitiveEnvNamesFromContract([
			...CONTRACT.env.compose,
			...CONTRACT.env.app
		]);

		// Nothing the verifier treats as a credential may be missing from the
		// contract, and nothing the contract calls sensitive may be forgotten.
		expect([...CONTRACT_SENSITIVE_ENV].sort()).toEqual([...fromContract].sort());
		expect(new Set(CONTRACT_SENSITIVE_ENV).size).toBe(CONTRACT_SENSITIVE_ENV.length);
		// The contract answers "is this a credential"; the name does not. These
		// four are exactly what the old `SECRET|TOKEN|PASSWORD|_KEY` name guess
		// let through: a password that is not spelled PASSWORD, a Bark push URL
		// that carries the device key, and one healthchecks.io URL per check.
		for (const name of ['MAIL_SMTP_PASS', 'BARK_URL', 'HC_DEADMAN_URL', 'HC_BACKUP_URL'])
			expect(fromContract, `${name} is sensitive in the contract`).toContain(name);
	});

	it('removes credentials a name-based rule would have missed', () => {
		const env: Env = {
			MAIL_SMTP_PASS: 'hunter2pass',
			BARK_URL: 'https://api.day.app/DEVICEKEY123',
			HC_DEADMAN_URL: 'https://hc-ping.com/deadman-uuid',
			HC_BACKUP_URL: 'https://hc-ping.com/backup-uuid',
			MAIL_SMTP_HOST: 'smtp.example.com'
		};
		const detail =
			'smtp login failed for smtp.example.com with hunter2pass ' +
			'(push https://api.day.app/DEVICEKEY123 via https://hc-ping.com/deadman-uuid, ' +
			'https://hc-ping.com/backup-uuid)';

		const scrubbed = scrub(detail, env);
		for (const secret of ['hunter2pass', 'DEVICEKEY123', 'deadman-uuid', 'backup-uuid'])
			expect(scrubbed, `${secret} must not survive`).not.toContain(secret);
		// The value the contract does not mark sensitive stays: the operator
		// needs the host name to act on the failure.
		expect(scrubbed).toContain('smtp.example.com');
	});

	it('scrubs at four characters and leaves shorter values alone', () => {
		const env: Env = { MAIL_SMTP_PASS: 'abcd', READY_TOKEN: 'abc' };
		expect(scrub('pass=abcd', env)).toBe('pass=***');
		// Below the threshold a substring match would garble ordinary prose: a
		// short token value like `dev` must not turn the detail into asterisks.
		expect(scrub('token=abc', env)).toBe('token=abc');
	});

	it('still rewrites the password in a DSN userinfo', () => {
		// The DSN a driver echoes need not be byte-identical to the one in the
		// environment, so the form rule runs even when the value does not match.
		const env: Env = { DATABASE_URL: 'postgres://web:from-env@db:5432/web' };
		expect(scrub('connect failed: postgres://web:echoed-by-driver@db:5432/web', env)).toBe(
			'connect failed: postgres://web:***@db:5432/web'
		);
	});

	it('cuts a scrubbed detail to the document limit', () => {
		expect(scrub('x'.repeat(600), {})).toHaveLength(500);
		expect(scrub('x'.repeat(600), {})).toMatch(/\.\.\.$/);
	});
});

describe('required derivation', () => {
	it('derives the optional checks from configuration', () => {
		expect(isRequired('valkey', {})).toBe(false);
		expect(isRequired('valkey', { VALKEY_URL: 'redis://valkey:6379' })).toBe(true);
		expect(isRequired('mail', {})).toBe(false);
		expect(isRequired('mail', { MAIL_ENABLED: 'false' })).toBe(false);
		expect(isRequired('mail', { MAIL_ENABLED: 'true' })).toBe(true);
		expect(isRequired('ready', {})).toBe(false);
		expect(isRequired('ready', { READY_TOKEN: 'token' })).toBe(true);
		for (const id of ['app', 'config', 'db', 'migrations', 'storage', 'drain', 'disk'] as const)
			expect(isRequired(id, {})).toBe(true);
	});

	it('checks exactly the variables deploy/contract.json marks required', () => {
		const fromContract = requiredEnvNamesFromContract(CONTRACT.env.app);
		// Both directions: nothing the verifier checks is missing from the
		// contract, and nothing the contract requires goes unchecked.
		expect([...CONTRACT_REQUIRED_ENV].sort()).toEqual([...fromContract].sort());
		for (const name of CONTRACT_REQUIRED_ENV) expect(fromContract).toContain(name);
		for (const name of fromContract) expect(CONTRACT_REQUIRED_ENV).toContain(name);
		expect(new Set(CONTRACT_REQUIRED_ENV).size).toBe(CONTRACT_REQUIRED_ENV.length);
		// The legacy keyring name is `required: false` in the contract, and the
		// compose-layer names never reach the app container.
		expect(CONTRACT_REQUIRED_ENV).not.toContain('SECRETS_KEY');
		expect(CONTRACT_REQUIRED_ENV).not.toContain('POSTGRES_PASSWORD');
		// The one-time setup token is `required: false`: it may be a mounted
		// file secret this probe cannot see, and the operator removes it after
		// /admin/setup. A post-setup verify must not call the install broken.
		expect(CONTRACT_REQUIRED_ENV).not.toContain('ADMIN_SETUP_TOKEN');
	});

	it('passes config after the one-time setup token has been retired', async () => {
		const retired = await LIVE_PROBES.config({
			env: without(COMPLETE_ENV, 'ADMIN_SETUP_TOKEN')
		});
		expect(retired).toEqual({
			status: 'pass',
			detail: `present=${CONTRACT_REQUIRED_ENV.length} required`
		});

		const report = await runVerify({
			env: without(COMPLETE_ENV, 'ADMIN_SETUP_TOKEN'),
			probes: probesOf({ status: 'pass' })
		});
		expect(report.ok).toBe(true);
		expect(exitCodeFor(report)).toBe(0);
		// Sensitive, though: a value that does reach a detail is still scrubbed.
		expect(CONTRACT_SENSITIVE_ENV).toContain('ADMIN_SETUP_TOKEN');
	});

	it('reports every required name that is absent, one by one', async () => {
		const present = await LIVE_PROBES.config({ env: COMPLETE_ENV });
		expect(present).toEqual({
			status: 'pass',
			detail: `present=${CONTRACT_REQUIRED_ENV.length} required`
		});
		const outcome = await LIVE_PROBES.config({
			env: without(COMPLETE_ENV, 'READY_TOKEN', 'SENTINEL_TOKEN')
		});
		expect(outcome).toMatchObject({ status: 'fail', code: 'config_missing' });
		expect(outcome.detail).toBe('missing=READY_TOKEN,SENTINEL_TOKEN');
	});

	it('fails the install when READY_TOKEN is removed even though ready skips', async () => {
		const report = await runVerify({
			env: without(COMPLETE_ENV, 'READY_TOKEN'),
			probes: {
				...probesOf({ status: 'pass' }),
				config: LIVE_PROBES.config,
				ready: LIVE_PROBES.ready
			}
		});
		expect(checkOf(report, 'ready')).toMatchObject({
			status: 'skip',
			reason: 'ready_token_missing',
			required: false
		});
		expect(checkOf(report, 'config')).toMatchObject({ status: 'fail', code: 'config_missing' });
		expect(checkOf(report, 'config').detail).toContain('READY_TOKEN');
		expect(report.ok).toBe(false);
		expect(exitCodeFor(report)).toBe(1);
	});

	it('fails the install when a required check is skipped', async () => {
		const report = await runVerify({
			env: { ...COMPLETE_ENV, VALKEY_URL: 'redis://valkey:6379' },
			probes: {
				...probesOf({ status: 'pass' }),
				valkey: () => ({ status: 'skip', reason: 'not_configured' })
			}
		});
		expect(report.ok).toBe(false);
		expect(checkOf(report, 'valkey')).toMatchObject({ required: true, status: 'skip' });
		expect(exitCodeFor(report)).toBe(1);
	});

	it('passes the install when an optional check is skipped', async () => {
		const report = await runVerify({
			env: without(COMPLETE_ENV, 'READY_TOKEN'),
			probes: {
				...probesOf({ status: 'pass' }),
				valkey: () => ({ status: 'skip', reason: 'not_configured' }),
				mail: () => ({ status: 'skip', reason: 'mail_disabled' }),
				ready: () => ({ status: 'skip', reason: 'ready_token_missing' })
			}
		});
		expect(report.ok).toBe(true);
		expect(checkOf(report, 'valkey').required).toBe(false);
		expect(checkOf(report, 'mail').required).toBe(false);
		expect(checkOf(report, 'ready').required).toBe(false);
		expect(exitCodeFor(report)).toBe(0);
	});

	it('names a skip reason even when a probe forgets one', async () => {
		const report = await runVerify({
			env: COMPLETE_ENV,
			probes: { ...probesOf({ status: 'pass' }), valkey: () => ({ status: 'skip' }) }
		});
		expect(checkOf(report, 'valkey')).toMatchObject({
			status: 'skip',
			reason: 'unspecified',
			required: false
		});
	});
});

describe('aggregation', () => {
	it.each(CHECK_IDS)('fails the install when %s fails', async (id) => {
		const env: Env = {
			...COMPLETE_ENV,
			VALKEY_URL: 'redis://valkey:6379',
			MAIL_ENABLED: 'true',
			READY_TOKEN: 'ready-token'
		};
		const report = await runVerify({ env, probes: failingOnly(id) });
		expect(report.ok).toBe(false);
		expect(exitCodeFor(report)).toBe(1);
		expect(checkOf(report, id).status).toBe('fail');
		const others = report.checks.filter((check) => check.id !== id);
		expect(others.every((check) => check.status === 'pass')).toBe(true);
		expect(others.every((check) => check.required)).toBe(true);
	});

	it('maps a thrown probe to error with a stable code', async () => {
		const report = await runVerify({
			env: COMPLETE_ENV,
			probes: {
				...probesOf({ status: 'pass' }),
				storage: () => {
					throw new Error('socket hang up');
				}
			}
		});
		const storage = checkOf(report, 'storage');
		expect(storage).toMatchObject({
			status: 'error',
			code: 'storage_error',
			detail: 'socket hang up',
			required: true
		});
		expect(report.ok).toBe(false);
	});

	it('maps a hung probe to timeout instead of waiting forever', async () => {
		const report = await runVerify({
			env: COMPLETE_ENV,
			timeoutMs: 20,
			probes: {
				...probesOf({ status: 'pass' }),
				db: () => new Promise<never>(() => undefined)
			}
		});
		const db = checkOf(report, 'db');
		expect(db.status).toBe('timeout');
		expect(db.code).toBe('db_timeout');
		expect(db.detail).toContain('20ms');
		expect(report.ok).toBe(false);
		expect(exitCodeFor(report)).toBe(1);
	});
});

describe('live probes that need no infrastructure', () => {
	it('skips valkey, mail and ready when their switch is absent', async () => {
		await expect(LIVE_PROBES.valkey({ env: {} })).resolves.toEqual({
			status: 'skip',
			reason: 'not_configured'
		});
		await expect(LIVE_PROBES.mail({ env: {} })).resolves.toEqual({
			status: 'skip',
			reason: 'mail_disabled'
		});
		await expect(LIVE_PROBES.ready({ env: {} })).resolves.toEqual({
			status: 'skip',
			reason: 'ready_token_missing'
		});
	});

	it('fails config by naming the missing variables only', async () => {
		const outcome = await LIVE_PROBES.config({ env: { ORIGIN: 'https://example.com' } });
		expect(outcome.status).toBe('fail');
		expect(outcome.code).toBe('config_missing');
		expect(outcome.detail).toContain('DATABASE_URL');
		expect(outcome.detail).not.toContain('https://example.com');
	});

	it('does not accept the legacy SECRETS_KEY in place of the contract keyring', async () => {
		const legacy: Env = {
			...without(COMPLETE_ENV, 'SECRETS_KEYS', 'SECRETS_KEY_ACTIVE'),
			SECRETS_KEY: 'legacy-key'
		};
		const outcome = await LIVE_PROBES.config({ env: legacy });
		expect(outcome).toMatchObject({ status: 'fail', code: 'config_missing' });
		expect(outcome.detail).toBe('missing=SECRETS_KEYS,SECRETS_KEY_ACTIVE');

		const half = without(COMPLETE_ENV, 'SECRETS_KEY_ACTIVE');
		const missing = await LIVE_PROBES.config({ env: half });
		expect(missing.status).toBe('fail');
		expect(missing.detail).toBe('missing=SECRETS_KEY_ACTIVE');
	});

	it('reports an unreadable provider row instead of assuming RustFS', async () => {
		const outcome = await LIVE_PROBES.storage({ env: {} });
		expect(outcome).toMatchObject({ status: 'fail', code: 's3_config_missing' });
		expect(outcome.detail).toBe('DATABASE_URL is not set');
	});
});

describe('storage probe', () => {
	const CREDENTIALS = { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret-value' };

	/** Fetch double: records the request, answers with the given statuses. */
	function recordingFetch(answers: Record<string, { status: number; body?: string }> = {}): {
		fetch: typeof globalThis.fetch;
		calls: { method: string; url: string; headers: Headers }[];
	} {
		const calls: { method: string; url: string; headers: Headers }[] = [];
		const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			calls.push({ method, url, headers: new Headers(init?.headers) });
			const answer = answers[method] ?? { status: method === 'DELETE' ? 204 : 200 };
			const body = answer.body ?? (method === 'GET' ? 'install-verify' : null);
			return new Response(body, { status: answer.status });
		}) as typeof globalThis.fetch;
		return { fetch: fetchImpl, calls };
	}

	it('probes the bundled RustFS with path-style addressing', async () => {
		const target: StorageTarget = {
			driver: 'rustfs',
			config: {
				endpoint: 'http://127.0.0.1:9000',
				bucket: 'web-lair',
				region: 'us-east-1',
				credentials: CREDENTIALS,
				forcePathStyle: true
			}
		};
		const { fetch, calls } = recordingFetch();
		const probe = createStorageProbe({ readTarget: async () => target, fetch });
		await expect(probe({ env: {} })).resolves.toEqual({
			status: 'pass',
			detail: 'driver=rustfs PUT/GET/HEAD/DELETE'
		});
		expect(calls.map((call) => call.method)).toEqual(['PUT', 'GET', 'HEAD', 'DELETE']);
		for (const call of calls)
			expect(call.url).toMatch(
				/^http:\/\/127\.0\.0\.1:9000\/web-lair\/install-verify\/[\w-]+\.txt$/
			);
		expect(calls[0].headers.get('authorization')).toContain('Credential=AKIAEXAMPLE/');
	});

	it('probes an external provider with virtual-host addressing and its region', async () => {
		const target: StorageTarget = {
			driver: 's3',
			config: {
				endpoint: 'https://s3.example.com',
				bucket: 'media.example',
				region: 'auto',
				credentials: CREDENTIALS,
				forcePathStyle: false
			}
		};
		const { fetch, calls } = recordingFetch();
		const probe = createStorageProbe({ readTarget: async () => target, fetch });
		await expect(probe({ env: {} })).resolves.toEqual({
			status: 'pass',
			detail: 'driver=s3 PUT/GET/HEAD/DELETE'
		});
		expect(calls).toHaveLength(4);
		for (const call of calls) {
			expect(call.url).toMatch(
				/^https:\/\/media\.example\.s3\.example\.com\/install-verify\/[\w-]+\.txt$/
			);
		}
		expect(calls[0].headers.get('authorization')).toContain('/auto/s3/aws4_request');
		// The bucket moved into the host, so it must not repeat in the path.
		expect(new URL(calls[0].url).pathname.startsWith('/install-verify/')).toBe(true);
	});

	it('fails a driver whose PUT is rejected, naming the driver', async () => {
		const { fetch } = recordingFetch({ PUT: { status: 403 } });
		const probe = createStorageProbe({
			readTarget: async () => ({
				driver: 's3',
				config: {
					endpoint: 'https://s3.example.com',
					bucket: 'media.example',
					region: 'us-east-1',
					credentials: CREDENTIALS,
					forcePathStyle: false
				}
			}),
			fetch
		});
		await expect(probe({ env: {} })).resolves.toEqual({
			status: 'fail',
			code: 's3_put_failed',
			detail: 'driver=s3 PUT status=403'
		});
	});

	it('reports a target that cannot be resolved as a configuration failure', async () => {
		const probe = createStorageProbe({
			readTarget: async () => {
				throw new Error('Storage config incomplete: missing RUSTFS_BUCKET');
			}
		});
		await expect(probe({ env: {} })).resolves.toEqual({
			status: 'fail',
			code: 's3_config_missing',
			detail: 'Storage config incomplete: missing RUSTFS_BUCKET'
		});
	});
});

describe('disk probe', () => {
	const DIRS: string[] = [];
	afterEach(() => {
		for (const dir of DIRS.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	function tempDir(prefix: string): string {
		const dir = mkdtempSync(path.join(tmpdir(), prefix));
		DIRS.push(dir);
		return dir;
	}

	it('uses DATA_DIR when it is writable', async () => {
		const dataDir = tempDir('lair-disk-data-');
		const outcome = await createDiskProbe({ minFreeBytes: 0 })({ env: { DATA_DIR: dataDir } });
		expect(outcome.status).toBe('pass');
		expect(outcome.detail).toContain(`path=${dataDir}`);
		expect(outcome.detail).toContain('source=DATA_DIR');
	});

	it('falls back to /data when DATA_DIR does not resolve', async () => {
		const missing = path.join(tempDir('lair-disk-gone-'), 'not-mounted');
		const fallback = tempDir('lair-disk-mount-');
		const cwdCandidate = tempDir('lair-disk-cwd-');
		const probe = createDiskProbe({
			minFreeBytes: 0,
			candidates: () => [
				{ path: missing, source: 'DATA_DIR' },
				{ path: fallback, source: '/data' },
				{ path: cwdCandidate, source: 'cwd' }
			]
		});
		const outcome = await probe({ env: {} });
		expect(outcome.status).toBe('pass');
		expect(outcome.detail).toContain(`path=${fallback}`);
		expect(outcome.detail).toContain('source=/data');
		// The fallback is reported, not silent: a broken DATA_DIR must be visible.
		expect(outcome.detail).toContain(`skipped=${missing} (ENOENT)`);
	});

	it('fails, naming every tried path, when no candidate is writable', async () => {
		const base = tempDir('lair-disk-dead-');
		const first = path.join(base, 'data');
		const second = path.join(base, 'mnt');
		const probe = createDiskProbe({
			minFreeBytes: 0,
			candidates: () => [
				{ path: first, source: 'DATA_DIR' },
				{ path: second, source: '/data' }
			]
		});
		const outcome = await probe({ env: {} });
		expect(outcome.status).toBe('fail');
		expect(outcome.code).toBe('disk_unwritable');
		expect(outcome.detail).toContain(first);
		expect(outcome.detail).toContain(second);
		expect(outcome.detail).toContain('ENOENT');
	});

	it('fails disk_low when the writable volume has no room', async () => {
		const dataDir = tempDir('lair-disk-low-');
		const outcome = await createDiskProbe({ minFreeBytes: Number.MAX_SAFE_INTEGER })({
			env: { DATA_DIR: dataDir }
		});
		expect(outcome).toMatchObject({ status: 'fail', code: 'disk_low' });
		expect(outcome.detail).toContain(`path=${dataDir}`);
	});

	it('orders the default chain DATA_DIR, /data, cwd without repeating a path', () => {
		const elsewhere = path.join(tmpdir(), 'lair-disk-elsewhere');
		const withDataDir = defaultDiskCandidates({ DATA_DIR: elsewhere });
		expect(withDataDir[0]).toEqual({ path: elsewhere, source: 'DATA_DIR' });
		expect(withDataDir.at(-1)?.source).toBe('cwd');
		// A DATA_DIR that IS the working directory keeps a single candidate.
		const sameAsCwd = defaultDiskCandidates({ DATA_DIR: process.cwd() });
		expect(
			sameAsCwd.filter((candidate) => path.resolve(candidate.path) === process.cwd())
		).toHaveLength(1);
		for (const candidates of [withDataDir, sameAsCwd])
			expect(new Set(candidates.map((candidate) => path.resolve(candidate.path))).size).toBe(
				candidates.length
			);
	});
});

describe('migrations probe', () => {
	it('passes a single-baseline image whose ledger carries the baseline hash', async () => {
		const image = migrationImage(['0000_baseline']);
		const probe = createMigrationsProbe({
			drizzleDir: image.drizzleDir,
			readApplied: async () => ({
				hash: image.hashes.get('0000_baseline') ?? '',
				createdAt: image.whens.get('0000_baseline') ?? null
			})
		});
		await expect(probe({ env: {} })).resolves.toEqual({
			status: 'pass',
			detail: `applied=${image.name('0000_baseline')} entries=1`
		});
	});

	it('passes a legacy multi-file image whose ledger ends on the newest file', async () => {
		const image = migrationImage(LEGACY_TAGS);
		const newest = LEGACY_TAGS.at(-1)!;
		const probe = createMigrationsProbe({
			drizzleDir: image.drizzleDir,
			readApplied: async () => ({
				hash: image.hashes.get(newest) ?? '',
				createdAt: image.whens.get(newest) ?? null
			})
		});
		await expect(probe({ env: {} })).resolves.toEqual({
			status: 'pass',
			detail: `applied=${image.name(newest)} entries=9`
		});
	});

	it('reports db_behind with both tags when the ledger stops on an earlier file', async () => {
		const image = migrationImage(LEGACY_TAGS);
		const older = '0007_storage_secrets';
		const newest = LEGACY_TAGS.at(-1)!;
		const probe = createMigrationsProbe({
			drizzleDir: image.drizzleDir,
			readApplied: async () => ({
				hash: image.hashes.get(older) ?? '',
				createdAt: image.whens.get(older) ?? null
			})
		});
		await expect(probe({ env: {} })).resolves.toEqual({
			status: 'fail',
			code: 'db_behind',
			detail: `applied=${image.name(older)} expected=${image.name(newest)}`
		});
	});

	it('reports db_ahead when the ledger row was applied after this image was built', async () => {
		// A newer image migrated the database; this one ships only the first two
		// files, so the ledger hash matches nothing here.
		const whens = [1_700_000_000_000, 1_700_000_100_000];
		const image = migrationImage(['0000_baseline', '0001_newer'], whens);
		const foreign = createHash('sha256').update('-- stamped by a newer build\n').digest('hex');
		const appliedAt = 1_700_000_200_000;
		const probe = createMigrationsProbe({
			drizzleDir: image.drizzleDir,
			readApplied: async () => ({ hash: foreign, createdAt: appliedAt })
		});
		await expect(probe({ env: {} })).resolves.toEqual({
			status: 'fail',
			code: 'db_ahead',
			detail: `applied=${foreign.slice(0, 12)} created=${new Date(appliedAt).toISOString()} image_newest=${image.name('0001_newer')} when=${new Date(whens[1]).toISOString()}`
		});
		// A seconds-resolution ledger is promoted, not compared against ms.
		expect(toEpochMs('1700000200')).toBe(appliedAt);
	});

	it('reports schema_mismatch when the ledger hash belongs to another journal', async () => {
		const image = migrationImage(LEGACY_TAGS);
		const foreign = createHash('sha256').update('-- stamped by a different build\n').digest('hex');
		const probe = createMigrationsProbe({
			drizzleDir: image.drizzleDir,
			// Applied before this image's newest migration was generated: the
			// two histories share no hash and no ordering.
			readApplied: async () => ({
				hash: foreign,
				createdAt: image.whens.get(LEGACY_TAGS[0]) ?? null
			})
		});
		const outcome = await probe({ env: {} });
		expect(outcome).toEqual({
			status: 'fail',
			code: 'schema_mismatch',
			detail: `applied=${foreign.slice(0, 12)} expected=${image.name(LEGACY_TAGS.at(-1)!)} ledger hash is not a file in this image`
		});
		// A missing-entry count would be a lie: the two histories share no hash.
		expect(outcome.detail).not.toContain('missing=');
	});

	it('reports schema_mismatch when the ledger has no usable timestamp', async () => {
		const image = migrationImage(LEGACY_TAGS);
		const foreign = createHash('sha256').update('-- stamped, undated\n').digest('hex');
		const probe = createMigrationsProbe({
			drizzleDir: image.drizzleDir,
			readApplied: async () => ({ hash: foreign, createdAt: null })
		});
		await expect(probe({ env: {} })).resolves.toMatchObject({
			status: 'fail',
			code: 'schema_mismatch'
		});
	});

	it('skips when the image migration folders cannot be read', async () => {
		const probe = createMigrationsProbe({
			drizzleDir: path.join(tmpdir(), 'lair-absent-drizzle'),
			readApplied: async () => ({ hash: 'never read', createdAt: null })
		});
		const outcome = await probe({ env: {} });
		expect(outcome).toMatchObject({ status: 'skip', reason: 'migrations_unavailable' });
		expect(outcome.detail).toContain('migration folders unreadable');
	});

	it('skips when the ledger cannot be read', async () => {
		const image = migrationImage(['0000_baseline']);
		const probe = createMigrationsProbe({
			drizzleDir: image.drizzleDir,
			readApplied: async () => {
				throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
			}
		});
		await expect(probe({ env: {} })).resolves.toEqual({
			status: 'skip',
			reason: 'migrations_unavailable',
			detail: 'ledger unreadable: connect ECONNREFUSED 127.0.0.1:5432'
		});
	});

	it('skips when DATABASE_URL is absent instead of inventing a ledger', async () => {
		const outcome = await LIVE_PROBES.migrations({ env: {} });
		expect(outcome).toMatchObject({ status: 'skip', reason: 'migrations_unavailable' });
		expect(outcome.detail).toContain('DATABASE_URL is not set');
	});
});

describe('exit codes', () => {
	it('returns 0 and prints only the document in --json mode', async () => {
		const writers = captureWriters();
		const code = await main(['--json'], writers, {
			env: COMPLETE_ENV,
			probes: probesOf({ status: 'pass' })
		});
		expect(code).toBe(0);
		expect(writers.err).toEqual([]);
		expect(writers.out).toHaveLength(1);
		const document = JSON.parse(writers.out[0]) as InstallVerifyReport;
		expect(document.schema).toBe('install-verify/v1');
		expect(document.ok).toBe(true);
	});

	it('returns 1 with a complete document when a required check fails', async () => {
		const writers = captureWriters();
		const code = await main(['--json'], writers, {
			env: COMPLETE_ENV,
			probes: {
				...probesOf({ status: 'pass' }),
				migrations: () => ({ status: 'fail', code: 'db_behind' })
			}
		});
		expect(code).toBe(1);
		const document = JSON.parse(writers.out[0]) as InstallVerifyReport;
		expect(document.ok).toBe(false);
		expect(document.checks).toHaveLength(CHECK_IDS.length);
	});

	it('prints a readable line per check by default', async () => {
		const writers = captureWriters();
		const code = await main([], writers, {
			env: COMPLETE_ENV,
			probes: {
				...probesOf({ status: 'pass' }),
				mail: () => ({ status: 'skip', reason: 'mail_disabled' })
			}
		});
		expect(code).toBe(0);
		expect(writers.out[0]).toBe('install-verify/v1');
		expect(writers.out).toHaveLength(3 + CHECK_IDS.length);
		const skipLine = writers.out.find((line) => line.includes('mail'));
		expect(skipLine).toContain('SKIP');
		expect(skipLine).toContain('mail_disabled');
		expect(skipLine).toContain('(optional)');
	});

	it('returns 2 for an unknown argument and prints usage on stderr', async () => {
		const writers = captureWriters();
		const code = await main(['--nope'], writers, {
			env: COMPLETE_ENV,
			probes: probesOf({ status: 'pass' })
		});
		expect(code).toBe(2);
		expect(writers.out).toEqual([]);
		expect(writers.err[0]).toContain('unknown argument: --nope');
		expect(writers.err.join('\n')).toContain('usage:');
	});

	it('returns 2 when the verifier itself cannot complete', async () => {
		const writers = captureWriters();
		const code = await main(['--json'], writers, {
			env: COMPLETE_ENV,
			probes: probesOf({ status: 'pass' }),
			now: () => {
				throw new Error('clock exploded');
			}
		});
		expect(code).toBe(2);
		expect(writers.out).toEqual([]);
		expect(writers.err[0]).toContain('could not complete');
	});

	it('returns 0 for --help without running a probe', async () => {
		const writers = captureWriters();
		const code = await main(['--help'], writers, {
			env: COMPLETE_ENV,
			probes: probesOf(() => {
				throw new Error('probes must not run for --help');
			})
		});
		expect(code).toBe(0);
		expect(writers.out.join('\n')).toContain('install verify');
		expect(writers.out.join('\n')).toContain('MAIL_ENABLED');
	});
});

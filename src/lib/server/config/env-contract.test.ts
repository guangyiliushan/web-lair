import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	BOOT_ENV,
	READY_TOKEN_MISSING_WARNING,
	assertBootEnv,
	warnReadyTokenMissing
} from './env-contract';

/**
 * The boot gate is the one place the process refuses to start over missing
 * configuration, and `deploy/contract.json` is what an installer is told to
 * provide. These tests keep the two lists identical and prove the gate fires
 * for every declared variable - without spawning a process or touching a real
 * environment.
 */

// The validators read the SvelteKit environment, and the services behind them
// import the database; neither is reachable in a unit test.
const { envStub } = vi.hoisted(() => ({ envStub: {} as Record<string, string | undefined> }));
vi.mock('$env/dynamic/private', () => ({ env: envStub }));
vi.mock('$lib/server/db', () => ({ db: {} }));

const root = fileURLToPath(new URL('../../../../', import.meta.url));

interface EnvEntry {
	name: string;
	layer: 'compose' | 'app';
	required: boolean;
	enforcedBy: 'boot' | 'feature' | 'installer' | 'optional';
}

const contract = JSON.parse(readFileSync(`${root}deploy/contract.json`, 'utf8')) as {
	env: { app: EnvEntry[] };
};
const bootDeclared = contract.env.app.filter((entry) => entry.enforcedBy === 'boot');

const KEY = Buffer.alloc(32, 7).toString('base64');

/** A satisfied install: every declared variable present and valid. */
function restore(): void {
	for (const name of Object.keys(envStub)) delete envStub[name];
	envStub.SUPPRESSION_HMAC_KEY = KEY;
	envStub.SUBSCRIBE_TOKEN_SECRET = KEY;
}

beforeEach(restore);

describe('BOOT_ENV', () => {
	it('names exactly the app variables the contract marks enforcedBy: boot', () => {
		expect(new Set(BOOT_ENV.map((entry) => entry.name))).toEqual(
			new Set(bootDeclared.map((entry) => entry.name))
		);
	});

	it('declares each variable once, with a validator and a reason', () => {
		const names = BOOT_ENV.map((entry) => entry.name);
		expect(new Set(names).size).toBe(names.length);

		for (const entry of BOOT_ENV) {
			expect(entry.name).toMatch(/^[A-Z][A-Z0-9_]*$/);
			expect(entry.description.trim().length).toBeGreaterThan(0);
			expect(entry.assert).toBeTypeOf('function');
		}
	});
});

describe('assertBootEnv', () => {
	it('accepts a complete environment', () => {
		expect(assertBootEnv).not.toThrow();
	});

	it('refuses to start when any single declared variable is missing', () => {
		for (const entry of BOOT_ENV) {
			restore();
			delete envStub[entry.name];

			expect(() => assertBootEnv(), entry.name).toThrowError(
				new RegExp(`\\[boot\\][\\s\\S]*${entry.name}`)
			);
		}
	});

	it('rejects a value that is present but unusable', () => {
		envStub.SUBSCRIBE_TOKEN_SECRET = 'not a key';
		expect(() => assertBootEnv()).toThrowError(/SUBSCRIBE_TOKEN_SECRET/);
	});

	it('reports every failing variable in one error', () => {
		restore();
		delete envStub.SUPPRESSION_HMAC_KEY;
		delete envStub.SUBSCRIBE_TOKEN_SECRET;

		let message = '';
		try {
			assertBootEnv();
		} catch (error) {
			message = (error as Error).message;
		}

		for (const entry of BOOT_ENV) expect(message).toContain(entry.name);
		expect(message).toContain('[boot]');
	});
});

describe('warnReadyTokenMissing', () => {
	/** Capture the warning without letting it reach the test runner's output. */
	function spyOnWarn(): ReturnType<typeof vi.spyOn> {
		return vi.spyOn(console, 'warn').mockImplementation(() => {});
	}

	it('prints one line of JSON in production without READY_TOKEN', () => {
		restore();
		envStub.NODE_ENV = 'production';
		const warn = spyOnWarn();

		try {
			warnReadyTokenMissing();

			expect(warn).toHaveBeenCalledTimes(1);
			const line = String(warn.mock.calls[0]?.[0]);
			// The exact bytes an operator greps and a log shipper parses.
			expect(line).toBe('{"evt":"boot","readyTokenMissing":true}');
			expect(line).not.toContain('\n');
			expect(JSON.parse(line)).toEqual({ evt: 'boot', readyTokenMissing: true });
			expect(READY_TOKEN_MISSING_WARNING).toEqual({ evt: 'boot', readyTokenMissing: true });
		} finally {
			warn.mockRestore();
		}
	});

	it('stays quiet outside production', () => {
		restore();
		// Default dev/test boot: no NODE_ENV=production, no token either.
		const warn = spyOnWarn();

		try {
			expect(() => warnReadyTokenMissing()).not.toThrow();
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});

	it('stays quiet when production has a token', () => {
		restore();
		envStub.NODE_ENV = 'production';
		envStub.READY_TOKEN = 'probe-token';
		const warn = spyOnWarn();

		try {
			warnReadyTokenMissing();
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});

	it('treats a whitespace-only token as missing (the route does too)', () => {
		restore();
		envStub.NODE_ENV = 'production';
		envStub.READY_TOKEN = '   ';
		const warn = spyOnWarn();

		try {
			warnReadyTokenMissing();
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('src/hooks.server.ts', () => {
	it('runs the boot gate and the readiness warning from init, not at module load', () => {
		const source = readFileSync(new URL('../../../hooks.server.ts', import.meta.url), 'utf8');
		expect(source).toMatch(
			/import \{[^}]*\bassertBootEnv\b[^}]*\} from '\$lib\/server\/config\/env-contract'/
		);
		expect(source).toMatch(
			/import \{[^}]*\bwarnReadyTokenMissing\b[^}]*\} from '\$lib\/server\/config\/env-contract'/
		);

		const initBody = source.slice(
			source.indexOf('export const init: ServerInit'),
			source.indexOf('const ONE_CLICK_PATH')
		);
		expect(initBody).toContain('assertBootEnv()');
		expect(initBody).toContain('warnReadyTokenMissing()');
	});
});

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { envMock } = vi.hoisted(() => ({
	envMock: {
		ADMIN_LOGIN_SLUG: '',
		ADMIN_SETUP_TOKEN: '',
		ADMIN_SETUP_TOKEN_FILE: ''
	} as Record<string, string>
}));

vi.mock('$env/dynamic/private', () => ({ env: envMock }));

import {
	ADMIN_BASE_PATH,
	ADMIN_HOME_PATH,
	DEFAULT_ADMIN_SETUP_TOKEN_FILE,
	adminSetupTokenBootLine,
	assertAdminSlug,
	getAdminConfig,
	isAdminPath,
	logAdminSetupTokenSource,
	resolveAdminSetupToken,
	safeAdminRedirectTarget
} from './admin';

const TOKEN_DIRS: string[] = [];

/** A throwaway directory holding a setup-token file. */
function tokenFile(contents: string): string {
	const dir = mkdtempSync(path.join(tmpdir(), 'lair-admin-token-'));
	TOKEN_DIRS.push(dir);
	const file = path.join(dir, 'admin-setup-token');
	writeFileSync(file, contents, { mode: 0o600 });
	return file;
}

function missingFile(): string {
	const dir = mkdtempSync(path.join(tmpdir(), 'lair-admin-token-'));
	TOKEN_DIRS.push(dir);
	return path.join(dir, 'absent');
}

afterEach(() => {
	for (const dir of TOKEN_DIRS.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('admin config', () => {
	beforeEach(() => {
		envMock.ADMIN_LOGIN_SLUG = '';
		envMock.ADMIN_SETUP_TOKEN = '';
		envMock.ADMIN_SETUP_TOKEN_FILE = '';
	});

	it('falls back to the built-in slug and composes the two-factor path', () => {
		const config = getAdminConfig();
		expect(config.loginSlug).toBe('secure-9x7k2q');
		expect(config.loginPath).toBe(`${ADMIN_BASE_PATH}/secure-9x7k2q/login`);
		expect(config.twoFactorPath).toBe(`${ADMIN_BASE_PATH}/secure-9x7k2q/two-factor`);
	});

	it('normalizes a configured slug (trim + strip slashes)', () => {
		envMock.ADMIN_LOGIN_SLUG = '  /custom-slug/ ';
		const config = getAdminConfig();
		expect(config.loginSlug).toBe('custom-slug');
		expect(config.loginPath).toBe('/admin/custom-slug/login');
	});

	it('matches the admin base path only on segment boundaries', () => {
		expect(isAdminPath('/admin')).toBe(true);
		expect(isAdminPath('/admin/comments')).toBe(true);
		expect(isAdminPath('/administrator')).toBe(false);
		expect(isAdminPath('/')).toBe(false);
	});

	it('assertAdminSlug returns the config for the right slug and 404s otherwise', () => {
		envMock.ADMIN_LOGIN_SLUG = 'secret';
		expect(assertAdminSlug('secret').loginPath).toBe('/admin/secret/login');

		let thrown: unknown;
		try {
			assertAdminSlug('wrong');
		} catch (caught) {
			thrown = caught;
		}
		expect((thrown as { status?: number } | undefined)?.status).toBe(404);
	});

	it('normalizes the admin home and rejects non-admin redirect targets', () => {
		expect(ADMIN_HOME_PATH).toBe('/admin/dashboard');
		expect(safeAdminRedirectTarget(null)).toBe(ADMIN_HOME_PATH);
		expect(safeAdminRedirectTarget('  /admin  ')).toBe(ADMIN_HOME_PATH);
		expect(safeAdminRedirectTarget('/admin/posts?status=published')).toBe(
			'/admin/posts?status=published'
		);
		expect(safeAdminRedirectTarget('/administrator')).toBe(ADMIN_HOME_PATH);
		expect(safeAdminRedirectTarget('https://example.com')).toBe(ADMIN_HOME_PATH);
	});
});

describe('admin setup token source', () => {
	beforeEach(() => {
		envMock.ADMIN_SETUP_TOKEN = '';
		envMock.ADMIN_SETUP_TOKEN_FILE = '';
	});

	it('prefers the mounted file secret over the environment variable', () => {
		envMock.ADMIN_SETUP_TOKEN_FILE = tokenFile('file-token\n');
		envMock.ADMIN_SETUP_TOKEN = 'env-token';

		expect(resolveAdminSetupToken()).toEqual({ token: 'file-token', source: 'file' });
		expect(getAdminConfig().setupTokenSource).toBe('file');
	});

	it('falls back to the environment when no file is mounted', () => {
		envMock.ADMIN_SETUP_TOKEN_FILE = missingFile();
		envMock.ADMIN_SETUP_TOKEN = ' env-token ';

		expect(resolveAdminSetupToken()).toEqual({ token: 'env-token', source: 'env' });
		expect(getAdminConfig().setupToken).toBe('env-token');
	});

	it('mounts the token at /run/secrets/admin-setup-token by default', () => {
		expect(DEFAULT_ADMIN_SETUP_TOKEN_FILE).toBe('/run/secrets/admin-setup-token');
	});

	it('treats a whitespace-only file as absent instead of disabling setup', () => {
		envMock.ADMIN_SETUP_TOKEN_FILE = tokenFile('   \n');
		envMock.ADMIN_SETUP_TOKEN = 'env-token';

		expect(resolveAdminSetupToken()).toEqual({ token: 'env-token', source: 'env' });
	});

	it('treats an unreadable path (a directory) as absent', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'lair-admin-token-'));
		TOKEN_DIRS.push(dir);
		envMock.ADMIN_SETUP_TOKEN_FILE = dir;
		envMock.ADMIN_SETUP_TOKEN = 'env-token';

		expect(resolveAdminSetupToken()).toEqual({ token: 'env-token', source: 'env' });
	});

	it('reports none when neither source is configured', () => {
		envMock.ADMIN_SETUP_TOKEN_FILE = missingFile();

		expect(resolveAdminSetupToken()).toEqual({ token: '', source: 'none' });
	});

	it('prints only the source in the boot line, never the value', () => {
		expect(adminSetupTokenBootLine({ token: 'super-secret-value', source: 'file' })).toBe(
			'{"evt":"boot","adminSetupTokenSource":"file"}'
		);
		expect(adminSetupTokenBootLine({ token: '', source: 'none' })).toBe(
			'{"evt":"boot","adminSetupTokenSource":"none"}'
		);
	});

	it('logs exactly one machine-readable line at boot without the token', () => {
		const secret = 'mounted-token-value-123';
		envMock.ADMIN_SETUP_TOKEN_FILE = tokenFile(`${secret}\n`);
		const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
		try {
			logAdminSetupTokenSource();

			expect(info).toHaveBeenCalledTimes(1);
			const line = String(info.mock.calls[0]?.[0] ?? '');
			expect(JSON.parse(line)).toEqual({ evt: 'boot', adminSetupTokenSource: 'file' });
			expect(line).not.toContain(secret);
		} finally {
			info.mockRestore();
		}
	});
});

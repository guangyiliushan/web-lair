import { error } from '@sveltejs/kit';
import { readFileSync } from 'node:fs';
import { env } from '$env/dynamic/private';

export const ADMIN_BASE_PATH = '/admin';
/** Landing page after admin sign-in; `/admin` redirects here. */
export const ADMIN_HOME_PATH = '/admin/dashboard';
const DEFAULT_ADMIN_LOGIN_SLUG = 'secure-9x7k2q';

/**
 * Container default mount point for the one-time admin setup token.
 *
 * A file secret is the hardened source: the value never becomes an environment
 * variable, so it is absent from `docker inspect`, from `/proc/<pid>/environ`
 * and from every child process. `ADMIN_SETUP_TOKEN` stays as the fallback for
 * hosts that cannot mount a secret.
 */
export const DEFAULT_ADMIN_SETUP_TOKEN_FILE = '/run/secrets/admin-setup-token';

/** Where the setup token came from; `none` means `/admin/setup` is closed. */
export type AdminSetupTokenSource = 'file' | 'env' | 'none';

export interface AdminSetupToken {
	token: string;
	source: AdminSetupTokenSource;
}

/**
 * Read a file secret. An absent file and an unreadable one (permissions, a
 * directory, ...) both mean "no file source": the environment fallback is the
 * remaining option and the boot line records that it won.
 */
function readFileSecret(path: string): string {
	try {
		return readFileSync(path, 'utf8').trim();
	} catch {
		return '';
	}
}

/**
 * Resolve the setup token: mounted file secret first, `ADMIN_SETUP_TOKEN`
 * environment variable second.
 *
 * The file wins when both exist - otherwise the weaker source could silently
 * shadow the mounted secret, and an operator who removed the env value would
 * not notice that the file is stale. An empty (or whitespace-only) file falls
 * through to the environment rather than disabling setup: a truncated secret
 * is a deployment mistake, not a decision.
 */
export function resolveAdminSetupToken(
	envSource: Record<string, string | undefined> = env,
	readFile: (path: string) => string = readFileSecret
): AdminSetupToken {
	const filePath = envSource.ADMIN_SETUP_TOKEN_FILE?.trim() || DEFAULT_ADMIN_SETUP_TOKEN_FILE;
	const fromFile = readFile(filePath).trim();
	if (fromFile) return { token: fromFile, source: 'file' };

	const fromEnv = envSource.ADMIN_SETUP_TOKEN?.trim() ?? '';
	if (fromEnv) return { token: fromEnv, source: 'env' };

	return { token: '', source: 'none' };
}

/**
 * The single boot line that reports which token source is active.
 *
 * The value never appears: an operator auditing a deployment needs to know
 * whether a mounted secret is in use, not the secret itself. JSON on one line
 * for the same reason as `{"evt":"boot","readyTokenMissing":true}`: a log
 * shipper parses it without a regex, and the field set is pinned by tests.
 */
export function adminSetupTokenBootLine(resolved: AdminSetupToken): string {
	return JSON.stringify({ evt: 'boot', adminSetupTokenSource: resolved.source });
}

/** Emit the source line once per production boot (called from `init`). */
export function logAdminSetupTokenSource(): void {
	console.info(adminSetupTokenBootLine(resolveAdminSetupToken()));
}

function normalizeSlug(value: string | undefined, fallback: string): string {
	const normalized = value?.trim().replace(/^\/+|\/+$/g, '') ?? '';

	if (!normalized) {
		return fallback;
	}

	return normalized;
}

export interface AdminConfig {
	loginPath: string;
	loginSlug: string;
	twoFactorPath: string;
	setupToken: string;
	/** Which source `setupToken` came from; the setup page does not expose it. */
	setupTokenSource: AdminSetupTokenSource;
}

/**
 * True for the admin base path itself and anything below it.
 * A bare `startsWith('/admin')` would also match unrelated routes such as
 * `/administrator`.
 */
export function isAdminPath(pathname: string): boolean {
	return pathname === ADMIN_BASE_PATH || pathname.startsWith(`${ADMIN_BASE_PATH}/`);
}

export function getAdminConfig(): AdminConfig {
	const loginSlug = normalizeSlug(env.ADMIN_LOGIN_SLUG, DEFAULT_ADMIN_LOGIN_SLUG);
	const loginPath = `${ADMIN_BASE_PATH}/${loginSlug}/login`;
	const setup = resolveAdminSetupToken();

	return {
		loginPath,
		loginSlug,
		twoFactorPath: `${ADMIN_BASE_PATH}/${loginSlug}/two-factor`,
		setupToken: setup.token,
		setupTokenSource: setup.source
	};
}

/**
 * 404 for any admin-auth slug other than the configured one (the login and
 * two-factor pages share this).
 */
export function assertAdminSlug(slug: string): AdminConfig {
	const config = getAdminConfig();

	if (slug !== config.loginSlug) {
		error(404, 'Not found');
	}

	return config;
}

export function safeAdminRedirectTarget(target: string | null | undefined): string {
	if (!target) {
		return ADMIN_HOME_PATH;
	}

	const trimmed = target.trim();
	if (!isAdminPath(trimmed)) {
		return ADMIN_HOME_PATH;
	}
	if (trimmed === ADMIN_BASE_PATH) {
		return ADMIN_HOME_PATH;
	}

	return trimmed;
}

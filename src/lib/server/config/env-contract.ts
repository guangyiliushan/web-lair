import { env } from '$env/dynamic/private';
import { assertSuppressionKey } from '$lib/server/services/suppressions';
import { assertSubscriptionTokenSecret } from '$lib/server/services/subscriptions';

/**
 * One environment variable the process refuses to start without.
 *
 * `assert` is the owning feature's own validator, so the boot gate and the
 * runtime path agree on what "usable" means: a key that is present but the
 * wrong length fails both. `description` is the operator-facing reason the
 * variable exists and ends up in the start-up error.
 */
export interface BootEnvEntry {
	readonly name: string;
	readonly description: string;
	readonly assert: () => void;
}

/**
 * Every environment variable a non-dev, non-prerender boot must provide.
 *
 * This list is the only place boot requirements are declared: `init` in
 * `src/hooks.server.ts` walks it, and `deploy/contract.json` marks exactly
 * these names `enforcedBy: boot` (pinned by `env-contract.test.ts`). Adding a
 * variable here without the matching contract entry - or the other way round -
 * is a bug the suite catches, because an install that the docs call complete
 * must not be one the process refuses to start.
 */
export const BOOT_ENV: readonly BootEnvEntry[] = [
	{
		name: 'SUPPRESSION_HMAC_KEY',
		description: 'opt-out hashes could not be re-derived, disabling suppression reads and writes',
		assert: assertSuppressionKey
	},
	{
		name: 'SUBSCRIBE_TOKEN_SECRET',
		description: 'confirmation links could not be minted or verified',
		assert: assertSubscriptionTokenSecret
	}
];

function failureReason(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The single line a production boot prints when `READY_TOKEN` is absent.
 *
 * JSON on one line because a log shipper parses it without a regex, and `evt`
 * rather than prose because this is a machine event an operator alerts on, not
 * a message to read. The shape is pinned by `env-contract.test.ts`; adding a
 * field is a contract change, not free debugging metadata.
 */
export const READY_TOKEN_MISSING_WARNING = { evt: 'boot', readyTokenMissing: true } as const;

/**
 * Warn - never throw - when production is running without a readiness token.
 *
 * This is deliberately not part of `BOOT_ENV`: the route already fails closed
 * (404 to every caller), so the missing token costs observability, not
 * availability, and turning it into a refused start would convert a blind probe
 * into an outage. `console.warn` writes to stderr, which is where container
 * supervisors already collect warnings. The caller shares `assertBootEnv`'s
 * `!dev && !building` guard, so a dev boot and a prerender build stay quiet.
 */
export function warnReadyTokenMissing(): void {
	if (env.NODE_ENV !== 'production') return;
	if (env.READY_TOKEN?.trim()) return;
	console.warn(JSON.stringify(READY_TOKEN_MISSING_WARNING));
}

/**
 * Abort the boot when any variable in `BOOT_ENV` is absent or unusable.
 *
 * Every entry is checked before throwing, so a single start-up reports all
 * missing variables instead of one per restart. The message names each
 * variable with a `[boot]` prefix and its purpose: that is what an operator
 * greps for in `docker logs`, and what the install contract promises will stop
 * the container rather than surface later as a broken feature.
 */
export function assertBootEnv(): void {
	const failures: string[] = [];

	for (const entry of BOOT_ENV) {
		if (!env[entry.name]?.trim()) {
			failures.push(`${entry.name}: not set - ${entry.description}`);
			continue;
		}

		try {
			entry.assert();
		} catch (error) {
			failures.push(`${entry.name}: ${failureReason(error)}`);
		}
	}

	if (failures.length === 0) return;

	throw new Error(
		`[boot] refusing to start, ${failures.length} required environment variable(s) failed:` +
			failures.map((failure) => `\n  - ${failure}`).join('')
	);
}

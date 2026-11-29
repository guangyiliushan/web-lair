import { eq } from 'drizzle-orm';
import { BARK_SECRET_ID, notificationSecrets } from '../db/system/notification-secret.schema.ts';
import { decryptSecret, encryptSecret, ciphertextKeyVersion, secretAad } from './crypto.ts';
import { SecretError } from './errors.ts';
import { loadKeyring, providerKeyHint, type SecretDb, type ResolveDeps } from './resolver.ts';

/**
 * Notification channel secrets: the Bark device key lives in
 * `notification_secrets` as one AES-256-GCM envelope (`storage_secrets`
 * singleton precedent). Read order evaluated at call time (no cache - a cache
 * needs invalidation, and multi-replica invalidation is where the bugs live):
 * `notification_secrets row > BARK_DEVICE_KEY > missing`. Only "no row" may
 * fall back to the environment. A row that exists but cannot be decrypted is
 * terminal: a wrong master key must be visible, not hidden behind a stale env
 * credential that still happens to work. Writes are write-only by
 * construction: the UI posts a value, this module encrypts it, and nothing
 * ever reads the plaintext back out except the Bark adapter. The hint column
 * is the only display fragment. No `$lib`/`$env` imports (the job drain loads
 * this under plain Node).
 */

export const BARK_DEVICE_KEY_ENV = 'BARK_DEVICE_KEY';

export interface BarkDeviceKeyStatus {
	/** `unavailable` = the store could not be read (pre-migration, DB down). */
	source: 'db' | 'env' | 'missing' | 'unavailable';
	/** Display fragment for DB rows; null for env/missing/unavailable. */
	hint: string | null;
	keyVersion: number | null;
	updatedAt: Date | null;
}

export interface ResolvedBarkDeviceKey {
	value: string;
	source: 'db' | 'env';
	/** Display fragment for DB rows; null for env sources. */
	hint: string | null;
	keyVersion: number | null;
}

interface NotificationSecretRow {
	ciphertext: string;
	hint: string;
	keyVersion: number;
	updatedAt: Date;
}

async function readRow(db: SecretDb): Promise<NotificationSecretRow | null> {
	let rows: NotificationSecretRow[];
	try {
		rows = await db
			.select<NotificationSecretRow>({
				ciphertext: notificationSecrets.ciphertext,
				hint: notificationSecrets.hint,
				keyVersion: notificationSecrets.keyVersion,
				updatedAt: notificationSecrets.updatedAt
			})
			.from(notificationSecrets)
			.where(eq(notificationSecrets.id, BARK_SECRET_ID))
			.limit(1);
	} catch (error) {
		// Name only: a driver message can contain connection details.
		console.warn(
			'[secrets] notification secret store read failed',
			error instanceof Error ? error.name : 'unknown'
		);
		throw new SecretError('store_unavailable', 'Notification secret store unavailable');
	}
	return rows[0] ?? null;
}

function decryptRow(
	row: NotificationSecretRow,
	deps: ResolveDeps
): {
	plaintext: string;
	keyVersion: number;
} {
	const keyring = loadKeyring(deps);
	return decryptSecret(
		row.ciphertext,
		keyring.resolve,
		secretAad('notification_secrets', BARK_SECRET_ID, 'ciphertext')
	);
}

/**
 * Resolve the Bark device key. Throws `SecretError`: `missing` (no row and no
 * env value), `decrypt_failed`, `unknown_key_version` or `store_unavailable`.
 * Only `missing` may fall back to the environment; every other code is
 * terminal (see `errors.ts`) - a wrong master key must stay visible.
 */
export async function resolveBarkDeviceKey(
	db: SecretDb,
	deps: ResolveDeps
): Promise<ResolvedBarkDeviceKey> {
	const row = await readRow(db);
	if (row) {
		const { plaintext, keyVersion } = decryptRow(row, deps);
		return { value: plaintext, source: 'db', hint: row.hint, keyVersion };
	}
	const envValue = deps.getEnv(BARK_DEVICE_KEY_ENV)?.trim();
	if (envValue) {
		return { value: envValue, source: 'env', hint: null, keyVersion: null };
	}
	throw new SecretError('missing', 'No Bark device key configured');
}

/**
 * Status for the admin page. Never throws: a broken store shows as
 * `unavailable` instead of taking the page down, while the runtime path
 * (`resolveBarkDeviceKey`) still fails closed.
 */
export async function readBarkDeviceKeyStatus(
	db: SecretDb,
	deps: ResolveDeps
): Promise<BarkDeviceKeyStatus> {
	try {
		const row = await readRow(db);
		if (row) {
			let version = row.keyVersion;
			try {
				version = ciphertextKeyVersion(row.ciphertext);
			} catch {
				// Unreadable envelopes still show as configured; the read path
				// fails closed with a typed error (resolver.ts precedent).
			}
			return { source: 'db', hint: row.hint, keyVersion: version, updatedAt: row.updatedAt };
		}
	} catch {
		return { source: 'unavailable', hint: null, keyVersion: null, updatedAt: null };
	}
	const envValue = deps.getEnv(BARK_DEVICE_KEY_ENV)?.trim();
	if (envValue) {
		// Hint is a DB-row display fragment (`ResolvedBarkDeviceKey` /
		// `resolver.ts` convention): env sources carry the source badge only.
		return {
			source: 'env',
			hint: null,
			keyVersion: null,
			updatedAt: null
		};
	}
	return { source: 'missing', hint: null, keyVersion: null, updatedAt: null };
}

/** Input contract for the write-only form: trimmed, bounded, non-empty. */
export class BarkDeviceKeyError extends Error {
	readonly reason: 'missing' | 'too-long' | 'whitespace';

	constructor(reason: 'missing' | 'too-long' | 'whitespace', message: string) {
		super(message);
		this.name = 'BarkDeviceKeyError';
		this.reason = reason;
	}
}

export function normalizeBarkDeviceKeyInput(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) {
		throw new BarkDeviceKeyError('missing', 'Device key is required');
	}
	if (trimmed.length > 512) {
		throw new BarkDeviceKeyError('too-long', 'Device key is too long');
	}
	// A newline/space inside a device key is almost always a paste accident;
	// rejecting it keeps the push body unambiguous.
	if (/\s/.test(trimmed)) {
		throw new BarkDeviceKeyError('whitespace', 'Device key must not contain whitespace');
	}
	return trimmed;
}

export interface EncryptedBarkDeviceKey {
	ciphertext: string;
	hint: string;
	keyVersion: number;
}

/** Encrypt the device key with the active key version and row-bound AAD. */
export function encryptBarkDeviceKey(
	value: string,
	keyring: ReturnType<typeof loadKeyring>
): EncryptedBarkDeviceKey {
	const key = keyring.resolve(keyring.activeVersion);
	if (!key) {
		throw new SecretError(
			'store_unavailable',
			`Active key version ${keyring.activeVersion} is not present in the keyring`
		);
	}
	return {
		ciphertext: encryptSecret(
			value,
			key,
			keyring.activeVersion,
			secretAad('notification_secrets', BARK_SECRET_ID, 'ciphertext')
		),
		hint: providerKeyHint(value),
		keyVersion: keyring.activeVersion
	};
}

/** Structural write handle (the app db or a transaction satisfies it). */
export type NotificationSecretWriteDb = Pick<
	typeof import('$lib/server/db').db,
	'insert' | 'delete'
>;

/**
 * Upsert the Bark device key. A rotation is a plain replace: there is no grace
 * window for a push device key (unlike webhook signing), because the adapter
 * re-reads on every send - an in-flight send either used the old value before
 * the write or the new one after it.
 */
export async function saveBarkDeviceKey(
	db: NotificationSecretWriteDb,
	value: string,
	options: { actorId: string | null; deps: ResolveDeps }
): Promise<{ keyVersion: number; hint: string }> {
	const normalized = normalizeBarkDeviceKeyInput(value);
	const keyring = loadKeyring(options.deps);
	const encrypted = encryptBarkDeviceKey(normalized, keyring);
	await db
		.insert(notificationSecrets)
		.values({
			id: BARK_SECRET_ID,
			ciphertext: encrypted.ciphertext,
			hint: encrypted.hint,
			keyVersion: encrypted.keyVersion,
			updatedBy: options.actorId
		})
		.onConflictDoUpdate({
			target: notificationSecrets.id,
			set: {
				ciphertext: encrypted.ciphertext,
				hint: encrypted.hint,
				keyVersion: encrypted.keyVersion,
				updatedBy: options.actorId,
				updatedAt: new Date()
			}
		});
	return { keyVersion: encrypted.keyVersion, hint: encrypted.hint };
}

/**
 * Remove the stored key (the env fallback becomes active again). Returns the
 * number of removed rows so the caller can audit a real change only.
 */
export async function clearBarkDeviceKey(db: NotificationSecretWriteDb): Promise<number> {
	const rows = await db
		.delete(notificationSecrets)
		.where(eq(notificationSecrets.id, BARK_SECRET_ID))
		.returning({ id: notificationSecrets.id });
	return rows.length;
}

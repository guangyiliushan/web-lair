import { sql } from 'drizzle-orm';
import { check, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { user } from '../auth.schema.ts';

/**
 * Notification channel credentials, encrypted at rest: one row per channel
 * keyed by a text id (`BARK_SECRET_ID` for the Bark device key - the
 * `storage_secrets`-style text-PK singleton precedent), one AES-256-GCM
 * envelope from `secrets/crypto.ts`, and `hint` is all the admin UI renders.
 * Read order is row then the channel's env fallback (`BARK_DEVICE_KEY`), and
 * an undecryptable row never falls back to env - see
 * `notification-secrets.test.ts`.
 */
export const BARK_SECRET_ID = 'bark';

export const notificationSecrets = pgTable(
	'notification_secrets',
	{
		id: text('id').primaryKey(),
		ciphertext: text('ciphertext').notNull(),
		hint: text('hint').notNull(),
		keyVersion: integer('key_version').notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
		updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' })
	},
	(table) => [
		check(
			'notification_secrets_id_check',
			sql`length(${table.id}) > 0 and ${table.id} ~ '^[a-z][a-z0-9_]*$'`
		),
		check('notification_secrets_key_version_check', sql`${table.keyVersion} > 0`),
		check('notification_secrets_ciphertext_check', sql`length(${table.ciphertext}) > 0`),
		check('notification_secrets_hint_check', sql`length(${table.hint}) > 0`)
	]
);

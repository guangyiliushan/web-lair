/**
 * Fixed HMAC keys for the Playwright run (32 bytes each, base64).
 *
 * The preview server runs a production build, so the suppression boot guard
 * requires a real key and the mail-events endpoint is fail-closed without one.
 * Tests compute the same hashes/signatures from these constants; they are test
 * material and never used by a deployment.
 */
export const TEST_SUBSCRIBE_HMAC_KEY = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=';
/**
 * Token derivation secret. The preview is a production build, so the boot
 * guard requires it; specs re-derive the mailed token from `token_nonce`
 * instead of reading a plaintext column (which no longer exists).
 */
export const TEST_SUBSCRIBE_TOKEN_SECRET = 'DQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0=';
export const TEST_SUPPRESSION_HMAC_KEY = 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=';
export const TEST_MAIL_EVENTS_HMAC_KEY = 'CwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCws=';
/**
 * Runtime keyring. The webhook create/rotate actions encrypt the signing
 * secret before storing it, so the preview needs a keyring; without it the
 * dialog answers 503 and never closes. One fixed version for the whole run.
 */
export const TEST_SECRETS_KEY = 'REREREREREREREREREREREREREREREREREREREREREQ=';

/**
 * Environment the test preview needs, built from the keys above so the specs
 * (which import this module) and the server can never disagree:
 * - mail is unconfigured in tests: the transport logs the message instead of
 *   failing (production keeps the fail-loud contract); MAIL_DEV_LOG_OK is the
 *   second, explicit switch a production build needs;
 * - the preview is a production build, so the suppression boot guard and the
 *   mail-events endpoint need real keys;
 * - webhook signing secrets are encrypted before insert, so the create/rotate
 *   actions need a usable keyring.
 * playwright.config.ts hands this record to a server Playwright starts itself;
 * the e2e workflow starts the preview by hand (reuseExistingServer then skips
 * `webServer.env`) and sources this record instead of copying values into YAML.
 */
export const PREVIEW_ENV: Record<string, string> = {
	TAILSCALE_ALLOW_LOOPBACK: 'true',
	// The loopback auto sign-in is rate-limited by better-auth; a full suite
	// run trips the default bucket mid-spec (429 JSON rendered as the page).
	E2E_PREVIEW: '1',
	MAIL_DEV_LOG: 'true',
	MAIL_DEV_LOG_OK: 'true',
	SUBSCRIBE_HMAC_KEY: TEST_SUBSCRIBE_HMAC_KEY,
	SUBSCRIBE_TOKEN_SECRET: TEST_SUBSCRIBE_TOKEN_SECRET,
	SUPPRESSION_HMAC_KEY: TEST_SUPPRESSION_HMAC_KEY,
	MAIL_EVENTS_HMAC_KEY: TEST_MAIL_EVENTS_HMAC_KEY,
	SECRETS_KEYS: `1:${TEST_SECRETS_KEY}`,
	SECRETS_KEY_ACTIVE: '1'
};

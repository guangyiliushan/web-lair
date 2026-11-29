import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * `?/clearCredentials` destroys the stored (encrypted) credential pair on a
 * single bare submit, so the form must gate the destructive submit behind an
 * explicit confirmation — the same inline `confirm()` guard idiom the chat
 * delete (`admin/ai/chat`) and the AI key clear (`settings/ai`) use. The guard
 * lives entirely in the markup, so the contract is asserted on source text.
 */
const PAGE = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8');

/** Source of the one form whose action is `?/clearCredentials`. */
function credentialsForm(): string {
	const at = PAGE.indexOf('action="?/clearCredentials"');
	expect(at, 'the clearCredentials form is missing').toBeGreaterThan(-1);
	const start = PAGE.lastIndexOf('<form', at);
	const end = PAGE.indexOf('</form>', at);
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	return PAGE.slice(start, end);
}

describe('Storage settings clear-credentials confirm', () => {
	it('gates the clearCredentials submit behind an onsubmit confirm() guard', () => {
		const form = credentialsForm();
		expect(form).toContain('onsubmit=');
		expect(form).toContain('confirm(');
		// Cancelling must stop the submit itself (covers Enter-key submits too),
		// not just a sibling button click - and the preventDefault must be bound
		// to the !confirm() RESULT (not merely appear later in the handler).
		expect(form).toMatch(
			/onsubmit=\{\(event\) => \{[\s\S]*if \(!confirm\([\s\S]*?\)\)\s*event\.preventDefault\(\);/
		);
	});

	it('confirms with the dedicated i18n key, present in every locale', () => {
		const form = credentialsForm();
		expect(form).toContain('m.admin_settings_storage_credentials_clear_confirm()');
		for (const locale of ['en', 'zh-cn', 'ja']) {
			const catalog = JSON.parse(
				readFileSync(
					new URL(`../../../../../../messages/admin/${locale}.json`, import.meta.url),
					'utf8'
				)
			) as Record<string, string>;
			const copy = catalog['admin_settings_storage_credentials_clear_confirm'];
			expect(copy, `${locale}.json`).toBeTruthy();
			expect(copy.trim().length, `${locale}.json`).toBeGreaterThan(0);
		}
	});

	it('keeps the form a bare submit — no extra fields, no action change', () => {
		const form = credentialsForm();
		expect(form).toContain('action="?/clearCredentials"');
		expect(form).not.toContain('<input');
		expect(form).not.toContain('use:enhance');
	});
});

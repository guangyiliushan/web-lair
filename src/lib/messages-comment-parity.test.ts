import { describe, expect, it } from 'vitest';
import { readLocaleMessages } from './i18n/messages-files';

/**
 * Copy-parity canary for the comment_* message keys: the three
 * locales must stay in lock-step and sorted, so a partial translation or a
 * merge cannot silently drop or duplicate a message.
 * Reads through `$lib/i18n/messages-files`, which merges every file the inlang
 * project declares, so a by-domain layout cannot blind this check.
 */
const LOCALES = ['en', 'zh-cn', 'ja'] as const;

function commentKeys(locale: string): string[] {
	const parsed = readLocaleMessages(locale);
	return Object.keys(parsed).filter((key) => key.startsWith('comment_'));
}

describe('comment message keys', () => {
	it('are identical, non-empty and sorted across all locales', () => {
		const [base, ...others] = LOCALES.map(commentKeys);
		expect(base.length).toBeGreaterThan(15);
		for (const keys of others) expect(keys).toEqual(base);
		expect(base).toEqual([...base].sort());
		// The server-side actions go through m.*: spot-check the keys they
		// reference so a rename cannot break the mapping unnoticed.
		for (const key of [
			'comment_throttled',
			'comment_verify_hint',
			'comment_error_generic',
			'comment_error_parent',
			'comment_error_unavailable'
		]) {
			expect(base).toContain(key);
		}
	});
});

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readLocaleMessages } from '$lib/i18n/messages-files';

/**
 * /admin/enrichment was removed, not parked: `enrichment_captures` has zero
 * consumers (LinkCards read Valkey/in-process cache), so the placeholder page
 * could never grow a real data source. Three things must stay true: the route
 * directory is gone (SvelteKit 404s), the sidebar has no entry for it, and no
 * locale keeps the dead keys (the message guard fails on unreferenced keys).
 *
 * The nav walk doubles as a dead-link guard for every other sidebar entry.
 */
const LAYOUT = readFileSync(new URL('../+layout.svelte', import.meta.url), 'utf8');
const LOCALES = ['en', 'ja', 'zh-cn'];

describe('admin navigation surface', () => {
	it('has no enrichment route', () => {
		expect(existsSync(new URL('./enrichment/', import.meta.url))).toBe(false);
	});

	it('has no enrichment nav entry', () => {
		expect(LAYOUT).not.toMatch(/\/admin\/enrichment/);
		expect(LAYOUT).not.toMatch(/admin_nav_enrichment/);
	});

	it('drops every admin_enrichment* key in all three locales', () => {
		for (const locale of LOCALES) {
			const messages = readLocaleMessages(locale);
			expect(
				Object.keys(messages).filter((key) => key.startsWith('admin_enrichment')),
				locale
			).toEqual([]);
		}
	});

	it('every sidebar href resolves to a route that exists', () => {
		const hrefs = [...LAYOUT.matchAll(/href:\s*'(\/admin[^']*)'/g)].map((match) => match[1]);
		// Guard the guard: a silently empty list would make this test pass on nothing.
		expect(hrefs.length).toBeGreaterThan(15);
		for (const href of hrefs) {
			expect(href).toMatch(/^\/admin[a-z/-]*$/);
			// This file lives in the `/admin` route dir, so the href's own
			// `/admin` segment is the base.
			const relative = href === '/admin' ? '.' : `.${href.slice('/admin'.length)}`;
			const page = new URL(`${relative}/+page.svelte`, import.meta.url);
			expect(existsSync(page), `${href} has no +page.svelte`).toBe(true);
		}
	});
});

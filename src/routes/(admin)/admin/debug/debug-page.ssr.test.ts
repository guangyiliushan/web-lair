import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';
import type { PageProps, PageServerData } from './$types';

/**
 * SSR proof for /admin/debug: the four cards must carry their values in the
 * server-rendered HTML (this is a diagnostics page - a client-only render
 * would be useless when hydration is the thing that broke), and a degraded
 * section must say "unavailable" instead of rendering blank.
 */

overwriteGetLocale(() => 'en');

import DebugPage from './+page.svelte';

const DATA = {
	// The real message function: `headerTitle` is a branded LocalizedString.
	headerTitle: m.admin_debug_title(),
	app: { version: '1.2.3', runtime: 'Node.js v22.0.0' },
	database: {
		mode: 'external' as const,
		host: 'db.…',
		port: '5432',
		database: 'lair',
		sslMode: 'require',
		displayHost: 'db.…:5432',
		migrations: { applied: 3, latestAt: '2026-01-01T00:00:00.000Z', upToDate: true, expected: 6 }
	},
	storage: {
		driver: 'r2',
		providerType: 'r2',
		fingerprint: 'abcdef123456',
		activatedAt: '2026-01-02T03:04:05.000Z'
	},
	jobs: { scripts: 4, runs: { total: 10, queued: 1, running: 2, failed: 3 } }
};

/**
 * The fixture is the route's OWN load payload (`PageServerData`); the layout
 * data (auth/siteName/siteIcon) belongs to the admin shell, not this page, so
 * it is cast away at the render boundary rather than invented here.
 */
function renderPage(data: PageServerData) {
	return render(DebugPage, {
		props: { data: data as unknown as PageProps['data'], params: {}, form: null }
	}).body;
}

describe('admin debug page (SSR)', () => {
	it('renders version, masked database, queue counters and the storage digest', () => {
		const html = renderPage(DATA);

		expect(html).toContain('Application');
		expect(html).toContain('1.2.3');
		expect(html).toContain('Node.js v22.0.0');
		expect(html).toContain('db.…:5432');
		expect(html).toContain('lair');
		expect(html).toContain('require');
		expect(html).toContain('3 / 6');
		expect(html).toContain('up to date');
		expect(html).toContain('abcdef123456');
		expect(html).toContain('2026-01-02T03:04:05.000Z');
		// Queue counters, one per row.
		expect(html).toContain('>4<');
		expect(html).toContain('>10<');
		expect(html).toContain('>1<');
		expect(html).toContain('>2<');
		expect(html).toContain('>3<');
	});

	it('renders "unavailable" for degraded sections and pending migrations otherwise', () => {
		const html = renderPage({
			...DATA,
			database: {
				...DATA.database,
				migrations: { ...DATA.database.migrations, upToDate: false }
			},
			storage: null,
			jobs: null
		});

		expect(html.match(/Unavailable/g)).toHaveLength(2);
		expect(html).toContain('pending');
		expect(html).not.toContain('up to date');
	});

	it('falls back to em dashes for a database without sslmode or name', () => {
		const html = renderPage({
			...DATA,
			database: {
				...DATA.database,
				database: '',
				sslMode: null,
				migrations: { ...DATA.database.migrations, upToDate: null }
			}
		});

		expect(html).toContain('—');
		expect(html).not.toContain('up to date');
		expect(html).not.toContain('pending');
	});
});

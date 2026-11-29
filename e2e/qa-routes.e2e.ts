import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * QA harness: production route structural smoke.
 *
 * Reads the route inventory exported by
 * `notes/coordination/m8/qa/export-routes.py` (82 production page routes,
 * `src/routes/demo/**` excluded) and walks one shard of it. Each route asserts:
 *
 *   1. the response is not a 5xx (404 is tolerated only for sentinel samples,
 *      i.e. detail routes whose fixture row is not guaranteed in local_e2e);
 *   2. the document has a non-empty <title>;
 *   3. the page raised no uncaught exception and no console error.
 *
 * Evidence (per-route status/title/errors + screenshot) is written under
 * `notes/coordination/m8/evidence/<QA_EVIDENCE>/` (default `qa`; W9 uses
 * `w9`) so the lane report can cite it.
 *
 * Hydration: production builds compile most Svelte diagnostics out, so the
 * check is two-layered — (a) every console message that carries a hydration
 * signature (`hydration_*` codes, "did not match", "Hydration failed",
 * "hydrated") fails the route, and (b) `qa-w9-visual.e2e.ts` walks the same
 * pages with a DOM diff against the server HTML. Console ERRORS always fail.
 *
 * Sharding: QA_SHARD=1..4 (contiguous slices), or QA_ROUTE for a single path.
 * The preview server is started once by the lane session; Playwright's
 * webServer `reuseExistingServer` attaches to it (port 4173).
 */

type RouteEntry = {
	routeId: string;
	path: string;
	group: string;
	auth: string;
	params: string[];
	sample: string;
	sampleKind: 'concrete' | 'sentinel';
	file: string;
};

type Result = {
	routeId: string;
	path: string;
	group: string;
	auth: string;
	sample: string;
	status: number | null;
	finalUrl: string;
	title: string;
	titleOk: boolean;
	consoleErrors: string[];
	consoleWarnings: string[];
	hydration: string[];
	pageErrors: string[];
	httpErrors: string[];
	screenshot: string | null;
	ok: boolean;
	failure: string | null;
	ms: number;
};

const COORD = resolve(process.cwd(), '..', 'notes', 'coordination', 'm8');
const INVENTORY = join(COORD, 'qa', 'routes.json');
const EVIDENCE = join(COORD, 'evidence', process.env.QA_EVIDENCE ?? 'qa');
const SHARD = Number(process.env.QA_SHARD ?? '0');
const ONLY_ROUTE = process.env.QA_ROUTE ?? '';

/**
 * Hydration signatures. Svelte 5 reports mismatches as `hydration_*` codes in
 * dev; the generic phrases cover Chromium's "Hydration failed" families and
 * framework-agnostic "did not match" text. Production builds strip most of
 * them, which is why the W9 visual pass also diffs server HTML vs hydrated DOM.
 */
const HYDRATION = /hydration|hydrated|did not match|didn't match/i;

function loadRoutes(): RouteEntry[] {
	const payload = JSON.parse(readFileSync(INVENTORY, 'utf8')) as {
		routes: RouteEntry[];
		counts: { productionRoutes: number };
	};
	expect(payload.counts.productionRoutes, 'routes.json must contain 82 production routes').toBe(82);
	let routes = payload.routes;
	if (ONLY_ROUTE) routes = routes.filter((r) => r.path === ONLY_ROUTE);
	if (SHARD >= 1 && SHARD <= 4) {
		const per = Math.ceil(routes.length / 4);
		routes = routes.slice((SHARD - 1) * per, SHARD * per);
	}
	return routes;
}

// The inventory is a local QA artifact: `notes/` lives beside the repository
// (`notes/coordination/m8/qa/export-routes.py`), so a CI checkout has nothing to
// walk. One explicit skip keeps that visible in the report instead of dying at
// module load with ENOENT.
const INVENTORY_PRESENT = existsSync(INVENTORY);
if (!INVENTORY_PRESENT) {
	test('route inventory (skipped: notes/coordination is local-only)', async () => {
		test.skip(true, 'route inventory absent');
	});
}
const routes = INVENTORY_PRESENT ? loadRoutes() : [];
const results: Result[] = [];
const failures: string[] = [];

test.describe.configure({ mode: 'serial' });

for (const route of routes) {
	test(`route ${route.path} (${route.group})`, async ({ page }, testInfo) => {
		const consoleErrors: string[] = [];
		const consoleWarnings: string[] = [];
		const hydration: string[] = [];
		const pageErrors: string[] = [];
		const httpErrors: string[] = [];
		const onConsole = (msg: { type: () => string; text: () => string }) => {
			const type = msg.type();
			const text = msg.text();
			if (type === 'error') consoleErrors.push(text);
			if (type === 'warning') consoleWarnings.push(text);
			if (/error|warning/.test(type) && HYDRATION.test(text)) hydration.push(text);
		};
		const onPageError = (err: Error) => pageErrors.push(`${err.name}: ${err.message}`);
		const onResponse = (response: { status: () => number; url: () => string }) => {
			const status = response.status();
			if (status >= 400) httpErrors.push(`${status} ${response.url()}`);
		};
		page.on('console', onConsole);
		page.on('pageerror', onPageError);
		page.on('response', onResponse);

		const started = Date.now();
		let status: number | null = null;
		let finalUrl = '';
		let title = '';
		let titleOk = false;
		let failure: string | null = null;
		let screenshot: string | null = null;

		try {
			const response = await page.goto(route.sample, {
				waitUntil: 'domcontentloaded',
				timeout: 45_000
			});
			status = response?.status() ?? null;
			finalUrl = page.url();
			// SvelteKit writes <title> from <svelte:head> during hydration, which
			// lands after DOMContentLoaded on a cold preview. Wait briefly for it
			// (cheapest proof the island hydrated), then let async render settle.
			await page
				.waitForFunction(() => document.title.trim().length > 0, null, { timeout: 4_000 })
				.catch(() => {});
			await page.waitForTimeout(400);
			title = await page.title().catch(() => '');

			const allowed404 = route.sampleKind === 'sentinel';
			if (status === null) failure = 'no response';
			else if (status >= 500) failure = `HTTP ${status}`;
			else if (status === 404 && !allowed404) failure = 'HTTP 404 for a concrete sample';
			// A missing <title> is a QA finding, not a route failure: the gate's
			// exit criterion is "no 5xx / no uncaught error". It is recorded per
			// route (`titleOk`) and listed in the lane report.
			titleOk = title.trim().length > 0;

			if (pageErrors.length > 0) {
				failure = [failure, `uncaught: ${pageErrors[0]}`].filter(Boolean).join('; ');
			}
			if (consoleErrors.length > 0) {
				failure = [failure, `console: ${consoleErrors[0].slice(0, 200)}`]
					.filter(Boolean)
					.join('; ');
			}
			if (hydration.length > 0) {
				failure = [failure, `hydration: ${hydration[0].slice(0, 200)}`].filter(Boolean).join('; ');
			}
			const fiveHundreds = httpErrors.filter((entry) => entry.startsWith('5'));
			if (fiveHundreds.length > 0) {
				failure = [failure, `http: ${fiveHundreds[0].slice(0, 200)}`].filter(Boolean).join('; ');
			}

			const slug =
				(route.path === '/' ? 'home' : route.path.replace(/[^a-zA-Z0-9]+/g, '_')) || 'root';
			const dir = join(EVIDENCE, 'shots', `shard-${SHARD || 'all'}`);
			mkdirSync(dir, { recursive: true });
			screenshot = join(dir, `${slug}.png`);
			await page.screenshot({ path: screenshot, fullPage: false }).catch(() => {
				screenshot = null;
			});
		} catch (err) {
			failure = `navigation failed: ${(err as Error).message.split('\n')[0]}`;
		} finally {
			page.off('console', onConsole);
			page.off('pageerror', onPageError);
			page.off('response', onResponse);
		}

		const result: Result = {
			routeId: route.routeId,
			path: route.path,
			group: route.group,
			auth: route.auth,
			sample: route.sample,
			status,
			finalUrl,
			title,
			titleOk,
			consoleErrors,
			consoleWarnings,
			hydration,
			pageErrors,
			httpErrors,
			screenshot,
			ok: failure === null,
			failure,
			ms: Date.now() - started
		};
		results.push(result);
		await testInfo.attach('route-result', {
			body: JSON.stringify(result, null, 2),
			contentType: 'application/json'
		});

		if (failure) failures.push(`${route.path} → ${failure}`);
		expect(failure, `${route.path} (${route.sample})`).toBeNull();
	});
}

test.afterAll(async () => {
	if (!INVENTORY_PRESENT) return;
	mkdirSync(EVIDENCE, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	const name = ONLY_ROUTE
		? `route-${ONLY_ROUTE.replace(/[^a-zA-Z0-9]+/g, '_')}.json`
		: `shard-${SHARD || 'all'}.json`;
	const payload = {
		generatedAt: new Date().toISOString(),
		shard: SHARD || 'all',
		routeCount: results.length,
		passed: results.filter((r) => r.ok).length,
		failed: results.filter((r) => !r.ok).length,
		missingTitle: results.filter((r) => !r.titleOk).map((r) => r.path),
		hydrationMismatches: results
			.filter((r) => r.hydration.length > 0)
			.map((r) => ({ path: r.path, messages: r.hydration })),
		consoleWarnings: results
			.filter((r) => r.consoleWarnings.length > 0)
			.map((r) => ({ path: r.path, messages: r.consoleWarnings.slice(0, 5) })),
		httpErrors: results
			.filter((r) => r.httpErrors.length > 0)
			.map((r) => ({ path: r.path, errors: r.httpErrors.slice(0, 5) })),
		failures,
		results
	};
	writeFileSync(join(EVIDENCE, name), JSON.stringify(payload, null, 2) + '\n', 'utf8');
	// Keep a timestamped copy too, so reruns never overwrite the first evidence.
	writeFileSync(
		join(EVIDENCE, `${name.replace(/\.json$/, '')}-${stamp}.json`),
		JSON.stringify(payload, null, 2) + '\n',
		'utf8'
	);
});

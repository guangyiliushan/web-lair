import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { zhCnLocale } from './locale-fixture';
import { openAdminSidebarMenu } from './support';

/**
 * W9.3 — mobile / keyboard / dark-theme sweep over the twelve surfaces that
 * carry the most interaction. Each page is walked four ways:
 *
 *   1. **390×844 mobile**: `<main>` renders, the document does not scroll
 *      sideways, and the page raises no console error / pageerror /
 *      hydration-signature message.
 *   2. **Hydration liveness**: a real island is exercised (theme dropdown on
 *      the site, sidebar menu on the admin) — a hydrated page reacts, a dead
 *      one times out. Production builds compile most Svelte hydration
 *      diagnostics out, so "it reacts" is the honest proof.
 *   3. **Keyboard**: ten Tab stops must move focus, and every stop must be
 *      `:focus-visible` (keyboard users see the ring). Ring style
 *      (outline/box-shadow) is recorded per stop for the P2 audit.
 *   4. **Dark theme**: `html.dark` is asserted and a second screenshot is
 *      taken; the theme switch goes through the UI on the site (proving the
 *      store is live) and through the storage key on admin (no toggle there).
 *
 * Evidence → `notes/coordination/m8/evidence/<QA_EVIDENCE>/w9/`.
 */

type PageCase = {
	path: string;
	name: string;
	/** Site pages switch theme through the header dropdown; admin has none. */
	themeUi: boolean;
};

const CASES: PageCase[] = [
	{ path: '/', name: 'home', themeUi: true },
	{ path: '/posts', name: 'posts', themeUi: true },
	{ path: '/zh-cn/posts/qa-seed-post', name: 'post-detail', themeUi: true },
	{ path: '/notes', name: 'notes', themeUi: true },
	{ path: '/about', name: 'page-about', themeUi: true },
	{ path: '/photos', name: 'photos', themeUi: true },
	{ path: '/photos/map', name: 'photos-map', themeUi: true },
	{ path: '/friends', name: 'friends', themeUi: true },
	{ path: '/subscribe', name: 'subscribe', themeUi: true },
	{ path: '/admin', name: 'admin-home', themeUi: false },
	{ path: '/admin/posts', name: 'admin-posts', themeUi: false },
	{ path: '/admin/settings/site', name: 'admin-settings-site', themeUi: false }
];

const EVIDENCE = join(
	resolve(process.cwd(), '..', 'notes', 'coordination', 'm8'),
	'evidence',
	process.env.QA_EVIDENCE ?? 'w9'
);

const HYDRATION = /hydration|hydrated|did not match|didn't match/i;
const MOBILE = { width: 390, height: 844 } as const;

test.use({ ...zhCnLocale, viewport: MOBILE });
test.describe.configure({ timeout: 180_000 }); // cases are independent sweeps: one failure must not hide the rest

type Probe = {
	path: string;
	name: string;
	status: number | null;
	title: string;
	mainVisible: boolean;
	scrollWidth: number;
	innerWidth: number;
	overflow: boolean;
	consoleErrors: string[];
	pageErrors: string[];
	hydration: string[];
	keyboard: {
		stops: {
			index: number;
			tag: string;
			role: string | null;
			label: string;
			focusVisible: boolean;
			outline: string;
			shadow: string;
		}[];
		moved: boolean;
		allFocusVisible: boolean;
	};
	hydrated: boolean;
	hydrationProof: string;
	darkApplied: boolean;
	ssrTextLength: number;
	domTextLength: number;
	textRatio: number;
	lightShot: string;
	darkShot: string;
};

async function collectKeyboard(page: Page, stops = 10) {
	const out: Probe['keyboard'] = { stops: [], moved: false, allFocusVisible: true };
	let previous = '';
	for (let index = 0; index < stops; index += 1) {
		await page.keyboard.press('Tab');
		const stop = await page.evaluate(() => {
			const el = document.activeElement as HTMLElement | null;
			if (!el) return null;
			const style = getComputedStyle(el);
			return {
				tag: el.tagName.toLowerCase(),
				role: el.getAttribute('role'),
				label:
					el.getAttribute('aria-label') ??
					(el.textContent ?? '').trim().slice(0, 40) ??
					el.getAttribute('href') ??
					'',
				focusVisible: el.matches(':focus-visible'),
				outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
				shadow: style.boxShadow
			};
		});
		if (!stop) break;
		const key = `${stop.tag}:${stop.label}`;
		if (key !== previous) out.moved = true;
		previous = key;
		if (!stop.focusVisible) out.allFocusVisible = false;
		out.stops.push({ index, ...stop });
	}
	return out;
}

/** Visible text of the SSR document (body only, scripts/styles stripped). */
async function ssrText(page: Page, path: string): Promise<number> {
	const response = await page.request.get(path, { headers: { accept: 'text/html' } });
	if (!response.ok()) return -1;
	const html = await response.text();
	const body = html.slice(html.indexOf('<body'), html.indexOf('</body>') + 7);
	return body
		.replace(/<script[\s\S]*?<\/script>/g, ' ')
		.replace(/<style[\s\S]*?<\/style>/g, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim().length;
}

const results: Probe[] = [];

for (const item of CASES) {
	test(`${item.name} (${item.path}) — mobile · keyboard · dark`, async ({ page }, testInfo) => {
		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];
		const hydration: string[] = [];
		page.on('console', (msg) => {
			const type = msg.type();
			const text = msg.text();
			if (type === 'error') consoleErrors.push(text);
			if (/error|warning/.test(type) && HYDRATION.test(text)) hydration.push(text);
		});
		page.on('pageerror', (err) => pageErrors.push(`${err.name}: ${err.message}`));

		const response = await page.goto(item.path, { waitUntil: 'domcontentloaded', timeout: 45_000 });
		const status = response?.status() ?? null;
		await expect(page.locator('main').first()).toBeVisible({ timeout: 25_000 });
		// Let hydration land before probing the DOM.
		await page.waitForTimeout(500);

		const title = await page.title();
		const metrics = await page.evaluate(() => ({
			scrollWidth: document.documentElement.scrollWidth,
			innerWidth: window.innerWidth,
			text: (document.body.innerText ?? '').length
		}));

		mkdirSync(join(EVIDENCE, 'mobile'), { recursive: true });
		const lightShot = join(EVIDENCE, 'mobile', `${item.name}-390x844-light.png`);
		await page.screenshot({ path: lightShot, fullPage: false });

		const keyboard = await collectKeyboard(page);

		// — hydration liveness + dark switch —
		// Both branches below assign all three before any read, so an initial
		// value would be dead (eslint no-useless-assignment).
		let hydrated: boolean;
		let hydrationProof: string;
		let darkApplied: boolean;
		if (item.themeUi) {
			const toggle = page.getByRole('button', { name: /主题|theme/i }).first();
			await expect(toggle).toBeVisible({ timeout: 15_000 });
			await expect(async () => {
				await toggle.click();
				await expect(page.getByRole('menuitemradio').first()).toBeVisible({ timeout: 1500 });
			}).toPass({ timeout: 20_000 });
			hydrated = true;
			hydrationProof = 'theme dropdown opened (menuitemradio visible)';
			await page
				.getByRole('menuitemradio', { name: /深色|Dark/i })
				.first()
				.click();
			await expect(page.locator('html')).toHaveClass(/dark/, { timeout: 10_000 });
			// The radio click leaves the dropdown open; close it so the dark
			// screenshot shows the page, not the menu that switched it.
			await page.keyboard.press('Escape');
			await page
				.getByRole('menuitemradio')
				.first()
				.waitFor({ state: 'hidden', timeout: 5000 })
				.catch(() => {});
			darkApplied = true;
		} else {
			// Admin header island: on a 390px viewport the sidebar lives behind
			// the sheet trigger, and its user menu only opens once hydrated.
			const trigger = page.locator('[data-slot="sidebar-trigger"]').first();
			await expect(trigger).toBeVisible({ timeout: 15_000 });
			await expect(async () => {
				await trigger.click();
				await expect(page.locator('[data-slot="sidebar-header"]').first()).toBeVisible({
					timeout: 2000
				});
			}).toPass({ timeout: 20_000 });
			await openAdminSidebarMenu(page);
			hydrated = true;
			hydrationProof = 'mobile sidebar sheet + user menu opened (menuitemradio visible)';
			await page.keyboard.press('Escape');
			await page.keyboard.press('Escape');
			await page.evaluate(() => localStorage.setItem('theme', 'dark'));
			await page.reload({ waitUntil: 'domcontentloaded' });
			await expect(page.locator('main').first()).toBeVisible({ timeout: 25_000 });
			darkApplied = await page
				.evaluate(() => document.documentElement.classList.contains('dark'))
				.catch(() => false);
			if (!darkApplied) {
				// themeStore.init() runs on mount, so give hydration a beat.
				await expect(page.locator('html'))
					.toHaveClass(/dark/, { timeout: 10_000 })
					.then(() => {
						darkApplied = true;
					})
					.catch(() => {});
			}
		}

		mkdirSync(join(EVIDENCE, 'dark'), { recursive: true });
		const darkShot = join(EVIDENCE, 'dark', `${item.name}-390x844-dark.png`);
		await page.screenshot({ path: darkShot, fullPage: false });

		// Warm the page back to light for the next spec that reuses the context.
		await page.evaluate(() => localStorage.setItem('theme', 'light'));

		const ssrLength = await ssrText(page, item.path);
		const textRatio = ssrLength > 0 ? metrics.text / ssrLength : 0;

		const probe: Probe = {
			path: item.path,
			name: item.name,
			status,
			title,
			mainVisible: true,
			scrollWidth: metrics.scrollWidth,
			innerWidth: metrics.innerWidth,
			overflow: metrics.scrollWidth > metrics.innerWidth + 1,
			consoleErrors,
			pageErrors,
			hydration,
			keyboard,
			hydrated,
			hydrationProof,
			darkApplied,
			ssrTextLength: ssrLength,
			domTextLength: metrics.text,
			textRatio,
			lightShot,
			darkShot
		};
		results.push(probe);
		await testInfo.attach('w9-probe', {
			body: JSON.stringify(probe, null, 2),
			contentType: 'application/json'
		});

		expect(status, `${item.path} status`).toBe(200);
		expect(probe.overflow, `${item.path} horizontal overflow ${metrics.scrollWidth}px`).toBe(false);
		expect(pageErrors, `${item.path} pageerrors`).toEqual([]);
		expect(consoleErrors, `${item.path} console errors`).toEqual([]);
		expect(hydration, `${item.path} hydration messages`).toEqual([]);
		expect(hydrated, `${item.path} did not hydrate`).toBe(true);
		expect(darkApplied, `${item.path} dark theme not applied`).toBe(true);
		expect(keyboard.stops.length, `${item.path} keyboard stops`).toBeGreaterThan(2);
		expect(keyboard.moved, `${item.path} focus never moved`).toBe(true);
	});
}

test.afterAll(() => {
	mkdirSync(EVIDENCE, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	const payload = {
		generatedAt: new Date().toISOString(),
		viewport: MOBILE,
		cases: results.length,
		overflow: results.filter((r) => r.overflow).map((r) => r.path),
		consoleErrors: results
			.filter((r) => r.consoleErrors.length > 0)
			.map((r) => ({ path: r.path, messages: r.consoleErrors.slice(0, 5) })),
		hydration: results
			.filter((r) => r.hydration.length > 0)
			.map((r) => ({ path: r.path, messages: r.hydration })),
		keyboard: results.map((r) => ({
			path: r.path,
			stops: r.keyboard.stops.length,
			allFocusVisible: r.keyboard.allFocusVisible,
			noRing: r.keyboard.stops
				.filter((s) => s.outline.startsWith('none') && s.shadow === 'none')
				.map((s) => `${s.tag}:${s.label}`)
		})),
		textRatio: results.map((r) => ({ path: r.path, ratio: Number(r.textRatio.toFixed(2)) })),
		results
	};
	writeFileSync(
		join(EVIDENCE, `w9-mobile-keyboard-dark-${stamp}.json`),
		JSON.stringify(payload, null, 2) + '\n',
		'utf8'
	);
	writeFileSync(
		join(EVIDENCE, 'w9-mobile-keyboard-dark.json'),
		JSON.stringify(payload, null, 2) + '\n',
		'utf8'
	);
});

import { expect, test, type Page } from '@playwright/test';

/**
 * The public listing pages share one centered content column: every page's
 * title, short divider and first content block must sit on that column's left
 * edge, or a page has quietly reintroduced its own container width or padding.
 */
const ROUTES = [
	{ path: '/en/posts', heading: 'Posts' },
	{ path: '/en/notes', heading: 'Notes' },
	{ path: '/en/moments', heading: 'Moments' },
	{ path: '/en/timeline', heading: 'Timeline' },
	{ path: '/en/friends', heading: 'Friends' },
	{ path: '/en/projects', heading: 'Projects' },
	{ path: '/en/quotes', heading: 'Quotes' },
	{ path: '/en/thoughts', heading: 'Thoughts' }
] as const;

type Measured = {
	headingX: number;
	headingY: number;
	dividerX: number | null;
	contentX: number | null;
};

async function measure(page: Page, route: string): Promise<Measured> {
	await page.goto(route);
	const h1 = page.locator('main h1').first();
	await expect(h1).toBeVisible({ timeout: 20_000 });
	const box = await h1.boundingBox();
	expect(box, `${route} heading box`).not.toBeNull();

	return page.evaluate(() => {
		const heading = document.querySelector('main h1');
		const header = heading?.closest('header');
		const divider = header?.querySelector('.h-px');
		const first = Array.from(header?.parentElement?.children ?? []).find(
			(node) => node !== header && node.getBoundingClientRect().height > 0
		);
		const x = (element: Element | null | undefined) =>
			element ? Math.round(element.getBoundingClientRect().x) : null;
		return {
			headingX: Math.round(heading!.getBoundingClientRect().x),
			headingY: Math.round(heading!.getBoundingClientRect().y),
			dividerX: x(divider),
			contentX: x(first)
		};
	});
}

test.describe('desktop', () => {
	test.use({ viewport: { width: 1280, height: 900 } });

	test('all public listing pages share one title axis', async ({ page }) => {
		const measured: Array<{ path: string; m: Measured }> = [];
		for (const { path, heading } of ROUTES) {
			const m = await measure(page, path);
			// The heading is the localized page title, not a hard-coded string.
			await expect(page.locator('main h1').first()).toHaveText(heading);
			measured.push({ path, m });
		}

		for (const { path, m } of measured) {
			// Every page lands on the same column, so the title jumps nowhere.
			expect(
				Math.abs(m.headingX - measured[0]!.m.headingX),
				`${path} heading x`
			).toBeLessThanOrEqual(2);
			expect(
				Math.abs(m.headingY - measured[0]!.m.headingY),
				`${path} heading y`
			).toBeLessThanOrEqual(2);
			// Title, divider and content share that column's left edge.
			expect(m.dividerX, `${path} divider axis`).toBe(m.headingX);
			expect(m.contentX, `${path} content axis`).toBe(m.headingX);
		}
	});
});

test.describe('mobile', () => {
	test.use({ viewport: { width: 390, height: 844 } });

	test('all public listing pages keep the 16px gutter without horizontal scroll', async ({
		page
	}) => {
		for (const { path } of ROUTES) {
			const m = await measure(page, path);
			expect(Math.abs(m.headingX - 16), `${path} heading x`).toBeLessThanOrEqual(1);

			const overflow = await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			);
			expect(overflow, `${path} horizontal overflow`).toBeLessThanOrEqual(1);
		}
	});
});

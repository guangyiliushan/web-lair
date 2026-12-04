import { describe, expect, it } from 'vitest';
import { resolveArticleLayout } from './article-layout';

const headings = 5;

function resolve(width: number, height: number, headingCount = headings) {
	return resolveArticleLayout({ width, height, headingCount });
}

describe('resolveArticleLayout', () => {
	it('mounts nothing on mobile except the inline actions', () => {
		const layout = resolve(390, 844);
		expect(layout.tier).toBe('mobile');
		expect(layout.showSidebar).toBe(false);
		expect(layout.showInlineToc).toBe(false);
		expect(layout.showProgressRail).toBe(false);
		expect(layout.showLeftColumn).toBe(false);
		expect(layout.showSideActions).toBe(false);
		expect(layout.showInlineActions).toBe(true);
	});

	it('keeps a sidebar on tablet portrait 768×1024', () => {
		const layout = resolve(768, 1024);
		expect(layout).toMatchObject({
			tier: 'tablet',
			showSidebar: true,
			showInlineToc: false,
			showProgressRail: false,
			showLeftColumn: false,
			showSideActions: true,
			showInlineActions: false,
			railWidth: 168,
			railGap: 16
		});
	});

	it('keeps a sidebar on tablet landscape 1024×768', () => {
		const layout = resolve(1024, 768);
		expect(layout).toMatchObject({
			tier: 'tablet',
			showSidebar: true,
			showInlineToc: false,
			railWidth: 168
		});
	});

	it('falls back to the inline TOC when the viewport is too short', () => {
		const layout = resolve(1024, 599);
		expect(layout.showSidebar).toBe(false);
		expect(layout.showInlineToc).toBe(true);
		expect(layout.showSideActions).toBe(false);
		expect(layout.showInlineActions).toBe(true);
	});

	it('uses the desktop two-column layout with the edge progress rail', () => {
		const layout = resolve(1280, 800);
		expect(layout).toMatchObject({
			tier: 'desktop',
			showSidebar: true,
			showProgressRail: true,
			showLeftColumn: false,
			showSideActions: true,
			showInlineActions: false,
			railWidth: 200,
			railGap: 32
		});
	});

	it('uses the wide three-column layout with the left progress column', () => {
		const layout = resolve(1920, 1080);
		expect(layout).toMatchObject({
			tier: 'wide',
			showSidebar: true,
			showProgressRail: false,
			showLeftColumn: true,
			showSideActions: true,
			showInlineActions: false,
			railWidth: 200,
			railGap: 32
		});
	});

	it('shows nothing when there are fewer than two headings', () => {
		const layout = resolve(1440, 900, 1);
		expect(layout.showSidebar).toBe(false);
		expect(layout.showInlineToc).toBe(false);
		expect(layout.showSideActions).toBe(false);
		expect(layout.showInlineActions).toBe(true);
	});
});

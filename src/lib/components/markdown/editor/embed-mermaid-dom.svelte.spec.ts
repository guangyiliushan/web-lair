import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import ToolbarTestHost from '../toolbar/ToolbarTestHost.svelte';

// Pin the UI locale: overwriteGetLocale runs in the browser iframe, unlike
// node-side setupFiles. Official escape hatch per paraglidejs.com/strategy.
import { overwriteGetLocale } from '$lib/paraglide/runtime';
overwriteGetLocale(() => 'zh-cn');

describe('embed cards and mermaid in the editor DOM (batch C)', () => {
	it('renders a provider URL as an embed card', async () => {
		await page.viewport(1280, 720);
		await render(ToolbarTestHost, {
			initialMarkdown: '![example-org/example-repo](https://github.com/example-org/example-repo)',
			placeholder: '输入正文...'
		});
		await expect
			.poll(() => document.querySelectorAll('.rich-editor-embed-host').length, { timeout: 15_000 })
			.toBeGreaterThan(0);
		await expect
			.poll(() => document.querySelector('.rich-editor-embed-host')?.textContent ?? '', {
				timeout: 15_000
			})
			.toContain('GitHub');
	});

	it('renders a mermaid fence as a diagram', async () => {
		await page.viewport(1280, 720);
		await render(ToolbarTestHost, {
			initialMarkdown: '```mermaid\nflowchart LR\n\tA --> B\n```',
			placeholder: '输入正文...'
		});
		await expect
			.poll(() => document.querySelectorAll('.rich-editor-mermaid-host .mermaid svg').length, {
				timeout: 20_000
			})
			.toBeGreaterThan(0);
	});

	it('centres the editor diagram the same way the published page does', async () => {
		await page.viewport(1280, 720);
		await render(ToolbarTestHost, {
			initialMarkdown: '```mermaid\nflowchart LR\n\tA --> B\n```',
			placeholder: '输入正文...'
		});
		await expect
			.poll(() => document.querySelector<SVGElement>('.rich-editor-mermaid-host .mermaid > svg'), {
				timeout: 20_000
			})
			.not.toBeNull();
		const mount = document.querySelector<HTMLElement>('.rich-editor-mermaid-host .mermaid')!;
		const mountBox = mount.getBoundingClientRect();
		const svgBox = mount.querySelector(':scope > svg')!.getBoundingClientRect();
		// the container rule (layout.css) is the single centring mechanism for the
		// editor and rendered markdown alike
		expect(svgBox.width).toBeLessThan(mountBox.width);
		expect(
			Math.abs(svgBox.left + svgBox.width / 2 - (mountBox.left + mountBox.width / 2))
		).toBeLessThan(1);
	});
});

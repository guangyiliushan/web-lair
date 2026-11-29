import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount } from 'svelte';
import MarkdownRenderer from '$lib/components/markdown/editor/MarkdownRenderer.svelte';
import { overwriteGetLocale } from '$lib/paraglide/runtime';

overwriteGetLocale(() => 'zh-cn');

// Browser-project spec: the standalone-URL promotion is a pipeline decision
// (remark-link-card), but "→ LinkCard" only becomes true once the enhancement
// layer mounts the component over the placeholder. Both halves are pinned
// here against the real component.

const unmountFns: Array<() => void> = [];

async function mountRenderer(source: string): Promise<HTMLElement> {
	const host = document.createElement('div');
	document.body.appendChild(host);
	const instance = mount(MarkdownRenderer, { target: host, props: { source } });
	// The mounting effect runs onMount; give the microtask queue a beat.
	await new Promise((resolve) => setTimeout(resolve, 0));
	unmountFns.push(() => unmount(instance));
	return host;
}

afterEach(() => {
	while (unmountFns.length > 0) unmountFns.pop()!();
	document.body.innerHTML = '';
});

describe('link card mounting (§3.4 ⑤ tail)', () => {
	it('upgrades a standalone bare https URL to a static card', async () => {
		const host = await mountRenderer('https://example.com/post/1');
		expect(host.querySelector('a.md-link-card')).toBeNull();
		const mountHost = host.querySelector('.link-card-mount');
		expect(mountHost, 'the placeholder anchor must be replaced by the card host').not.toBeNull();
		const link = mountHost!.querySelector('a');
		expect(link?.getAttribute('href')).toBe('https://example.com/post/1');
		expect(link?.getAttribute('rel')).toContain('noopener');
		// Zero-request fallback: the URL stays the title and the host is shown.
		expect(link?.textContent).toContain('https://example.com/post/1');
		expect(link?.textContent).toContain('example.com');
	});

	it('leaves a URL inside running text a plain link', async () => {
		const host = await mountRenderer('看 https://example.com 这个');
		expect(host.querySelector('.link-card-mount')).toBeNull();
		expect(host.querySelector('a[href="https://example.com"]')).not.toBeNull();
	});
});

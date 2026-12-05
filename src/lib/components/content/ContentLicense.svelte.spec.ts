import { mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import ContentLicense from './ContentLicense.svelte';
import type { ContentLicense as LicenseValue } from '$lib/utils/content-license';

overwriteGetLocale(() => 'en');

let instance: ReturnType<typeof mount> | null = null;

afterEach(async () => {
	if (instance) await unmount(instance);
	instance = null;
	document.body.innerHTML = '';
});

async function renderLicense(license: LicenseValue): Promise<HTMLDivElement> {
	const host = document.createElement('div');
	document.body.appendChild(host);
	instance = mount(ContentLicense, { target: host, props: { license } });
	await tick();
	return host;
}

describe('ContentLicense', () => {
	it('renders official CC icons decoratively and links only the canonical deed', async () => {
		const host = await renderLicense({ kind: 'cc', id: 'by-nc-sa' });
		const links = [...host.querySelectorAll('a')];
		expect(links).toHaveLength(1);
		expect(links[0].textContent?.trim()).toBe('CC BY-NC-SA 4.0');
		expect(links[0].getAttribute('href')).toBe(
			'https://creativecommons.org/licenses/by-nc-sa/4.0/'
		);
		expect(links[0].getAttribute('target')).toBe('_blank');
		expect(links[0].getAttribute('rel')).toContain('noopener');

		const uses = [...host.querySelectorAll('use')].map((node) => node.getAttribute('href'));
		expect(uses).toEqual([
			'/cc/cc-icons.svg#cc-logo',
			'/cc/cc-icons.svg#cc-by',
			'/cc/cc-icons.svg#cc-nc',
			'/cc/cc-icons.svg#cc-sa'
		]);
	});

	it('renders CC0 with the official CC and zero icons plus one deed link', async () => {
		const host = await renderLicense({ kind: 'cc0' });
		const links = [...host.querySelectorAll('a')];
		expect(links).toHaveLength(1);
		expect(links[0].textContent?.trim()).toBe('CC0 1.0');
		expect(links[0].getAttribute('href')).toBe(
			'https://creativecommons.org/publicdomain/zero/1.0/'
		);
		expect([...host.querySelectorAll('use')].map((node) => node.getAttribute('href'))).toEqual([
			'/cc/cc-icons.svg#cc-logo',
			'/cc/cc-icons.svg#cc-zero'
		]);
	});

	it('renders SPDX licenses as a single external link without icons', async () => {
		const host = await renderLicense({ kind: 'spdx', id: 'MIT' });
		const links = [...host.querySelectorAll('a')];
		expect(links).toHaveLength(1);
		expect(links[0].textContent?.trim()).toBe('MIT');
		expect(links[0].getAttribute('href')).toBe('https://spdx.org/licenses/MIT.html');
		expect(host.querySelectorAll('svg')).toHaveLength(0);
	});

	it('renders All Rights Reserved as text, never a link', async () => {
		const host = await renderLicense({ kind: 'reserved' });
		expect(host.querySelectorAll('a')).toHaveLength(0);
		expect(host.textContent?.trim()).toBe('All Rights Reserved');
	});
});

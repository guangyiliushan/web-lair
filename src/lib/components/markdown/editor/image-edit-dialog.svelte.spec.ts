import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import ImageEditDialog from './ImageEditDialog.svelte';

overwriteGetLocale(() => 'zh-cn');

describe('ImageEditDialog layout controls', () => {
	it('patches the tail string with a preset float layout', async () => {
		const onSave = vi.fn();
		await render(ImageEditDialog, {
			open: true,
			src: 'x.png',
			alt: 'a',
			title: '',
			tailAttrs: 'width=3000 height=1500',
			onSave
		});
		const layout = (await page.getByLabelText('环绕方式').element()) as HTMLSelectElement;
		layout.value = 'float-right';
		layout.dispatchEvent(new Event('change', { bubbles: true }));
		const width = (await page.getByLabelText('环绕宽度').element()) as HTMLSelectElement;
		expect(width.value).toBe('33%');
		await page.getByRole('button', { name: '保存' }).click();
		expect(onSave).toHaveBeenCalledWith({
			src: 'x.png',
			alt: 'a',
			title: '',
			tailAttrs: 'height=1500 layout=float-right width=33%'
		});
	});
});

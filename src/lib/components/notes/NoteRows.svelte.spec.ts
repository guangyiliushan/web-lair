import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import NoteRows from './NoteRows.svelte';

describe('NoteRows', () => {
	it('omits the cover area for notes without an image and keeps title space consistent', async () => {
		await render(NoteRows, {
			items: [
				{
					slug: 'with-cover',
					title: 'A short title',
					date: 'December 2, 2026',
					excerpt: 'A note with a cover image.',
					image: '/cover.webp',
					locked: false
				},
				{
					slug: 'without-cover',
					title: 'A longer title for the no-cover test note',
					date: 'December 1, 2026',
					excerpt: 'A note without a cover image.',
					image: null,
					locked: true
				}
			]
		});

		expect(document.querySelector('ul')?.classList.contains('flex-col')).toBe(true);

		const links = [...document.querySelectorAll('ul > li > a')];
		expect(links).toHaveLength(2);

		const coverSlots = links.map((link) => link.querySelector('[data-slot="note-cover"]'));
		expect(coverSlots[0]).not.toBeNull();
		expect(coverSlots[1]).toBeNull();
		expect(coverSlots[0]?.querySelector('img')?.getAttribute('src')).toBe('/cover.webp');

		const titleSlots = links.map((link) => link.querySelector('[data-slot="card-title"]'));
		expect(titleSlots.every(Boolean)).toBe(true);
		for (const titleSlot of titleSlots) {
			expect(titleSlot?.classList.contains('min-h-12')).toBe(true);
			expect(titleSlot?.classList.contains('line-clamp-2')).toBe(true);
		}
	});
});

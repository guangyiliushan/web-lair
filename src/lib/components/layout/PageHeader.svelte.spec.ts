import { afterEach, describe, expect, it } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'vitest-browser-svelte';
import PageHeader from './PageHeader.svelte';

const meta = createRawSnippet(() => ({
	render: () => '<span data-testid="meta">12 entries</span>'
}));

const controls = createRawSnippet(() => ({
	render: () => '<nav data-testid="controls">filters</nav>'
}));

describe('PageHeader', () => {
	afterEach(() => {
		document.body.innerHTML = '';
	});

	it('renders the title as the page h1 and keeps an empty rhythm without optional slots', async () => {
		await render(PageHeader, { title: 'Quotes' });

		const heading = document.querySelector('h1');
		expect(heading?.textContent).toBe('Quotes');
		expect(heading?.closest('header')).not.toBeNull();
		// The short rule is the anchor between the title and the list below it.
		expect(document.querySelector('header .h-px')).not.toBeNull();
		expect(document.querySelector('header p')).toBeNull();
		expect(document.querySelectorAll('header nav')).toHaveLength(0);
	});

	it('keeps meta on the title row and controls below the divider', async () => {
		await render(PageHeader, {
			title: 'Timeline',
			description: 'Everything, newest first.',
			meta,
			controls
		});

		const heading = document.querySelector('h1')!;
		const metaSlot = document.querySelector('[data-testid="meta"]')!;
		const divider = document.querySelector('header .h-px')!;
		const controlSlot = document.querySelector('[data-testid="controls"]')!;

		// The meta slot shares the title's flex row, so a count or badge sits on
		// the title baseline instead of pushing the heading off the column.
		const titleRow = heading.parentElement!;
		expect(titleRow.className).toContain('flex');
		expect(metaSlot.parentElement?.parentElement).toBe(titleRow);
		expect(
			divider.compareDocumentPosition(controlSlot) & Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();
		expect(document.querySelector('header p')?.textContent).toBe('Everything, newest first.');
	});
});

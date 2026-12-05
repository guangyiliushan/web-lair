import { describe, expect, it } from 'vitest';
import {
	DEFAULT_LAYOUT_WIDTH,
	IMAGE_LAYOUT_WIDTHS,
	isPercentImageWidth,
	parseImageTail,
	patchImageTail
} from './tail-attrs';

describe('parseImageTail layout keys', () => {
	it('parses layout and a preset percent width', () => {
		const tail = parseImageTail('layout=float-right width=33%');
		expect(tail.layout).toBe('float-right');
		expect(tail.width).toBe('33%');
		expect(tail.rejected).toEqual([]);
	});

	it('keeps pixel widths valid and rejects out-of-set percentages and layouts', () => {
		expect(parseImageTail('width=480 height=320').width).toBe('480');
		const tail = parseImageTail('width=27% layout=center');
		expect(tail.width).toBeUndefined();
		expect(tail.layout).toBeUndefined();
		expect(tail.rejected).toEqual(['width=27%', 'layout=center']);
	});

	it('exposes the closed width set', () => {
		expect(IMAGE_LAYOUT_WIDTHS).toEqual(['25%', '33%', '50%', '66%', '75%']);
		expect(DEFAULT_LAYOUT_WIDTH).toBe('33%');
		expect(isPercentImageWidth('33%')).toBe(true);
		expect(isPercentImageWidth('480')).toBe(false);
	});
});

describe('patchImageTail', () => {
	it('replaces a pixel width with the layout width and keeps other tokens', () => {
		expect(patchImageTail('width=3000 height=1500', { layout: 'float-right', width: '33%' })).toBe(
			'height=1500 layout=float-right width=33%'
		);
	});

	it('keeps unknown tokens byte-for-byte', () => {
		expect(patchImageTail('bogus=1 width=3000', { layout: 'float-left' })).toBe(
			'bogus=1 layout=float-left width=33%'
		);
	});

	it('removing the layout drops the percent width but keeps a pixel width', () => {
		expect(patchImageTail('layout=float-right width=33%', { layout: 'none' })).toBe('');
		expect(patchImageTail('height=320 width=480', { layout: 'none' })).toBe('height=320 width=480');
	});
});

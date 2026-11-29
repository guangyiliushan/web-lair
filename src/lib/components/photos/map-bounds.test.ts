import { describe, expect, it } from 'vitest';
import { mapCamera } from './map-bounds';

/** Camera rules: empty / single / normal box / date-line crossing. */
describe('mapCamera', () => {
	it('frames the world for an empty set', () => {
		expect(mapCamera([])).toEqual({ bounds: undefined, center: [0, 20], zoom: 1 });
	});

	it('centers on a single point at zoom 10 with no bounds', () => {
		const camera = mapCamera([{ longitude: 12.5, latitude: -3.25 }]);
		expect(camera).toEqual({ bounds: undefined, center: [12.5, -3.25], zoom: 10 });
	});

	it('fits a normal two-point box and its midpoint', () => {
		const camera = mapCamera([
			{ longitude: 10, latitude: 20 },
			{ longitude: 12, latitude: 30 }
		]);
		expect(camera.bounds).toEqual([
			[10, 20],
			[12, 30]
		]);
		expect(camera.center).toEqual([11, 25]);
		expect(camera.zoom).toBe(1);
	});

	it('keeps an exactly 180-degree span on the bounds branch', () => {
		const camera = mapCamera([
			{ longitude: 0, latitude: 0 },
			{ longitude: 180, latitude: 10 }
		]);
		expect(camera.bounds).toEqual([
			[0, 0],
			[180, 10]
		]);
		expect(camera.center).toEqual([90, 5]);
		expect(camera.zoom).toBe(1);
	});

	it('uses center+zoom for 170 and -170, the minimal 20-degree arc', () => {
		const camera = mapCamera([
			{ longitude: 170, latitude: 0 },
			{ longitude: -170, latitude: 10 }
		]);
		expect(camera.bounds).toBeUndefined();
		expect(camera.center[0]).toBe(180);
		expect(camera.center[1]).toBe(5);
		expect(camera.zoom).toBeCloseTo(Math.log2(720 / 20));
	});

	it('uses center+zoom for -179 and 179, a 2-degree arc', () => {
		const camera = mapCamera([
			{ longitude: -179, latitude: 0 },
			{ longitude: 179, latitude: 0 }
		]);
		expect(camera.bounds).toBeUndefined();
		expect(camera.center[0]).toBe(180);
		expect(camera.zoom).toBeCloseTo(Math.log2(720 / 2));
	});

	it('shifts a three-point crossing set onto its minimal arc', () => {
		const camera = mapCamera([
			{ longitude: 175, latitude: -5 },
			{ longitude: 178, latitude: 5 },
			{ longitude: -177, latitude: 0 }
		]);
		expect(camera.bounds).toBeUndefined();
		expect(camera.center[0]).toBe(179);
		expect(camera.center[1]).toBe(0);
		expect(camera.zoom).toBeCloseTo(Math.log2(720 / 8));
	});
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	classifyGenerator,
	detectAiOrigin,
	detectAiOriginFromMetadata,
	isAiDigitalSourceType
} from './ai-origin';

function fixture(name: string): Uint8Array {
	return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
}

describe('AI origin metadata', () => {
	it('recognises the IPTC generative value and keeps the raw declaration', async () => {
		const origin = await detectAiOrigin(fixture('ai-iptc.jpg'));

		expect(origin).toMatchObject({
			standard: 'iptc',
			confidence: 'declared'
		});
		expect(origin?.value).toContain('trainedAlgorithmicMedia');
		expect(origin?.detectedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
	});

	it('recognises a generator in EXIF Software', async () => {
		const origin = await detectAiOrigin(fixture('ai-generator.jpg'));

		expect(origin).toMatchObject({
			standard: 'generator',
			value: 'Midjourney',
			generator: 'Midjourney',
			confidence: 'declared'
		});
	});

	it('leaves an ordinary image unmarked', async () => {
		await expect(detectAiOrigin(fixture('plain.jpg'))).resolves.toBeNull();
	});

	it('fails closed on malformed or empty bytes', async () => {
		await expect(detectAiOrigin(Uint8Array.from([0xff, 0xd8]))).resolves.toBeNull();
		await expect(detectAiOrigin(new Uint8Array())).resolves.toBeNull();
	});

	it('accepts composite trained media and rejects generic algorithmic media', () => {
		const composite =
			'http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia';
		const generic = 'http://cv.iptc.org/newscodes/digitalsourcetype/algorithmicMedia';

		expect(isAiDigitalSourceType(composite)).toBe(true);
		expect(isAiDigitalSourceType(generic)).toBe(false);
		expect(
			detectAiOriginFromMetadata({ DigitalSourceType: composite }, new Date('2026-11-27T00:00:00Z'))
		).toMatchObject({
			standard: 'iptc',
			value: composite,
			detectedAt: '2026-11-27T00:00:00.000Z'
		});
		expect(detectAiOriginFromMetadata({ DigitalSourceType: generic })).toBeNull();
	});

	it('does not treat ordinary editing software as a generator', () => {
		expect(classifyGenerator('Adobe Photoshop 25.0 (Windows)')).toBeNull();
		expect(classifyGenerator('GIMP 2.10')).toBeNull();
		expect(classifyGenerator('DALL·E 3')).toBe('DALL·E 3');
		expect(classifyGenerator('Stable Diffusion XL')).toBe('Stable Diffusion XL');
	});

	it('drops NUL bytes from metadata before it reaches jsonb', () => {
		const origin = detectAiOriginFromMetadata({ Software: 'Midjourney\u0000' });

		expect(origin).toMatchObject({ standard: 'generator', value: 'Midjourney' });
		expect(JSON.stringify(origin)).not.toContain('\u0000');
	});
});

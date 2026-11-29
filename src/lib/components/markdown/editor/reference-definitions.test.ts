import { describe, expect, it } from 'vitest';
import { resolveReferenceUsages, splitReferenceDefinitions } from './reference-definitions';

describe('reference definitions', () => {
	it('resolves link and image references and keeps definitions out of the body', () => {
		const parsed = splitReferenceDefinitions(
			'[ref]: https://example.com "Title"\n[img]: /a.png "Image"\n\n[link][ref] ![alt][img]\n'
		);
		expect(parsed.body).not.toContain('[ref]:');
		expect(parsed.body).not.toContain('[img]:');
		expect(resolveReferenceUsages(parsed.body, parsed.byLabel)).toContain(
			'[link](https://example.com "Title")'
		);
		expect(resolveReferenceUsages(parsed.body, parsed.byLabel)).toContain('![alt](/a.png "Image")');
	});

	it('does not consume footnote definitions as link references', () => {
		const parsed = splitReferenceDefinitions('[^note]: footnote body\n');
		expect(parsed.body).toContain('[^note]: footnote body');
		expect(parsed.definitions).toBe('');
	});
});

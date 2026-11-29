import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mountEditorFixture, readSaved } from './editor-spec-helpers';

// PASTE_COMMAND interception contract: plain-text Markdown becomes real
// editor nodes; prose, rich HTML and file pastes keep the native Lexical
// handlers (HTML table importDOM included).

const KEY = 'ab/ab' + 'a'.repeat(62) + '.png';

function okJson(body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { 'content-type': 'application/json' }
	});
}

function uploadBody(overrides: Record<string, unknown> = {}) {
	return {
		id: 'f-1',
		objectKey: KEY,
		url: `/i/${KEY}@preview`,
		fullUrl: `/i/${KEY}@full`,
		width: 800,
		height: 600,
		mimeType: 'image/png',
		byteSize: 3,
		deduplicated: false,
		...overrides
	};
}

function editorRoot(container: Element): HTMLElement {
	const root = container.querySelector<HTMLElement>('[data-lexical-editor="true"]');
	expect(root).not.toBeNull();
	return root!;
}

function dispatchPaste(root: HTMLElement, dataTransfer: DataTransfer): ClipboardEvent {
	let event: ClipboardEvent;
	try {
		event = new ClipboardEvent('paste', {
			bubbles: true,
			cancelable: true,
			clipboardData: dataTransfer
		});
	} catch {
		event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
	}
	if (!event.clipboardData) Object.defineProperty(event, 'clipboardData', { value: dataTransfer });
	root.dispatchEvent(event);
	return event;
}

function pasteText(root: HTMLElement, plain: string, html?: string): ClipboardEvent {
	const dataTransfer = new DataTransfer();
	dataTransfer.setData('text/plain', plain);
	if (html !== undefined) dataTransfer.setData('text/html', html);
	return dispatchPaste(root, dataTransfer);
}

function pasteFiles(root: HTMLElement, files: File[]): ClipboardEvent {
	const dataTransfer = new DataTransfer();
	for (const file of files) dataTransfer.items.add(file);
	return dispatchPaste(root, dataTransfer);
}

function posted(fetchMock: ReturnType<typeof vi.fn>): unknown[][] {
	return fetchMock.mock.calls.filter(
		(call) => (call[1] as RequestInit | undefined)?.method === 'POST'
	);
}

beforeEach(() => {
	vi.unstubAllGlobals();
});

describe('plain-text Markdown paste', () => {
	it('converts a Markdown block into heading, bold and list nodes', async () => {
		const { screen } = await mountEditorFixture('');
		const root = editorRoot(screen.container);
		pasteText(root, '# 标题\n\n**粗体** 与\n\n- 项一\n- 项二');

		await expect
			.poll(
				() => ({
					h1: root.querySelector('h1')?.textContent ?? '',
					strong: root.querySelector('strong')?.textContent ?? '',
					items: [...root.querySelectorAll('li')].map((li) => li.textContent)
				}),
				{ timeout: 15_000 }
			)
			.toEqual({ h1: '标题', strong: '粗体', items: ['项一', '项二'] });

		expect(root.textContent ?? '').not.toContain('# 标题');
		expect(root.textContent ?? '').not.toContain('**');
	});

	it('leaves ordinary prose to the native plain-text path', async () => {
		const { screen } = await mountEditorFixture('');
		const root = editorRoot(screen.container);
		pasteText(root, '今天天气很好，我们出去散步。');

		await expect
			.poll(() => root.textContent ?? '', { timeout: 15_000 })
			.toContain('今天天气很好，我们出去散步。');
		expect(root.querySelector('h1, h2, h3, strong, li, blockquote, table')).toBeNull();
		expect(readSaved(screen.container)).toContain('今天天气很好');
	});

	it('does not intercept rich HTML (no duplicate insertion)', async () => {
		const { screen } = await mountEditorFixture('');
		const root = editorRoot(screen.container);
		pasteText(root, '# Markdown 标题\n\n**粗体**', '<p>原生<strong>富文本</strong></p>');

		await expect.poll(() => root.textContent ?? '', { timeout: 15_000 }).toContain('原生富文本');

		// The Markdown source must not have been converted (our handler bailed),
		// and the HTML text must appear exactly once.
		expect(root.querySelector('h1')).toBeNull();
		expect((root.textContent ?? '').match(/原生/g) ?? []).toHaveLength(1);
		expect(root.querySelector('strong')?.textContent).toBe('富文本');
	});

	it('keeps the native importDOM path for pasted HTML tables', async () => {
		const { screen } = await mountEditorFixture('');
		const root = editorRoot(screen.container);
		pasteText(
			root,
			'A | B\n--- | ---\n1 | 2',
			'<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>'
		);

		await expect.poll(() => root.querySelectorAll('table').length, { timeout: 15_000 }).toBe(1);
		expect(root.querySelector('table')?.textContent).toContain('A');
		expect(root.querySelector('table')?.textContent).toContain('2');
	});

	it('leaves file pastes to the upload pipeline', async () => {
		const fetchMock = vi.fn(async () => okJson(uploadBody()));
		vi.stubGlobal('fetch', fetchMock);
		const { screen } = await mountEditorFixture('');
		const root = editorRoot(screen.container);
		pasteFiles(root, [new File(['x'], 'pic.png', { type: 'image/png' })]);

		await expect.poll(() => posted(fetchMock).length, { timeout: 15_000 }).toBe(1);
		expect(root.querySelector('h1')).toBeNull();
	});

	it('keeps Markdown literal when the caret is inside a code block', async () => {
		const { screen } = await mountEditorFixture('```\nconst a = 1;\n```');
		const root = editorRoot(screen.container);
		const code = root.querySelector('code');
		expect(code).not.toBeNull();

		// Put the caret inside the code text and wait until Lexical has synced
		// the DOM selection there before pasting.
		(code as HTMLElement).click();
		await expect
			.poll(
				() => {
					const selection = window.getSelection();
					const anchor = selection?.anchorNode ?? null;
					return anchor !== null && (code as Node).contains(anchor);
				},
				{ timeout: 5_000 }
			)
			.toBe(true);

		pasteText(root, '# 不是标题\n\n**也不是粗体**');

		await expect
			.poll(() => (code as HTMLElement).textContent ?? '', { timeout: 15_000 })
			.toContain('# 不是标题');
		expect(root.querySelector('h1')).toBeNull();
		expect(root.querySelector('strong')).toBeNull();
		expect(readSaved(screen.container)).toContain('# 不是标题');
	});
});

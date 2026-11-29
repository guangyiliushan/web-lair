import { describe, expect, it } from 'vitest';
import {
	$getRoot,
	$isElementNode,
	createEditor,
	type LexicalEditor,
	type LexicalNode
} from 'lexical';
import { $convertFromMarkdownString, $convertToMarkdownString } from '@lexical/markdown';
import { EDITOR_NODES } from './editor-nodes';
import {
	EDITOR_TRANSFORMERS,
	normalizeMarkdownForImport,
	repairLegacyEscapedCodeFences
} from './markdown-transformers';
import { $isImageNode, type ImageNode } from '$lib/components/markdown/image/image-node';
import { $isFootnoteDefinitionNode } from '$lib/components/markdown/footnote/footnote-definition-node';
import { $isTableNode } from '@lexical/table';
import { $isTabsNode } from '$lib/components/markdown/tabs/tabs-node';
import { $isRawHtmlNode } from '$lib/components/markdown/editor/raw-html-node';
import {
	getCodeBlockInfo,
	updateCodeBlockInfo
} from '$lib/components/markdown/editor/code-block-edit';

function importMarkdown(markdown: string): LexicalEditor {
	const editor = createEditor({
		namespace: `wysiwyg-transformers-${Math.random().toString(36).slice(2)}`,
		nodes: EDITOR_NODES,
		onError: (error: Error) => {
			throw error;
		}
	});
	editor.update(
		() => {
			$convertFromMarkdownString(normalizeMarkdownForImport(markdown), EDITOR_TRANSFORMERS);
		},
		{ discrete: true }
	);
	return editor;
}

describe('Lexical-native WYSIWYG transformers', () => {
	it('normalizes setext headings and indented code before Lexical import', () => {
		const markdown = normalizeMarkdownForImport('Setext\n=======\n\n    indented\n    code\n');
		expect(markdown).toContain('# Setext');
		expect(markdown).toContain('```\nindented\ncode\n```');
	});

	it('imports tilde fenced code as a CodeNode with its language', () => {
		const editor = importMarkdown('~~~python\ndef greet():\n  pass\n~~~\n');
		editor.getEditorState().read(() => {
			const code = $getRoot()
				.getChildren()
				.find((node) => node.getType() === 'code');
			expect(code).toBeDefined();
			expect(code?.getTextContent()).toContain('def greet()');
			expect((code as { getLanguage?: () => string }).getLanguage?.()).toBe('python');
		});
	});

	it('imports tilde fenced code after earlier fenced blocks', () => {
		const editor = importMarkdown(
			'## 1.1 无语言\n\n```\nplain text\nno language\n```\n\n## 1.3 波浪号围栏\n\n~~~python\ndef greet(name: str) -> str:\n    return name\n~~~\n'
		);
		editor.getEditorState().read(() => {
			const codes = $getRoot()
				.getChildren()
				.filter((node) => node.getType() === 'code');
			expect(codes).toHaveLength(2);
			expect(codes[1]?.getTextContent()).toContain('def greet');
			expect((codes[1] as { getLanguage?: () => string }).getLanguage?.()).toBe('python');
		});
	});

	it('repairs tilde fences escaped by older editor drafts', () => {
		const repaired = repairLegacyEscapedCodeFences(
			'text \\~ tilde\n\\~\\~\\~python\nprint(1)\n\\~\\~\\~\n'
		);
		expect(repaired).toContain('~~~python');
		expect(repaired).toContain('text \\~ tilde');
		const editor = importMarkdown(repaired);
		editor.getEditorState().read(() => {
			const code = $getRoot()
				.getChildren()
				.find((node) => node.getType() === 'code');
			expect(code?.getTextContent()).toContain('print(1)');
		});
	});

	it('imports a footnote definition as an editable definition node', () => {
		const editor = importMarkdown('[^note]: first line\n    continuation\n');
		editor.getEditorState().read(() => {
			const node = $getRoot().getChildren().find($isFootnoteDefinitionNode);
			expect(node).toBeDefined();
			expect(node?.getLabel()).toBe('note');
			expect(node?.getTextContent()).toContain('continuation');
		});
	});

	it('imports whitelisted inline HTML into editable inline nodes', () => {
		const editor = importMarkdown('<kbd>Ctrl</kbd> <abbr title="HyperText">HTML</abbr>\n');
		editor.getEditorState().read(() => {
			const root = $getRoot();
			const hasKbd = root.getAllTextNodes().some((node) => node.getType() === 'inline-html');
			expect(hasKbd).toBe(true);
			expect(root.getTextContent()).toContain('Ctrl');
			expect(root.getTextContent()).toContain('HTML');
		});
	});

	it('imports inline images with a title as inline ImageNode values', () => {
		const editor = importMarkdown('before ![alt](/a.png "title") after\n');
		editor.getEditorState().read(() => {
			let image: ImageNode | undefined;
			const visit = (node: LexicalNode) => {
				if ($isImageNode(node)) image = node;
				if ($isElementNode(node)) for (const child of node.getChildren()) visit(child);
			};
			visit($getRoot());
			expect(image).toBeDefined();
			expect(image?.isInline()).toBe(true);
			expect(image?.__title).toBe('title');
		});
	});

	it('keeps raw HTML blocks source-editable and round-trips them', () => {
		const markdown = '<div class="raw">keep me</div>\n\n<script>window.x = 1;</script>\n';
		const editor = importMarkdown(markdown);
		editor.getEditorState().read(() => {
			const raw = $getRoot().getChildren().filter($isRawHtmlNode);
			expect(raw).toHaveLength(2);
			expect(raw[0]?.getHtml()).toContain('keep me');
			expect(raw[1]?.getHtml()).toContain('window.x');
			const exported = $convertToMarkdownString(EDITOR_TRANSFORMERS);
			expect(exported).toContain('<div class="raw">keep me</div>');
			expect(exported).toContain('<script>window.x = 1;</script>');
		});
	});

	it('keeps standalone span/anchor HTML as raw blocks but inline kbd structured', () => {
		const editor = importMarkdown('<span style="color:red">raw span</span>\n\n<kbd>Ctrl</kbd>\n');
		editor.getEditorState().read(() => {
			const raw = $getRoot().getChildren().filter($isRawHtmlNode);
			expect(raw).toHaveLength(1);
			expect(raw[0]?.getHtml()).toContain('raw span');
			expect(
				$getRoot()
					.getAllTextNodes()
					.some((node) => node.getType() === 'inline-html')
			).toBe(true);
		});
	});

	it('reads and updates code language and info-string metadata', () => {
		const editor = importMarkdown('```ts {title="核心逻辑"}\nconst a = 1;\n```\n');
		let key = '';
		editor.getEditorState().read(() => {
			key = $getRoot().getFirstChild()?.getKey() ?? '';
		});
		expect(getCodeBlockInfo(editor, key)).toMatchObject({
			language: 'ts',
			meta: '{title="核心逻辑"}'
		});
		updateCodeBlockInfo(editor, key, 'python', '{title="更新" collapsed=2}');
		let updatedKey = '';
		editor.getEditorState().read(() => {
			updatedKey = $getRoot().getFirstChild()?.getKey() ?? '';
		});
		expect(getCodeBlockInfo(editor, updatedKey)).toMatchObject({
			language: 'python',
			meta: '{title="更新" collapsed=2}',
			code: 'const a = 1;'
		});
	});

	it('imports a GFM table without outer pipes', () => {
		const editor = importMarkdown('a | b\n--- | ---\n1 | 2\n');
		editor.getEditorState().read(() => {
			expect($getRoot().getChildren().some($isTableNode)).toBe(true);
		});
	});

	it('imports nested tabs with arbitrary colon depth', () => {
		const editor = importMarkdown(':::::tabs\n::::tab{label="A"}\ncontent\n::::\n:::::\n');
		editor.getEditorState().read(() => {
			const tabs = $getRoot().getChildren().find($isTabsNode);
			expect(tabs).toBeDefined();
			expect(tabs?.getDepth()).toBe(5);
		});
	});
});

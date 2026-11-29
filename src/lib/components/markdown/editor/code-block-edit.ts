import { $getNodeByKey, type LexicalEditor, type LexicalNode } from 'lexical';
import { $isCodeNode } from '@lexical/code';
import { $generateNodesFromMarkdownString } from '@lexical/markdown';
import { EDITOR_TRANSFORMERS } from '$lib/components/markdown/editor/markdown-transformers';

export const CODE_EDIT_EVENT = 'lexical-code-edit';
export interface CodeEditEventDetail {
	key: string;
}

export interface CodeBlockInfo {
	language: string;
	meta: string;
	code: string;
}

export function getCodeBlockInfo(editor: LexicalEditor, key: string): CodeBlockInfo | null {
	let info: CodeBlockInfo | null = null;
	editor.getEditorState().read(() => {
		const node = $getNodeByKey(key);
		if (!$isCodeNode(node)) return;
		const json = node.exportJSON() as unknown as {
			$?: { mdCodeMeta?: string };
		};
		info = {
			language: node.getLanguage() ?? '',
			meta: json.$?.mdCodeMeta ?? '',
			code: node.getTextContent()
		};
	});
	return info;
}

/**
 * Replace a code node through a freshly generated Markdown fence. The core
 * Markdown CODE transformer stores the info-string tail in node state, so this
 * is the only supported way to change `title` / `collapsed` / `linenos`
 * without replacing Lexical's code node.
 */
export function updateCodeBlockInfo(
	editor: LexicalEditor,
	key: string,
	language: string,
	meta: string
): void {
	editor.update(
		() => {
			const node = $getNodeByKey(key);
			if (!$isCodeNode(node)) return;
			const longestRun = Math.max(
				0,
				...Array.from(node.getTextContent().matchAll(/`+/g), (match) => match[0].length)
			);
			const fence = '`'.repeat(Math.max(3, longestRun + 1));
			const info = [language.trim(), meta.trim()].filter(Boolean).join(' ');
			const markdown = `${fence}${info}\n${node.getTextContent()}\n${fence}`;
			const replacement = $generateNodesFromMarkdownString(markdown, EDITOR_TRANSFORMERS);
			if (replacement.length === 0) return;
			let anchor: LexicalNode = node;
			for (const next of replacement) {
				anchor.insertAfter(next);
				anchor = next;
			}
			node.remove();
		},
		{ discrete: true }
	);
}

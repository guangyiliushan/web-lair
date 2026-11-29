/**
 * Unified exports of the Markdown component module.
 *
 * @module markdown
 * @description Markdown component layer built on a Unified (remark/rehype) render
 * pipeline plus a Lexical editor.
 */

export { MarkdownEditor, MarkdownRenderer } from '$lib/components/markdown/editor';
export {
	EditorToolbar,
	FloatingFormatToolbar,
	BlockHandleToolbar,
	EditorDebugDialog
} from '$lib/components/markdown/toolbar';

export {
	renderMarkdownToHtmlSync,
	renderMarkdownDocumentSync,
	clearRendererCache,
	buildSanitizeSchema
} from '$lib/components/markdown/editor/markdown-config';

export { default as LinkCard } from '$lib/components/markdown/link-card/LinkCard.svelte';
export { parseFrontMatter, stripFrontMatter } from '$lib/components/markdown/frontmatter';
export type {
	FrontMatterResult,
	FrontMatterError,
	FrontMatterNotice,
	FrontMatterSyntax,
	FrontMatterValue
} from '$lib/components/markdown/frontmatter';

export type {
	MarkdownFeatureFlags,
	MarkdownRenderOptions,
	MarkdownEditorProps,
	MarkdownEditorChangeDetail,
	MarkdownRendererProps
} from '$lib/components/markdown/editor/markdown-config';

export {
	$createAlertNode,
	$isAlertNode,
	insertAlert
} from '$lib/components/markdown/editor/lexical-helpers';
export type { AlertType } from '$lib/components/markdown/alert/alert-types';
export type { SerializedAlertNode } from '$lib/components/markdown/alert/alert-node';

// Server-side rendering (only available in a server context)
// Note: do not re-export src/lib/server/markdown.ts here; callers import
// '$lib/server/markdown' directly to keep the server-only boundary.

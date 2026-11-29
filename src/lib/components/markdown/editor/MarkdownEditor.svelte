<script lang="ts">
	import { cn } from '$lib/utils';
	import { m } from '$lib/paraglide/messages';
	import { mount, unmount, untrack } from 'svelte';
	import type { LexicalEditor } from 'lexical';
	import {
		applyCodeHighlightTheme,
		getLexicalNodeByKey,
		lexicalEditor
	} from '$lib/components/markdown/editor/lexical-action';
	import { themeStore } from '$lib/stores/theme.svelte';
	import { parseFrontMatter } from '$lib/components/markdown/frontmatter';
	import {
		joinReferenceDefinitions,
		resolveReferenceUsages,
		splitReferenceDefinitions
	} from '$lib/components/markdown/editor/reference-definitions';
	import type {
		MarkdownEditorProps,
		MarkdownEditorChangeDetail
	} from '$lib/components/markdown/editor/markdown-config';
	import EditorToolbar from '$lib/components/markdown/toolbar/EditorToolbar.svelte';
	import FloatingFormatToolbar from '$lib/components/markdown/toolbar/FloatingFormatToolbar.svelte';
	import BlockHandleToolbar from '$lib/components/markdown/toolbar/BlockHandleToolbar.svelte';
	import TableCellMenu from '$lib/components/markdown/toolbar/TableCellMenu.svelte';
	import LinkHoverEditor from '$lib/components/markdown/toolbar/LinkHoverEditor.svelte';
	import { uploadErrorCopy } from '$lib/components/markdown/editor/upload-feedback';
	import type { EditorUploadStatus } from '$lib/components/markdown/editor/upload-plugin';

	// Global styles for the Lexical editor (PostCSS processes the @apply / Tailwind directives)
	import '$lib/components/markdown/editor/lexical-editor.css';

	import { $convertToMarkdownString as convertToMarkdown } from '@lexical/markdown';
	import {
		EDITOR_TRANSFORMERS,
		repairLegacyEscapedCodeFences
	} from '$lib/components/markdown/editor/markdown-transformers';
	import { getMathNodeInfo, updateMathNode } from '$lib/components/markdown/editor/lexical-helpers';
	import MathEditDialog from '$lib/components/markdown/toolbar/MathEditDialog.svelte';
	import {
		MATH_EDIT_EVENT,
		type MathEditEventDetail
	} from '$lib/components/markdown/math/math-render';
	import MermaidEditDialog from '$lib/components/markdown/editor/MermaidEditDialog.svelte';
	import {
		MERMAID_EDIT_EVENT,
		$isMermaidNode as isMermaidNode,
		type MermaidEditEventDetail
	} from '$lib/components/markdown/editor/mermaid-block-node';
	import RawHtmlEditDialog from '$lib/components/markdown/editor/RawHtmlEditDialog.svelte';
	import {
		RAW_HTML_EDIT_EVENT,
		$isRawHtmlNode as isRawHtmlNode,
		type RawHtmlEditEventDetail
	} from '$lib/components/markdown/editor/raw-html-node';
	import ImageEditDialog from '$lib/components/markdown/editor/ImageEditDialog.svelte';
	import {
		IMAGE_EDIT_EVENT,
		$isImageNode as isImageNode,
		type ImageEditEventDetail
	} from '$lib/components/markdown/image/image-node';
	import CodeBlockEditDialog from '$lib/components/markdown/editor/CodeBlockEditDialog.svelte';
	import {
		CODE_EDIT_EVENT,
		getCodeBlockInfo,
		updateCodeBlockInfo,
		type CodeEditEventDetail
	} from '$lib/components/markdown/editor/code-block-edit';

	let {
		initialMarkdown,
		editable = true,
		placeholder = m.editor_placeholder_default(),
		theme = 'default',
		autofocus = false,
		showToolbar = true,
		stickyToolbar = false,
		stickyOffset = 'top-14',
		borderless = false,
		class: className,
		onChange,
		onBlur,
		onFocus
	}: MarkdownEditorProps & {
		onChange?: (detail: MarkdownEditorChangeDetail) => void;
		onBlur?: () => void;
		onFocus?: () => void;
		stickyToolbar?: boolean;
		/**
		 * Sticky `top` class for the toolbar. Pages that stack their own sticky
		 * bars above the editor pass a larger offset so the toolbar lands under
		 * them instead of underneath.
		 */
		stickyOffset?: string;
		borderless?: boolean;
	} = $props();

	let editor: LexicalEditor | null = $state(null);
	let codeMode = $state(false);
	let codeModeText = $state('');
	/** Code-mode edits handed to the rebuilt editor after leaving code mode. */
	let pendingMarkdown = $state<string | null>(null);

	// Front matter is document metadata, not body content. Keep it out of the
	// Lexical tree (otherwise its `#` comments become headings) while retaining
	// the exact source around the body for save/round-trip.
	const initialDocument = splitFrontMatter(
		repairLegacyEscapedCodeFences(untrack(() => initialMarkdown ?? ''))
	);
	const initialReferences = splitReferenceDefinitions(initialDocument.body);
	let frontMatterPrefix = $state(initialDocument.prefix);
	let referenceDefinitions = $state(initialReferences.definitions);
	const initialBody = resolveReferenceUsages(initialReferences.body, initialReferences.byLabel);
	codeModeText = initialBody;

	function splitFrontMatter(markdown: string): { prefix: string; body: string } {
		const parsed = parseFrontMatter(markdown);
		if (!parsed.present) return { prefix: '', body: markdown };
		return {
			prefix: markdown.slice(0, markdown.length - parsed.body.length),
			body: parsed.body
		};
	}
	/** Paste/drop upload status from the editor pipeline. */
	let uploadStatus = $state<EditorUploadStatus>({ uploading: 0, lastErrorCode: null });

	// ?�?� Code-mode line-number gutter ?�?�
	const lineNumbers = $derived(
		Array.from({ length: codeModeText.split('\n').length }, (_, i) => i + 1)
	);
	// Auto-grow with content so the page is the only scroll container
	// (leading-6 = 24px per line + py-3 = 24px + 2px slack, floor at 192px).
	const codeHeight = $derived(Math.max(192, lineNumbers.length * 24 + 26));

	function handleEditorReady(e: LexicalEditor) {
		editor = e;
		pendingMarkdown = null;
	}

	// @lexical/code-shiki bakes token colors at transform time. Re-apply the
	// matching Shiki theme when the admin switches light/dark.
	$effect(() => {
		const mode = themeStore.resolved;
		if (editor) applyCodeHighlightTheme(editor, mode);
	});

	// ?�?� Block Handle Toolbar: portal to document.body ?�?�
	let blockHandleApp: ReturnType<typeof mount> | null = null;

	$effect(() => {
		// Mount the block handle when the editor is ready and editable
		if (editor && editable) {
			blockHandleApp = mount(BlockHandleToolbar, {
				target: document.body,
				props: { editor: editor as LexicalEditor }
			});
		}

		return () => {
			if (blockHandleApp) {
				unmount(blockHandleApp);
				blockHandleApp = null;
			}
		};
	});

	function handleChange(detail: {
		editorStateJson: string;
		markdown: string;
		plainText: string;
		isEmpty: boolean;
	}) {
		// The Lexical instance is unmounted in code mode, so this cannot fire
		// mid-edit there - but guard anyway: the textarea owns `codeModeText`
		// while it is on screen and a late update must never clobber it.
		if (!codeMode) codeModeText = detail.markdown;
		onChange?.({
			...detail,
			markdown: frontMatterPrefix + joinReferenceDefinitions(detail.markdown, referenceDefinitions)
		});
	}

	// Code mode ??rich text: sync the edited markdown back into Lexical
	function toggleCodeMode() {
		if (!codeMode) {
			// Entering code mode: export the markdown from Lexical (preserves heading/list/Tag/Alert
			// formatting)
			editor?.getEditorState().read(() => {
				codeModeText = convertToMarkdown(EDITOR_TRANSFORMERS);
			});
		} else {
			// Exiting: the {#if} swap rebuilds the rich editor, and the action only
			// reads `initialMarkdown` at mount - so hand the source over through
			// `pendingMarkdown` (a plain prop update would be ignored).
			pendingMarkdown = codeModeText;
		}
		codeMode = !codeMode;
	}

	// Sync onChange while typing manually in code mode
	function onCodeModeInput(e: Event) {
		const target = e.currentTarget as HTMLTextAreaElement;
		codeModeText = target.value;
		onChange?.({
			editorStateJson: '',
			markdown: frontMatterPrefix + joinReferenceDefinitions(target.value, referenceDefinitions),
			plainText: target.value,
			isEmpty: !target.value.trim()
		});
	}

	function onFrontMatterInput(event: Event) {
		const target = event.currentTarget as HTMLTextAreaElement;
		frontMatterPrefix = target.value;
		onChange?.({
			editorStateJson: '',
			markdown: frontMatterPrefix + joinReferenceDefinitions(codeModeText, referenceDefinitions),
			plainText: codeModeText,
			isEmpty: !codeModeText.trim()
		});
	}

	function onReferenceDefinitionsInput(event: Event) {
		const target = event.currentTarget as HTMLTextAreaElement;
		referenceDefinitions = target.value;
		onChange?.({
			editorStateJson: '',
			markdown: frontMatterPrefix + joinReferenceDefinitions(codeModeText, referenceDefinitions),
			plainText: codeModeText,
			isEmpty: !codeModeText.trim()
		});
	}

	// ?�?� Math editing: clicking a formula opens the edit dialog ?�?�
	let mathDialogOpen = $state(false);
	let mathNodeKey = $state<string | null>(null);
	let mathLatex = $state('');
	let mathDisplayMode = $state(false);

	$effect(() => {
		const rootEl = editor?.getRootElement();
		if (!rootEl) return;
		const onMathEdit = (event: Event) => {
			const detail = (event as CustomEvent<MathEditEventDetail>).detail;
			if (!detail?.key || !editor) return;
			const info = getMathNodeInfo(editor, detail.key);
			if (!info) return;
			mathNodeKey = detail.key;
			mathLatex = info.latex;
			mathDisplayMode = info.displayMode;
			mathDialogOpen = true;
		};
		rootEl.addEventListener(MATH_EDIT_EVENT, onMathEdit);
		return () => rootEl.removeEventListener(MATH_EDIT_EVENT, onMathEdit);
	});

	function handleMathSave(latex: string) {
		if (editor && mathNodeKey) updateMathNode(editor, mathNodeKey, latex);
	}

	// ?�?� Mermaid editing: the decorator's edit button opens this dialog ?�?�
	let mermaidDialogOpen = $state(false);
	let mermaidNodeKey = $state<string | null>(null);
	let mermaidSource = $state('');

	$effect(() => {
		const rootEl = editor?.getRootElement();
		if (!rootEl) return;
		const onMermaidEdit = (event: Event) => {
			const detail = (event as CustomEvent<MermaidEditEventDetail>).detail;
			if (!detail?.key || !editor) return;
			let source = '';
			editor.getEditorState().read(() => {
				const node = getLexicalNodeByKey(detail.key);
				if (isMermaidNode(node)) source = node.getSource();
			});
			mermaidNodeKey = detail.key;
			mermaidSource = source;
			mermaidDialogOpen = true;
		};
		rootEl.addEventListener(MERMAID_EDIT_EVENT, onMermaidEdit);
		return () => rootEl.removeEventListener(MERMAID_EDIT_EVENT, onMermaidEdit);
	});

	function handleMermaidSave(source: string) {
		if (!editor || !mermaidNodeKey) return;
		editor.update(() => {
			const node = getLexicalNodeByKey(mermaidNodeKey!);
			if (isMermaidNode(node)) node.setSource(source);
		});
	}

	// ── Raw HTML editing: same source-editor pattern, no execution ──
	let rawHtmlDialogOpen = $state(false);
	let rawHtmlNodeKey = $state<string | null>(null);
	let rawHtmlSource = $state('');

	$effect(() => {
		const rootEl = editor?.getRootElement();
		if (!rootEl) return;
		const onRawHtmlEdit = (event: Event) => {
			const detail = (event as CustomEvent<RawHtmlEditEventDetail>).detail;
			if (!detail?.key || !editor) return;
			let source = '';
			editor.getEditorState().read(() => {
				const node = getLexicalNodeByKey(detail.key);
				if (isRawHtmlNode(node)) source = node.getHtml();
			});
			rawHtmlNodeKey = detail.key;
			rawHtmlSource = source;
			rawHtmlDialogOpen = true;
		};
		rootEl.addEventListener(RAW_HTML_EDIT_EVENT, onRawHtmlEdit);
		return () => rootEl.removeEventListener(RAW_HTML_EDIT_EVENT, onRawHtmlEdit);
	});

	function handleRawHtmlSave(source: string) {
		if (!editor || !rawHtmlNodeKey) return;
		editor.update(() => {
			const node = getLexicalNodeByKey(rawHtmlNodeKey!);
			if (isRawHtmlNode(node)) node.setHtml(source);
		});
	}

	// ── Image editing: click the image overlay button to edit its attributes ──
	let imageDialogOpen = $state(false);
	let imageNodeKey = $state<string | null>(null);
	let imageSrc = $state('');
	let imageAlt = $state('');
	let imageTitle = $state('');
	let imageTailAttrs = $state('');

	$effect(() => {
		const rootEl = editor?.getRootElement();
		if (!rootEl) return;
		const onImageEdit = (event: Event) => {
			const detail = (event as CustomEvent<ImageEditEventDetail>).detail;
			if (!detail?.key || !editor) return;
			editor.getEditorState().read(() => {
				const node = getLexicalNodeByKey(detail.key);
				if (!isImageNode(node)) return;
				imageNodeKey = detail.key;
				imageSrc = node.getSrc();
				imageAlt = node.getAlt();
				imageTitle = node.getTitle();
				imageTailAttrs = node.getTailAttrs();
				imageDialogOpen = true;
			});
		};
		rootEl.addEventListener(IMAGE_EDIT_EVENT, onImageEdit);
		return () => rootEl.removeEventListener(IMAGE_EDIT_EVENT, onImageEdit);
	});

	function handleImageSave(value: { src: string; alt: string; title: string; tailAttrs: string }) {
		if (!editor || !imageNodeKey) return;
		editor.update(() => {
			const node = getLexicalNodeByKey(imageNodeKey!);
			if (!isImageNode(node)) return;
			node.setSrc(value.src);
			node.setAlt(value.alt);
			node.setTitle(value.title);
			node.setTailAttrs(value.tailAttrs);
		});
	}

	// ── Code block settings (language + info-string metadata) ──
	let codeDialogOpen = $state(false);
	let codeNodeKey = $state<string | null>(null);
	let codeLanguage = $state('');
	let codeMeta = $state('');
	let codeSource = $state('');

	$effect(() => {
		const rootEl = editor?.getRootElement();
		if (!rootEl) return;
		const onCodeEdit = (event: Event) => {
			const detail = (event as CustomEvent<CodeEditEventDetail>).detail;
			if (!detail?.key || !editor) return;
			const info = getCodeBlockInfo(editor, detail.key);
			if (!info) return;
			codeNodeKey = detail.key;
			codeLanguage = info.language;
			codeMeta = info.meta;
			codeSource = info.code;
			codeDialogOpen = true;
		};
		rootEl.addEventListener(CODE_EDIT_EVENT, onCodeEdit);
		return () => rootEl.removeEventListener(CODE_EDIT_EVENT, onCodeEdit);
	});

	function handleCodeSave(value: { language: string; meta: string }) {
		if (!editor || !codeNodeKey) return;
		updateCodeBlockInfo(editor, codeNodeKey, value.language, value.meta);
	}
</script>

<div class={cn('flex flex-col', className)}>
	<!-- Toolbar -->
	{#if showToolbar && editable}
		<div
			class={cn(
				'flex min-w-0 items-center gap-0.5',
				stickyToolbar &&
					`sticky ${stickyOffset ?? 'top-14'} z-10 border-b border-border bg-background/80 backdrop-blur-sm`
			)}
		>
			<EditorToolbar {editor} class="min-w-0 flex-1" {codeMode} onToggleCodeMode={toggleCodeMode} />
		</div>

		<!-- Floating format toolbar: appears when text is selected -->
		<FloatingFormatToolbar {editor} />

		<!-- Floating table menu: appears when the cursor enters a table cell -->
		<TableCellMenu {editor} />

		<!-- In-place link editor overlay: appears when the cursor lands inside a link -->
		<LinkHoverEditor {editor} />
	{/if}

	<!-- Front matter is metadata, not article body. It stays editable, but is
	     deliberately kept out of the Lexical tree so YAML comments/keys cannot
	     become headings or lists. -->
	{#if frontMatterPrefix}
		<details class="mx-1 mb-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
			<summary class="cursor-pointer font-medium text-muted-foreground select-none">
				Front matter
			</summary>
			<textarea
				class="mt-2 min-h-28 w-full resize-y rounded-md border border-border bg-background p-2 font-mono text-xs leading-5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
				spellcheck="false"
				aria-label="Front matter"
				value={frontMatterPrefix}
				oninput={onFrontMatterInput}></textarea>
		</details>
	{/if}

	{#if referenceDefinitions}
		<details class="mx-1 mb-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
			<summary class="cursor-pointer font-medium text-muted-foreground select-none">
				Link / image definitions
			</summary>
			<textarea
				class="mt-2 min-h-20 w-full resize-y rounded-md border border-border bg-background p-2 font-mono text-xs leading-5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
				spellcheck="false"
				aria-label="Link and image definitions"
				value={referenceDefinitions}
				oninput={onReferenceDefinitionsInput}></textarea>
		</details>
	{/if}

	<!-- Editor area -->
	<div class="min-h-0 flex-1">
		{#if codeMode}
			<!-- Code mode: plain-text editing (borderless look + line-number gutter, auto-grows with
			  content, the page is the only scroll container) -->
			<div
				class={cn(
					'flex min-h-48 w-full overflow-hidden',
					!borderless && 'rounded-lg border border-border bg-background'
				)}
				style="height: {codeHeight}px"
			>
				<div
					aria-hidden="true"
					class="w-10 shrink-0 overflow-hidden py-3 pr-2 text-right font-mono text-sm leading-6 text-muted-foreground/50 select-none"
				>
					{#each lineNumbers as n (n)}
						<div>{n}</div>
					{/each}
				</div>
				<textarea
					bind:value={codeModeText}
					oninput={onCodeModeInput}
					{placeholder}
					aria-label={placeholder}
					spellcheck="false"
					wrap="off"
					class="min-h-48 w-full flex-1 resize-none overflow-y-hidden bg-transparent px-3 py-3 font-mono text-sm leading-6 text-foreground outline-none placeholder:text-muted-foreground/50"
				></textarea>
			</div>
		{:else}
			<!-- Rich-text mode: the Lexical editor -->
			<div
				use:lexicalEditor={{
					initialMarkdown: pendingMarkdown ?? initialBody,
					editable,
					placeholder,
					autofocus,
					onChange: handleChange,
					onEditorReady: handleEditorReady,
					onUploadStatus: (status) => (uploadStatus = status)
				}}
				role="textbox"
				aria-multiline="true"
				aria-label={placeholder}
				class={cn(
					'h-full min-h-48 w-full px-4 py-3 text-base leading-7 outline-none',
					'text-foreground',
					!borderless && 'rounded-lg border border-border bg-background',
					theme === 'compact' && 'min-h-32 px-3 py-2 text-sm',
					!editable && 'cursor-default opacity-70'
				)}
				data-placeholder={placeholder}
				onfocus={() => onFocus?.()}
				onblur={() => onBlur?.()}
			></div>
		{/if}
	</div>

	{#if uploadStatus.uploading > 0 || uploadStatus.lastErrorCode !== null}
		<div role="status" class="px-1 pt-2 text-xs">
			{#if uploadStatus.uploading > 0}
				<span class="text-muted-foreground">{m.image_uploading()}</span>
			{:else}
				<span class="text-destructive">{uploadErrorCopy(uploadStatus.lastErrorCode)}</span>
			{/if}
		</div>
	{/if}

	<MathEditDialog
		bind:open={mathDialogOpen}
		initialLatex={mathLatex}
		displayMode={mathDisplayMode}
		onSave={handleMathSave}
	/>
	<MermaidEditDialog
		bind:open={mermaidDialogOpen}
		bind:source={mermaidSource}
		onSave={handleMermaidSave}
	/>
	<RawHtmlEditDialog
		bind:open={rawHtmlDialogOpen}
		bind:source={rawHtmlSource}
		onSave={handleRawHtmlSave}
	/>
	<ImageEditDialog
		bind:open={imageDialogOpen}
		bind:src={imageSrc}
		bind:alt={imageAlt}
		bind:title={imageTitle}
		bind:tailAttrs={imageTailAttrs}
		onSave={handleImageSave}
	/>
	<CodeBlockEditDialog
		bind:open={codeDialogOpen}
		bind:language={codeLanguage}
		bind:meta={codeMeta}
		bind:code={codeSource}
		onSave={handleCodeSave}
	/>
</div>

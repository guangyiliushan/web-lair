<script lang="ts">
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { m } from '$lib/paraglide/messages';
	import { scheduleMermaidRender } from '$lib/components/markdown/editor/mermaid-client.js';

	let {
		open = $bindable(false),
		source = $bindable(''),
		onSave
	}: {
		open?: boolean;
		source?: string;
		onSave?: (source: string) => void;
	} = $props();

	let previewEl = $state<HTMLDivElement | null>(null);

	$effect(() => {
		if (!open || !previewEl) return;
		const target = previewEl;
		const timer = window.setTimeout(() => {
			target.textContent = source;
			target.removeAttribute('data-processed');
			scheduleMermaidRender([target]);
		}, 350);
		return () => window.clearTimeout(timer);
	});

	function save() {
		onSave?.(source);
		open = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="font-sans sm:max-w-3xl">
		<Dialog.Header>
			<Dialog.Title>{m.editor_mermaid_title()}</Dialog.Title>
			<Dialog.Description>{m.editor_mermaid_desc()}</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-4 md:grid-cols-2">
			<textarea
				class="min-h-72 w-full resize-y rounded-md border border-input bg-background p-3 font-mono text-xs leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
				bind:value={source}
				spellcheck="false"
				aria-label={m.editor_mermaid_title()}></textarea>
			<div
				class="min-h-72 overflow-auto rounded-md border border-border bg-muted/30 p-3"
				aria-label="Mermaid preview"
			>
				<div class="mermaid" bind:this={previewEl}></div>
			</div>
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>{m.editor_cancel()}</Button>
			<Button onclick={save}>{m.editor_save()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

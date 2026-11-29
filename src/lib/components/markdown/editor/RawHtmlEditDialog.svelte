<script lang="ts">
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { m } from '$lib/paraglide/messages';

	let {
		open = $bindable(false),
		source = $bindable(''),
		onSave
	}: {
		open?: boolean;
		source?: string;
		onSave?: (source: string) => void;
	} = $props();

	function save() {
		onSave?.(source);
		open = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="font-sans sm:max-w-3xl">
		<Dialog.Header>
			<Dialog.Title>{m.editor_raw_html_title()}</Dialog.Title>
			<Dialog.Description>{m.editor_raw_html_desc()}</Dialog.Description>
		</Dialog.Header>
		<textarea
			class="min-h-72 w-full resize-y rounded-md border border-input bg-background p-3 font-mono text-xs leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
			bind:value={source}
			spellcheck="false"
			aria-label={m.editor_raw_html_title()}></textarea>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>{m.editor_cancel()}</Button>
			<Button onclick={save}>{m.editor_save()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

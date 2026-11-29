<script lang="ts">
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { m } from '$lib/paraglide/messages';

	let {
		open = $bindable(false),
		language = $bindable(''),
		meta = $bindable(''),
		code = $bindable(''),
		onSave
	}: {
		open?: boolean;
		language?: string;
		meta?: string;
		code?: string;
		onSave?: (value: { language: string; meta: string }) => void;
	} = $props();

	function save() {
		onSave?.({ language, meta });
		open = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="font-sans sm:max-w-xl">
		<Dialog.Header>
			<Dialog.Title>{m.editor_code_settings()}</Dialog.Title>
			<Dialog.Description>{m.editor_code_settings_desc()}</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-3">
			<label class="grid gap-1 text-sm">
				<span>{m.editor_code_language()}</span>
				<input
					class="h-9 rounded-md border border-input bg-background px-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
					bind:value={language}
					placeholder="ts"
				/>
			</label>
			<label class="grid gap-1 text-sm">
				<span>{m.editor_code_metadata()}</span>
				<input
					class="h-9 rounded-md border border-input bg-background px-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
					bind:value={meta}
					placeholder={`{title="Core logic" collapsed=3}`}
				/>
			</label>
			<label class="grid gap-1 text-sm">
				<span>{m.editor_code_source()}</span>
				<textarea
					class="min-h-48 rounded-md border border-input bg-muted/30 p-3 font-mono text-xs leading-5"
					bind:value={code}
					readonly></textarea>
			</label>
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>{m.editor_cancel()}</Button>
			<Button onclick={save}>{m.editor_save()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

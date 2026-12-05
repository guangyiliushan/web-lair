<script lang="ts">
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { m } from '$lib/paraglide/messages';
	import {
		DEFAULT_LAYOUT_WIDTH,
		IMAGE_LAYOUT_WIDTHS,
		isPercentImageWidth,
		parseImageTail,
		patchImageTail,
		type ImageLayout,
		type ImageLayoutWidth
	} from '$lib/components/markdown/image/tail-attrs';

	let {
		open = $bindable(false),
		src = $bindable(''),
		alt = $bindable(''),
		title = $bindable(''),
		tailAttrs = $bindable(''),
		onSave
	}: {
		open?: boolean;
		src?: string;
		alt?: string;
		title?: string;
		tailAttrs?: string;
		onSave?: (value: { src: string; alt: string; title: string; tailAttrs: string }) => void;
	} = $props();

	const tail = $derived(parseImageTail(tailAttrs));
	const layoutValue = $derived(tail.layout ?? 'none');
	const widthValue = $derived(
		tail.width && isPercentImageWidth(tail.width) ? tail.width : DEFAULT_LAYOUT_WIDTH
	);

	function changeLayout(event: Event) {
		const value = (event.currentTarget as HTMLSelectElement).value;
		tailAttrs =
			value === 'none'
				? patchImageTail(tailAttrs, { layout: 'none' })
				: patchImageTail(tailAttrs, {
						layout: value as ImageLayout,
						width: widthValue
					});
	}

	function changeWidth(event: Event) {
		if (layoutValue === 'none') return;
		tailAttrs = patchImageTail(tailAttrs, {
			layout: layoutValue as ImageLayout,
			width: (event.currentTarget as HTMLSelectElement).value as ImageLayoutWidth
		});
	}

	function save() {
		onSave?.({ src, alt, title, tailAttrs });
		open = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="font-sans sm:max-w-xl">
		<Dialog.Header>
			<Dialog.Title>{m.editor_image_edit()}</Dialog.Title>
			<Dialog.Description>{m.editor_image_edit_desc()}</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-3">
			<label class="grid gap-1 text-sm">
				<span>{m.editor_image_source()}</span>
				<input
					class="h-9 rounded-md border border-input bg-background px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
					bind:value={src}
				/>
			</label>
			<label class="grid gap-1 text-sm">
				<span>{m.editor_image_alt()}</span>
				<input
					class="h-9 rounded-md border border-input bg-background px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
					bind:value={alt}
				/>
			</label>
			<label class="grid gap-1 text-sm">
				<span>{m.editor_image_title()}</span>
				<input
					class="h-9 rounded-md border border-input bg-background px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
					bind:value={title}
				/>
			</label>
			<label class="grid gap-1 text-sm">
				<span>{m.editor_image_layout()}</span>
				<select
					class="h-9 rounded-md border border-input bg-background px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
					value={layoutValue}
					onchange={changeLayout}
				>
					<option value="none">{m.editor_image_layout_none()}</option>
					<option value="float-left">{m.editor_image_layout_float_left()}</option>
					<option value="float-right">{m.editor_image_layout_float_right()}</option>
				</select>
			</label>
			<label class="grid gap-1 text-sm">
				<span>{m.editor_image_width()}</span>
				<select
					class="h-9 rounded-md border border-input bg-background px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
					value={widthValue}
					disabled={layoutValue === 'none'}
					onchange={changeWidth}
				>
					{#each IMAGE_LAYOUT_WIDTHS as width (width)}
						<option value={width}>{width}</option>
					{/each}
				</select>
			</label>
			<label class="grid gap-1 text-sm">
				<span>{m.editor_image_size()}</span>
				<input
					class="h-9 rounded-md border border-input bg-background px-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
					bind:value={tailAttrs}
					placeholder="width=800 height=600"
				/>
			</label>
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>{m.editor_cancel()}</Button>
			<Button onclick={save}>{m.editor_save()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

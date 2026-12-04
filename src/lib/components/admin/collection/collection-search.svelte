<script lang="ts">
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { cn } from '$lib/utils.js';

	/**
	 * The list toolbar's search field.
	 *
	 * A real `<label>` (not `aria-label`) so a click focuses the input and
	 * screen readers announce it; `sr-only` keeps it out of the one-line
	 * toolbar layout.
	 */
	let {
		value = $bindable(''),
		label,
		placeholder = label,
		class: className
	}: {
		value?: string;
		label: string;
		placeholder?: string;
		class?: string;
	} = $props();

	const id = $props.id();
</script>

<Label class="sr-only" for={id}>{label}</Label>
<Input
	{id}
	type="search"
	class={cn('h-8 min-w-0 flex-1 border-transparent bg-transparent', className)}
	{placeholder}
	bind:value
/>

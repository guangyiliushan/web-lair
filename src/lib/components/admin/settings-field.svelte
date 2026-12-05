<script lang="ts">
	import * as Field from '$lib/components/ui/field';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { cn } from '$lib/utils.js';
	import IconInfoCircle from '@tabler/icons-svelte-runes/icons/info-circle';
	import type { Snippet } from 'svelte';

	/**
	 * One settings cell: a 6.5rem label column beside its control.
	 *
	 * `Field.Field` keeps `role="group"` and the `group/field` context that
	 * `Field.Label`/`Field.Error` style against; its flex layout is swapped for
	 * this grid (tailwind-merge drops `flex` when `grid` follows). Exactly two
	 * children may be emitted — a third would wrap onto a second grid row.
	 */
	let {
		label,
		for: htmlFor,
		hint,
		error,
		class: className,
		children
	}: {
		label: string;
		for?: string;
		hint?: string;
		error?: string;
		class?: string;
		children: Snippet;
	} = $props();
</script>

<Field.Field class={cn('grid grid-cols-[6.5rem_minmax(0,1fr)] items-start', className)}>
	<Field.Content class="flex flex-row items-start gap-1 pt-1.5">
		{#if htmlFor}
			<Field.Label for={htmlFor} class="min-w-0 flex-1 text-xs leading-tight text-muted-foreground">
				{label}
			</Field.Label>
		{:else}
			<span class="min-w-0 flex-1 text-xs leading-tight text-muted-foreground">{label}</span>
		{/if}
		{#if hint}
			<Tooltip.Root>
				<Tooltip.Trigger>
					{#snippet child({ props })}
						<button
							type="button"
							class="mt-px shrink-0 rounded-sm text-muted-foreground/70 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
							{...props}
							aria-label={hint}
						>
							<IconInfoCircle class="size-3" aria-hidden="true" />
						</button>
					{/snippet}
				</Tooltip.Trigger>
				<Tooltip.Content class="max-w-64 text-xs">{hint}</Tooltip.Content>
			</Tooltip.Root>
		{/if}
	</Field.Content>
	<div class="flex min-w-0 flex-col gap-1">
		{@render children()}
		{#if error}
			<Field.Error class="text-[11px]">{error}</Field.Error>
		{/if}
	</div>
</Field.Field>

<script lang="ts">
	import { enhance } from '$app/forms';
	import { m } from '$lib/paraglide/messages';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as Field from '$lib/components/ui/field';
	import * as Select from '$lib/components/ui/select';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { cn } from '$lib/utils.js';
	import { untrack } from 'svelte';
	import type { Snippet } from 'svelte';
	import type { CreateField } from './fields';

	/**
	 * The create dialog every collection shares.
	 *
	 * Two things used to be repeated in each layout: the failure payload (kept
	 * locally because a dialog lives in the layout, which has no `form` prop)
	 * and the hidden input that carries a bits-ui select's value into the form.
	 * Both live here exactly once.
	 */
	let {
		open = $bindable(false),
		action,
		title,
		description,
		submitLabel = m.admin_common_create(),
		fields,
		class: className,
		notice,
		onSuccess
	}: {
		open?: boolean;
		action: string;
		title: string;
		description?: string;
		submitLabel?: string;
		fields: CreateField[];
		class?: string;
		/** Extra content above the footer, e.g. a mail-delivery warning. */
		notice?: Snippet;
		onSuccess?: () => void;
	} = $props();

	let error = $state<string | null>(null);

	// Captured once: the field list is static for a given dialog instance, and
	// `untrack` keeps the initial read out of the reactive graph.
	const selected = $state<Record<string, string>>(
		untrack(() =>
			Object.fromEntries(
				fields
					.filter((field) => field.kind === 'select')
					.map((field) => [field.name, field.value ?? field.options[0]?.value ?? ''])
			)
		)
	);

	function selectedLabel(field: Extract<CreateField, { kind: 'select' }>): string {
		return field.options.find((option) => option.value === selected[field.name])?.label ?? '';
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class={cn('sm:max-w-md', className)}>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			{#if description}
				<Dialog.Description>{description}</Dialog.Description>
			{/if}
		</Dialog.Header>
		<form
			method="POST"
			{action}
			use:enhance={() => {
				error = null;
				return async ({ result, update }) => {
					if (result.type === 'failure') {
						error = (result.data?.error as string | undefined) ?? null;
					} else {
						open = false;
						onSuccess?.();
					}
					await update();
				};
			}}
		>
			<Field.FieldGroup class="gap-3 px-6 pb-4">
				{#each fields as field (field.name)}
					<Field.Field>
						<Field.FieldLabel for={`collection-create-${field.name}`}>
							{field.label}
						</Field.FieldLabel>
						{#if field.kind === 'select'}
							<!-- bits-ui Select does not submit with the form; carry the value. -->
							<input type="hidden" name={field.name} value={selected[field.name]} />
							<Select.Root
								type="single"
								value={selected[field.name]}
								onValueChange={(value) => {
									if (value !== undefined) selected[field.name] = value;
								}}
							>
								<Select.Trigger class="h-8 w-full" id={`collection-create-${field.name}`}>
									{selectedLabel(field)}
								</Select.Trigger>
								<Select.Content>
									<Select.Group>
										{#each field.options as option (option.value)}
											<Select.Item value={option.value}>{option.label}</Select.Item>
										{/each}
									</Select.Group>
								</Select.Content>
							</Select.Root>
						{:else}
							<Input
								id={`collection-create-${field.name}`}
								name={field.name}
								type={field.kind ?? 'text'}
								class={cn(field.mono && 'font-mono')}
								placeholder={field.placeholder}
								required={field.required}
								value={field.value}
								min={field.min}
								max={field.max}
								autocomplete={field.autocomplete}
							/>
						{/if}
						{#if field.hint}
							<Field.FieldDescription>{field.hint}</Field.FieldDescription>
						{/if}
					</Field.Field>
				{/each}
				{@render notice?.()}
			</Field.FieldGroup>
			{#if error}
				<p role="alert" class="px-6 pb-2 text-sm text-destructive">{error}</p>
			{/if}
			<Dialog.Footer>
				<Button type="button" variant="ghost" onclick={() => (open = false)}>
					{m.admin_common_cancel()}
				</Button>
				<Button type="submit">{submitLabel}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

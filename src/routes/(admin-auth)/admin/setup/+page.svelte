<script lang="ts">
	import { enhance } from '$app/forms';
	import type { ActionData, PageData } from './$types';
	import { m } from '$lib/paraglide/messages';
	import { SeoHead } from '$lib/components/seo';
	import * as Card from '$lib/components/ui/card';
	import * as Field from '$lib/components/ui/field';
	import { Input } from '$lib/components/ui/input';
	import { Button } from '$lib/components/ui/button';
	import IconShieldLock from '@tabler/icons-svelte-runes/icons/shield-lock';
	import IconAlertCircle from '@tabler/icons-svelte-runes/icons/alert-circle';
	import IconMail from '@tabler/icons-svelte-runes/icons/mail';
	import IconAlertTriangle from '@tabler/icons-svelte-runes/icons/alert-triangle';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<SeoHead title={`${m.auth_setup_title()} - Lair`} noindex />

<div class="flex min-h-screen items-center justify-center px-4 py-12">
	<Card.Root class="w-full max-w-md">
		<Card.Header class="text-center">
			<div
				class="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary"
			>
				<IconShieldLock class="size-6" />
			</div>
			<Card.Title class="text-2xl">{m.auth_setup_title()}</Card.Title>
			<Card.Description>
				{m.auth_setup_description()}
			</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if !data.setupTokenConfigured}
				<div
					class="mb-6 flex items-start gap-2 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300"
					role="alert"
				>
					<IconAlertTriangle class="mt-0.5 size-4 shrink-0" />
					<span
						>{m.admin_setup_token_warning({
							env: 'ADMIN_SETUP_TOKEN (or the mounted /run/secrets/admin-setup-token)'
						})}</span
					>
				</div>
			{/if}

			{#if data.setupConsumed}
				<div
					class="mb-6 flex items-start gap-2 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300"
					role="alert"
				>
					<IconAlertTriangle class="mt-0.5 size-4 shrink-0" />
					<span>{m.admin_setup_consumed()}</span>
				</div>
			{/if}

			{#if form?.message}
				<div
					class="mb-6 flex items-center gap-2 rounded-md bg-destructive/10 px-4 py-3 text-sm text-destructive"
					role="alert"
				>
					<IconAlertCircle class="size-4 shrink-0" />
					<span>{form.message}</span>
				</div>
			{/if}

			{#if !data.setupConsumed}
				<form method="post" action="?/setup" use:enhance>
					<Field.FieldGroup>
						<Field.Field>
							<Field.FieldLabel for="name">{m.auth_setup_display_name()}</Field.FieldLabel>
							<Input
								id="name"
								name="name"
								type="text"
								autocomplete="name"
								placeholder={m.admin_setup_name_placeholder()}
							/>
						</Field.Field>
						<Field.Field>
							<Field.FieldLabel for="email">{m.auth_admin_email()}</Field.FieldLabel>
							<Input
								id="email"
								name="email"
								type="email"
								autocomplete="email"
								placeholder={m.auth_email_placeholder()}
								required
							/>
						</Field.Field>
						<Field.Field>
							<Field.FieldLabel for="password">{m.auth_password()}</Field.FieldLabel>
							<Input
								id="password"
								name="password"
								type="password"
								autocomplete="new-password"
								placeholder={m.auth_password_hint()}
								required
							/>
						</Field.Field>
						{#if data.setupTokenConfigured}
							<Field.Field>
								<Field.FieldLabel for="setupToken">{m.auth_setup_token()}</Field.FieldLabel>
								<Input
									id="setupToken"
									name="setupToken"
									type="password"
									autocomplete="off"
									placeholder={m.admin_setup_token_placeholder()}
									required
								/>
							</Field.Field>
						{/if}
						<Button type="submit" class="w-full" disabled={!data.setupTokenConfigured}>
							<IconMail data-icon="inline-start" />
							{m.auth_setup_create()}
						</Button>
					</Field.FieldGroup>
				</form>
			{/if}

			<p class="mt-4 text-center text-xs text-muted-foreground">
				{m.auth_setup_note()}
			</p>
		</Card.Content>
	</Card.Root>
</div>

<script lang="ts">
	import { enhance } from '$app/forms';
	import type { ActionData, PageServerData } from './$types';
	import { m } from '$lib/paraglide/messages';
	import { SeoHead } from '$lib/components/seo';
	import * as Card from '$lib/components/ui/card';
	import * as Field from '$lib/components/ui/field';
	import { Input } from '$lib/components/ui/input';
	import { Button } from '$lib/components/ui/button';
	import IconMail from '@tabler/icons-svelte-runes/icons/mail';
	import IconAlertCircle from '@tabler/icons-svelte-runes/icons/alert-circle';

	let { data, form }: { data: PageServerData; form: ActionData } = $props();
</script>

<SeoHead title={`${m.auth_forgot_title()} - Lair`} noindex />

<div class="flex w-full flex-col items-center justify-center">
	<Card.Root class="w-full max-w-md text-center">
		<Card.Header>
			<Card.Title class="text-2xl">{m.auth_forgot_title()}</Card.Title>
			<Card.Description>{m.auth_forgot_description()}</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if form?.message}
				<div
					class="mb-6 flex items-center gap-2 rounded-md bg-destructive/10 px-4 py-3 text-sm text-destructive"
					role="alert"
				>
					<IconAlertCircle class="size-4 shrink-0" />
					<span>{form.message}</span>
				</div>
			{/if}

			{#if form?.success}
				<div
					class="mb-6 flex items-center gap-2 rounded-md bg-primary/10 px-4 py-3 text-sm text-primary"
					role="status"
				>
					<IconMail class="size-4 shrink-0" />
					<span>{m.auth_forgot_success()}</span>
				</div>
			{/if}

			{#if !data.mailConfigured}
				<div
					id="forgot-mail-notice"
					class="mb-6 rounded-md border border-dashed px-4 py-3 text-sm text-muted-foreground"
					role="status"
				>
					{m.auth_forgot_mail_unconfigured()}
				</div>
			{/if}

			<form method="post" action="?/sendReset" use:enhance>
				<Field.FieldGroup>
					<Field.Field>
						<Field.FieldLabel for="email">{m.auth_email()}</Field.FieldLabel>
						<Input
							id="email"
							name="email"
							type="email"
							autocomplete="email"
							placeholder={m.auth_email_placeholder()}
							required
						/>
					</Field.Field>
					<Button
						type="submit"
						class="w-full"
						disabled={!data.mailConfigured}
						aria-describedby={!data.mailConfigured ? 'forgot-mail-notice' : undefined}
					>
						<IconMail data-icon="inline-start" />
						{m.auth_send_reset()}
					</Button>
				</Field.FieldGroup>
			</form>
		</Card.Content>
		<Card.Footer class="justify-center">
			<a href="/login" class="text-sm text-muted-foreground underline-offset-2 hover:underline">
				{m.auth_back_to_login()}
			</a>
		</Card.Footer>
	</Card.Root>
</div>

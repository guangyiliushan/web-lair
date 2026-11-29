<script lang="ts">
	import { enhance } from '$app/forms';
	import type { ActionData, PageData } from './$types';
	import { m } from '$lib/paraglide/messages';
	import { SeoHead } from '$lib/components/seo';
	import { localizeHref } from '$lib/paraglide/runtime';
	import * as Card from '$lib/components/ui/card';
	import * as Field from '$lib/components/ui/field';
	import { Input } from '$lib/components/ui/input';
	import { Button } from '$lib/components/ui/button';
	import IconMail from '@tabler/icons-svelte-runes/icons/mail';
	import IconAlertCircle from '@tabler/icons-svelte-runes/icons/alert-circle';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<SeoHead title={`${m.auth_register_title()} - Lair`} noindex />

<div class="flex w-full flex-col items-center justify-center">
	<Card.Root class="w-full max-w-md">
		<Card.Header class="text-center">
			<h1 data-slot="card-title" class="text-2xl leading-snug font-medium">
				{m.auth_register_title()}
			</h1>
			<Card.Description>{m.auth_register_description()}</Card.Description>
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

			{#if !data.mailConfigured}
				<div
					id="register-mail-notice"
					class="mb-6 rounded-md border border-dashed px-4 py-3 text-sm text-muted-foreground"
					role="status"
				>
					{m.auth_register_mail_unconfigured()}
				</div>
			{/if}

			<form method="post" action="?/signUp" use:enhance>
				<Field.FieldGroup>
					<Field.Field>
						<Field.FieldLabel for="name">{m.auth_name()}</Field.FieldLabel>
						<Input
							id="name"
							name="name"
							type="text"
							autocomplete="name"
							placeholder={m.auth_name_placeholder()}
							required
						/>
					</Field.Field>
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
						<Field.FieldDescription>{m.auth_password_hint()}</Field.FieldDescription>
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="confirmPassword">{m.auth_confirm_password()}</Field.FieldLabel>
						<Input
							id="confirmPassword"
							name="confirmPassword"
							type="password"
							autocomplete="new-password"
							placeholder={m.auth_confirm_placeholder()}
							required
						/>
					</Field.Field>
					<label class="flex items-start gap-2 text-xs text-muted-foreground">
						<input
							type="checkbox"
							name="privacyConsent"
							required
							class="mt-0.5 size-3.5 shrink-0 accent-primary"
						/>
						<span>
							{m.auth_register_privacy_consent()}
							<a
								class="wl-accent-link underline underline-offset-2"
								href={localizeHref('/privacy')}
								target="_blank"
								rel="noopener noreferrer">{m.auth_register_privacy_link()}</a
							>
						</span>
					</label>
					<Button
						type="submit"
						class="w-full"
						disabled={!data.mailConfigured}
						aria-describedby={!data.mailConfigured ? 'register-mail-notice' : undefined}
					>
						<IconMail data-icon="inline-start" />
						{m.auth_create_account()}
					</Button>
				</Field.FieldGroup>
			</form>
		</Card.Content>
		<Card.Footer class="justify-center">
			<p class="text-sm text-muted-foreground">
				{m.auth_have_account()}
				<a href="/login" class="font-medium underline-offset-2 hover:underline">
					{m.nav_sign_in()}
				</a>
			</p>
		</Card.Footer>
	</Card.Root>
</div>

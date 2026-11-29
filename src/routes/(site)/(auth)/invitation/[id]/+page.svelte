<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { SeoHead } from '$lib/components/seo';
	import { m } from '$lib/paraglide/messages';
	import { formatDateTime } from '$lib/utils/i18n';
	import IconMail from '@tabler/icons-svelte-runes/icons/mail';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const roleLabel = $derived(
		data.invitation?.role === 'reviewer'
			? m.admin_readers_role_reviewer()
			: data.invitation?.role === 'moderator'
				? m.admin_readers_role_moderator()
				: m.admin_readers_role_member()
	);

	/**
	 * Terminal-state copy. `m.` keys are static on purpose (the catalog guard
	 * only sees static calls); the state decides which pair renders.
	 */
	const copy = $derived.by(() => {
		switch (data.state) {
			case 'expired':
				return {
					title: m.auth_invitation_expired_title(),
					description: m.auth_invitation_expired_desc()
				};
			case 'revoked':
				return {
					title: m.auth_invitation_revoked_title(),
					description: m.auth_invitation_revoked_desc()
				};
			case 'accepted':
				return {
					title: m.auth_invitation_accepted_title(),
					description: m.auth_invitation_accepted_desc()
				};
			case 'wrong_email':
				return {
					title: m.auth_invitation_wrong_email_title(),
					description: m.auth_invitation_wrong_email_desc({
						email: data.invitation?.email ?? ''
					})
				};
			case 'not_found':
				return {
					title: m.auth_invitation_not_found_title(),
					description: m.auth_invitation_not_found_desc()
				};
			default:
				return {
					title: m.auth_invitation_title(),
					description: m.auth_invitation_description({
						organization: data.invitation?.organizationName ?? ''
					})
				};
		}
	});
</script>

<SeoHead title={`${m.auth_invitation_title()} - Lair`} noindex />

<div class="flex w-full flex-col items-center justify-center">
	<Card.Root class="w-full max-w-md">
		<Card.Header class="text-center">
			<h1 data-slot="card-title" class="text-2xl leading-snug font-medium">{copy.title}</h1>
			<Card.Description>{copy.description}</Card.Description>
		</Card.Header>

		{#if data.state === 'ready' && data.invitation}
			<Card.Content class="flex flex-col gap-4">
				<IconMail class="mx-auto size-10 text-muted-foreground" />
				<dl class="flex flex-col gap-2 text-sm">
					<div class="flex items-baseline justify-between gap-3">
						<dt class="text-muted-foreground">{m.auth_invitation_role_label()}</dt>
						<dd><Badge variant="outline">{roleLabel}</Badge></dd>
					</div>
					<div class="flex items-baseline justify-between gap-3">
						<dt class="text-muted-foreground">{m.auth_invitation_invited_by()}</dt>
						<dd class="min-w-0 truncate">{data.invitation.inviterName}</dd>
					</div>
					<div class="flex items-baseline justify-between gap-3">
						<dt class="text-muted-foreground">{m.auth_invitation_expires()}</dt>
						<dd class="text-right text-xs tabular-nums">
							{formatDateTime(data.invitation.expiresAt)}
						</dd>
					</div>
				</dl>

				{#if !data.emailVerified}
					<p class="text-sm text-muted-foreground" role="status">
						{m.auth_invitation_verify_first()}
					</p>
					<a href="/verify-email">
						<Button variant="outline" class="w-full">{m.auth_invitation_verify_action()}</Button>
					</a>
				{:else}
					<form method="POST" action="?/accept">
						<Button type="submit" class="w-full">{m.auth_invitation_accept()}</Button>
					</form>
				{/if}

				{#if form?.error}
					<p class="text-sm text-destructive" role="alert">{form.error}</p>
				{/if}
			</Card.Content>
		{/if}

		<Card.Footer class="justify-center">
			<a href="/">
				<Button variant="ghost">{m.nav_home()}</Button>
			</a>
		</Card.Footer>
	</Card.Root>
</div>

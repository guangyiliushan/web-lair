<script lang="ts">
	import type { LayoutData } from './$types';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { m } from '$lib/paraglide/messages';
	import { formatDateTime } from '$lib/utils/i18n';
	import { Empty } from '$lib/components/ui/empty';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as Field from '$lib/components/ui/field';
	import * as Select from '$lib/components/ui/select';
	import * as ListDetail from '$lib/components/admin/list-detail';
	import * as ToggleGroup from '$lib/components/ui/toggle-group';
	import IconCrown from '@tabler/icons-svelte-runes/icons/crown';
	import IconBan from '@tabler/icons-svelte-runes/icons/ban';
	import IconUserPlus from '@tabler/icons-svelte-runes/icons/user-plus';
	import IconMail from '@tabler/icons-svelte-runes/icons/mail';

	let { data, children }: { data: LayoutData; children: import('svelte').Snippet } = $props();

	let roleFilter = $state('all');
	let query = $state('');

	let inviteOpen = $state(false);
	let inviteError = $state<string | null>(null);
	let inviteRole = $state('member');
	let actionError = $state<string | null>(null);
	let notice = $state<string | null>(null);

	/** Selection lives in the route, so back/forward and deep links just work. */
	const selectedId = $derived(page.params.id ?? null);

	const visible = $derived(
		data.readers.filter((r) => {
			const matchRole =
				roleFilter === 'all' ||
				(roleFilter === 'banned' ? r.banned : !r.banned && r.role === roleFilter);
			if (!matchRole) return false;
			const q = query.trim().toLowerCase();
			if (q === '') return true;
			return r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q);
		})
	);

	const filterCounts = $derived({
		all: data.counts.all,
		owner: data.counts.owner,
		reader: data.counts.reader,
		banned: data.counts.banned,
		invitations: data.invitations.length
	});

	const listCount = $derived(
		roleFilter === 'invitations' ? data.invitations.length : visible.length
	);

	function roleLabel(role: string): string {
		if (role === 'reviewer') return m.admin_readers_role_reviewer();
		if (role === 'moderator') return m.admin_readers_role_moderator();
		return m.admin_readers_role_member();
	}

	/**
	 * Row actions (resend / revoke). The dialog lives in the layout, which has
	 * no `form` prop, so the failure payload is kept locally instead of read
	 * from page data.
	 */
	function enhanceRow(successNotice: string): SubmitFunction {
		return () => {
			actionError = null;
			notice = null;
			return async ({ result, update }) => {
				if (result.type === 'failure') {
					actionError = (result.data?.error as string | undefined) ?? null;
				} else if (result.type === 'success') {
					notice = successNotice;
				}
				await update();
			};
		};
	}
</script>

<svelte:head>
	<title>{m.admin_readers_title()} - Lair Admin</title>
</svelte:head>

<ListDetail.Root detailOpen={selectedId !== null}>
	<ListDetail.List>
		<ListDetail.Toolbar>
			<h2 class="truncate text-sm font-semibold">{m.admin_readers()}</h2>
			<!-- sr-only Label, not aria-label: a real <label for> association (click
			     focuses the field, SRs read the name). Zero layout impact. -->
			<Label class="sr-only" for="readers-search">{m.admin_readers_search()}</Label>
			<Input
				id="readers-search"
				type="search"
				class="h-8 min-w-0 flex-1 border-transparent bg-transparent"
				placeholder={m.admin_readers_search()}
				bind:value={query}
			/>
			<span class="shrink-0 text-xs text-muted-foreground tabular-nums">
				{m.admin_master_detail_count({ count: listCount })}
			</span>
			{#if data.canInvite}
				<Button size="sm" variant="ghost" onclick={() => (inviteOpen = true)}>
					<IconUserPlus data-icon="inline-start" />
					{m.admin_readers_invite()}
				</Button>
			{/if}
		</ListDetail.Toolbar>

		<div class="flex h-10 shrink-0 items-center gap-2 overflow-x-auto border-b px-4">
			<ToggleGroup.Root
				type="single"
				bind:value={roleFilter}
				variant="outline"
				size="sm"
				class="gap-1"
			>
				<ToggleGroup.Item value="all">
					{m.admin_readers_role_all()}
					{filterCounts.all}
				</ToggleGroup.Item>
				<ToggleGroup.Item value="owner">
					{m.admin_readers_role_owner()}
					{filterCounts.owner}
				</ToggleGroup.Item>
				<ToggleGroup.Item value="reader">
					{m.admin_readers_role_reader()}
					{filterCounts.reader}
				</ToggleGroup.Item>
				<ToggleGroup.Item value="banned">
					{m.admin_readers_ban()}
					{filterCounts.banned}
				</ToggleGroup.Item>
				<ToggleGroup.Item value="invitations">
					{m.admin_readers_invitations()}
					{filterCounts.invitations}
				</ToggleGroup.Item>
			</ToggleGroup.Root>
		</div>

		{#if actionError}
			<p role="alert" class="shrink-0 border-b px-4 py-2 text-xs text-destructive">
				{actionError}
			</p>
		{:else if notice}
			<p role="status" class="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground">
				{notice}
			</p>
		{/if}

		<div class="min-h-0 flex-1 overflow-y-auto">
			{#if roleFilter === 'invitations'}
				{#if data.invitations.length === 0}
					<Empty class="py-8">
						<p class="text-sm text-muted-foreground">{m.admin_readers_invitations_empty()}</p>
					</Empty>
				{:else}
					{#each data.invitations as pending (pending.id)}
						<div class="flex flex-col gap-1.5 border-b px-4 py-3">
							<div class="flex items-center gap-2">
								<IconMail class="size-4 shrink-0 text-muted-foreground" />
								<span class="min-w-0 flex-1 truncate text-sm">{pending.email}</span>
							</div>
							<div class="flex flex-wrap items-center gap-1.5 pl-6 text-xs text-muted-foreground">
								<Badge variant="outline" class="text-[10px]">{roleLabel(pending.role)}</Badge>
								{#if pending.expired}
									<Badge variant="destructive" class="text-[10px]">
										{m.admin_readers_invite_expired()}
									</Badge>
								{:else}
									<span>
										{m.admin_readers_invite_expires({
											date: formatDateTime(pending.expiresAt)
										})}
									</span>
								{/if}
							</div>
							{#if data.canInvite}
								<div class="flex gap-2 pl-6">
									<form
										method="POST"
										action="/admin/readers?/resend"
										use:enhance={enhanceRow(m.admin_readers_invite_resent())}
									>
										<input type="hidden" name="invitationId" value={pending.id} />
										<Button
											type="submit"
											size="sm"
											variant="outline"
											aria-label={`${m.admin_readers_invite_resend()} ${pending.email}`}
										>
											{m.admin_readers_invite_resend()}
										</Button>
									</form>
									<form
										method="POST"
										action="/admin/readers?/revoke"
										use:enhance={enhanceRow(m.admin_readers_invite_revoked())}
									>
										<input type="hidden" name="invitationId" value={pending.id} />
										<Button
											type="submit"
											size="sm"
											variant="ghost"
											aria-label={`${m.admin_readers_invite_revoke()} ${pending.email}`}
										>
											{m.admin_readers_invite_revoke()}
										</Button>
									</form>
								</div>
							{/if}
						</div>
					{/each}
				{/if}
			{:else if visible.length === 0}
				<Empty class="py-8">
					<p class="text-sm text-muted-foreground">{m.admin_readers_empty()}</p>
				</Empty>
			{:else}
				{#each visible as reader (reader.id)}
					<ListDetail.Row href="/admin/readers/{reader.id}" selected={selectedId === reader.id}>
						<span
							class="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted"
						>
							{#if reader.avatar}
								<img alt="" class="size-8 object-cover" src={reader.avatar} />
							{:else}
								<span class="text-xs font-medium text-muted-foreground">
									{reader.name.slice(0, 1).toUpperCase()}
								</span>
							{/if}
						</span>
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-1.5">
								<h3 class="truncate text-sm font-medium">{reader.name}</h3>
								{#if reader.role === 'owner'}
									<IconCrown class="size-3 shrink-0 text-amber-500" />
								{/if}
								{#if reader.banned}
									<IconBan class="size-3 shrink-0 text-destructive" />
								{/if}
							</div>
							<p class="mt-0.5 truncate text-xs text-muted-foreground">{reader.email}</p>
						</div>
						<Badge variant="outline" class="shrink-0 text-[10px]">
							{reader.role === 'owner'
								? m.admin_readers_role_owner()
								: m.admin_readers_role_reader()}
						</Badge>
					</ListDetail.Row>
				{/each}
			{/if}
		</div>
	</ListDetail.List>

	<ListDetail.Detail id={selectedId}>
		{@render children()}
	</ListDetail.Detail>
</ListDetail.Root>

{#if data.canInvite}
	<Dialog.Root bind:open={inviteOpen}>
		<Dialog.Content class="sm:max-w-md">
			<Dialog.Header>
				<Dialog.Title>{m.admin_readers_invite()}</Dialog.Title>
				<Dialog.Description>{m.admin_readers_invite_desc()}</Dialog.Description>
			</Dialog.Header>
			<form
				method="POST"
				action="/admin/readers?/invite"
				use:enhance={() => {
					inviteError = null;
					return async ({ result, update }) => {
						if (result.type === 'failure') {
							inviteError = (result.data?.error as string | undefined) ?? null;
						} else if (result.type === 'success') {
							inviteOpen = false;
							roleFilter = 'invitations';
						}
						await update();
					};
				}}
			>
				<Field.FieldGroup class="gap-3 px-6 pb-4">
					<!-- bits-ui Select does not submit with the form; carry the value. -->
					<input type="hidden" name="role" value={inviteRole} />
					<Field.Field>
						<Field.FieldLabel for="invite-email">{m.admin_readers_invite_email()}</Field.FieldLabel>
						<Input
							id="invite-email"
							name="email"
							type="email"
							autocomplete="off"
							required
							placeholder={m.auth_email_placeholder()}
						/>
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="invite-role">{m.admin_readers_invite_role()}</Field.FieldLabel>
						<Select.Root type="single" bind:value={inviteRole}>
							<Select.Trigger class="h-8 w-full" id="invite-role">
								{roleLabel(inviteRole)}
							</Select.Trigger>
							<Select.Content>
								<Select.Group>
									<Select.Item value="member">{m.admin_readers_role_member()}</Select.Item>
									<Select.Item value="reviewer">{m.admin_readers_role_reviewer()}</Select.Item>
									<Select.Item value="moderator">{m.admin_readers_role_moderator()}</Select.Item>
								</Select.Group>
							</Select.Content>
						</Select.Root>
					</Field.Field>
					{#if !data.mailReady}
						<p class="text-xs text-destructive" role="status">
							{m.admin_readers_invite_mail_warning()}
						</p>
					{/if}
				</Field.FieldGroup>
				{#if inviteError}
					<p role="alert" class="px-6 pb-2 text-sm text-destructive">{inviteError}</p>
				{/if}
				<Dialog.Footer>
					<Button type="button" variant="ghost" onclick={() => (inviteOpen = false)}>
						{m.admin_common_cancel()}
					</Button>
					<Button type="submit">{m.admin_readers_invite_send()}</Button>
				</Dialog.Footer>
			</form>
		</Dialog.Content>
	</Dialog.Root>
{/if}

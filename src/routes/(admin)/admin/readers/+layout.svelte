<script lang="ts">
	import type { LayoutData } from './$types';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { m } from '$lib/paraglide/messages';
	import { formatDateTime } from '$lib/utils/i18n';
	import { Empty } from '$lib/components/ui/empty';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import * as ListDetail from '$lib/components/admin/list-detail';
	import * as Collection from '$lib/components/admin/collection';
	import type { CreateField } from '$lib/components/admin/collection';
	import * as ToggleGroup from '$lib/components/ui/toggle-group';
	import IconCrown from '@tabler/icons-svelte-runes/icons/crown';
	import IconBan from '@tabler/icons-svelte-runes/icons/ban';
	import IconUserPlus from '@tabler/icons-svelte-runes/icons/user-plus';
	import IconMail from '@tabler/icons-svelte-runes/icons/mail';

	let { data, children }: { data: LayoutData; children: import('svelte').Snippet } = $props();

	let roleFilter = $state('all');
	let query = $state('');

	let inviteOpen = $state(false);

	const inviteFields: CreateField[] = [
		{
			kind: 'email',
			name: 'email',
			label: m.admin_readers_invite_email(),
			required: true,
			autocomplete: 'off',
			placeholder: m.auth_email_placeholder()
		},
		{
			kind: 'select',
			name: 'role',
			label: m.admin_readers_invite_role(),
			value: 'member',
			options: [
				{ value: 'member', label: m.admin_readers_role_member() },
				{ value: 'reviewer', label: m.admin_readers_role_reviewer() },
				{ value: 'moderator', label: m.admin_readers_role_moderator() }
			]
		}
	];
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

<ListDetail.Root detailOpen={selectedId !== null}>
	<ListDetail.List label={m.admin_readers()}>
		<ListDetail.Toolbar>
			<h2 class="truncate text-sm font-semibold">{m.admin_readers()}</h2>
			<Collection.Search bind:value={query} label={m.admin_readers_search()} />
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

		<!-- Filter strip. Never scrolls vertically: the row is min-height based
		     and wraps nothing, so the 28px segmented control plus padding always
		     fits. Horizontal overflow is a hidden-scrollbar fallback (touch drag,
		     shift+wheel) rather than a visible bar inside the pane. -->
		<div
			class="flex min-h-11 shrink-0 [scrollbar-width:none] items-center gap-2 overflow-x-auto overscroll-x-contain border-b px-3 py-2 [&::-webkit-scrollbar]:hidden"
		>
			<ToggleGroup.Root type="single" bind:value={roleFilter} variant="outline" size="sm">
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
	<Collection.CreateDialog
		bind:open={inviteOpen}
		action="/admin/readers?/invite"
		title={m.admin_readers_invite()}
		description={m.admin_readers_invite_desc()}
		submitLabel={m.admin_readers_invite_send()}
		fields={inviteFields}
		onSuccess={() => (roleFilter = 'invitations')}
	>
		{#snippet notice()}
			{#if !data.mailReady}
				<p class="text-xs text-destructive" role="status">
					{m.admin_readers_invite_mail_warning()}
				</p>
			{/if}
		{/snippet}
	</Collection.CreateDialog>
{/if}

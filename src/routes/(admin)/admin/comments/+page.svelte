<script lang="ts">
	import { goto } from '$app/navigation';
	import type { PageProps } from './$types';
	import { m } from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import * as ToggleGroup from '$lib/components/ui/toggle-group';
	import IconExternalLink from '@tabler/icons-svelte-runes/icons/external-link';
	import IconInbox from '@tabler/icons-svelte-runes/icons/inbox';
	import IconCheck from '@tabler/icons-svelte-runes/icons/check';
	import IconTrash from '@tabler/icons-svelte-runes/icons/trash';
	import IconClock from '@tabler/icons-svelte-runes/icons/clock';
	import IconGlobe from '@tabler/icons-svelte-runes/icons/globe';
	import {
		commentTargetDisplay,
		type CommentTargetDisplay
	} from '$lib/components/admin/comment-target';

	let { data, form }: PageProps = $props();

	const tabs = [
		{ id: 'pending', label: m.admin_comments_tab_pending() },
		{ id: 'approved', label: m.admin_comments_tab_approved() },
		{ id: 'rejected', label: m.admin_comments_tab_rejected() }
	] as const;

	function formatDate(value: Date | string | null): string {
		if (!value) return '—';
		const date = value instanceof Date ? value : new Date(value);
		return date.toLocaleString('zh-CN', { hour12: false });
	}

	function avatarText(name: string | null): string {
		return (name ?? '?').slice(0, 1).toUpperCase();
	}
</script>

<svelte:head>
	<title>{m.admin_comments_title()} - Lair Admin</title>
</svelte:head>

<div class="flex h-full min-h-0 flex-col bg-background">
	{#snippet targetChip(target: CommentTargetDisplay)}
		<span class="rounded-sm bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
			{target.label}
		</span>
		{#if target.href}<IconExternalLink class="size-3" aria-hidden="true" />{/if}
		<span class="max-w-64 truncate">{target.title}</span>
	{/snippet}
	<!-- Review state tabs -->
	<div class="flex h-12 shrink-0 items-center gap-2 border-b bg-surface-card px-3">
		<ToggleGroup.Root
			type="single"
			value={data.state}
			onValueChange={(value) => {
				if (value && value !== data.state) {
					goto(`?state=${value}`, { keepFocus: true, noScroll: true });
				}
			}}
			variant="outline"
			size="sm"
			class="gap-1"
		>
			{#each tabs as tab (tab.id)}
				<ToggleGroup.Item value={tab.id} aria-current={data.state === tab.id ? 'true' : undefined}>
					{tab.label}
					{#if data.counts[tab.id] > 0}
						<span class="ml-0.5 text-xs opacity-60">{data.counts[tab.id]}</span>
					{/if}
				</ToggleGroup.Item>
			{/each}
		</ToggleGroup.Root>
	</div>

	{#if form && 'message' in form}
		<p class="px-4 py-2 text-sm text-destructive">{form.message}</p>
	{/if}
	{#if form && 'reviewed' in form}
		<p class="px-4 py-2 text-sm text-muted-foreground">
			{form.decision === 'approve'
				? m.admin_comments_tab_approved()
				: m.admin_comments_tab_rejected()}
			{m.admin_comments_reviewed_count({ count: form.reviewed ?? 0 })}
		</p>
	{/if}
	{#if form && 'reviewed' in form && (form.stale ?? 0) > 0}
		<p class="px-4 py-2 text-sm text-destructive">{m.admin_comments_stale_hint()}</p>
	{/if}

	{#if data.entries.length === 0}
		<div class="flex flex-1 items-center justify-center p-6">
			<div
				class="bg-surface-inset flex max-w-sm flex-col items-center justify-center gap-3 rounded-xl p-10 text-center"
			>
				<span class="flex size-11 items-center justify-center rounded-lg bg-surface-card shadow-xs">
					<IconInbox class="size-5 text-muted-foreground" />
				</span>
				<div class="space-y-1">
					<div class="text-base font-semibold">{m.admin_comments_all_done()}</div>
					<div class="text-sm text-muted-foreground">
						{data.state === 'pending'
							? m.admin_comments_empty_pending()
							: m.admin_comments_empty_records()}
					</div>
				</div>
			</div>
		</div>
	{:else}
		<form method="POST" action="?/review" class="flex min-h-0 flex-1 flex-col">
			<div class="min-h-0 flex-1 overflow-auto">
				{#each data.entries as entry (entry.id)}
					{@const target = commentTargetDisplay(entry)}
					<label
						class="flex cursor-pointer items-start gap-3 border-b px-4 py-3.5 hover:bg-muted/50"
					>
						{#if data.state !== 'approved'}
							<input type="checkbox" name="ids" value={entry.id} class="mt-1" />
							<!-- The edited_at this reviewer saw: the review CAS runs on it,
							     so an edit made after this page loaded voids a stale approve
							     (pre-release review 08-F1). 0 = never edited. -->
							<input
								type="hidden"
								name="seen"
								value={`${entry.id}:${entry.editedAt ? entry.editedAt.getTime() : 0}`}
							/>
						{:else}
							<span class="mt-1 w-3.5"></span>
						{/if}
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-2">
								<span
									class="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium"
								>
									{avatarText(entry.author)}
								</span>
								<span class="truncate text-sm font-medium"
									>{entry.author ?? m.admin_comments_anonymous()}</span
								>
							</div>
							<p class="mt-1.5 text-sm whitespace-pre-wrap text-muted-foreground">{entry.text}</p>
							{#if entry.moderation.length > 0}
								<div class="mt-1.5 flex flex-wrap gap-1">
									{#each entry.moderation as signal (signal.id)}
										<span
											class="rounded-full border px-1.5 py-0.5 text-[10px] {signal.source === 'ai'
												? 'border-sky-500/40 text-sky-700 dark:text-sky-300'
												: 'border-border text-muted-foreground'}"
											title={signal.detail ? JSON.stringify(signal.detail) : undefined}
										>
											{signal.source === 'ai' ? 'AI' : (signal.ruleId ?? 'rule')}
											· {signal.outcome}{signal.applied ? '' : ' (shadow)'}
											{#if signal.score}· {Number(signal.score).toFixed(2)}{/if}
										</span>
									{/each}
								</div>
							{/if}
							{#if entry.anchorGated}
								<p class="mt-1.5 text-xs text-muted-foreground" data-slot="comment-anchor-gated">
									{m.admin_comments_anchor_gated()}
								</p>
							{:else if entry.anchorQuote}
								<!-- Segment anchor: the quote the reader selected plus its
								     context window, straight from the stored anchor. -->
								<div class="mt-1.5 space-y-0.5 text-xs" data-slot="comment-anchor-context">
									<!-- Border instead of CJK quote marks: the admin i18n guard
									     forbids hardcoded CJK, and a rule reads better anyway. -->
									<p
										class="line-clamp-3 border-l-2 border-border pl-2 wrap-break-word text-foreground/80"
									>
										{entry.anchorQuote}
									</p>
									{#if entry.anchorContext}
										<p class="truncate text-muted-foreground">{entry.anchorContext}</p>
									{/if}
								</div>
							{/if}
							<div
								class="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground/70"
							>
								{#if entry.lang}
									<!-- Page threads are per-language; the reviewer sees
									     which version this comment belongs to. -->
									<span
										class="inline-flex items-center rounded-sm bg-muted px-1 py-0.5 text-[10px] text-muted-foreground uppercase"
										data-slot="comment-lang">{entry.lang}</span
									>
								{/if}
								<span class="inline-flex items-center gap-1">
									<IconClock class="size-3" />
									{formatDate(entry.createdAt)}
								</span>
								{#if entry.ip}
									<span class="inline-flex items-center gap-1">
										<IconGlobe class="size-3" />
										{entry.ip}
									</span>
								{/if}
								{#if target}
									{#if target.href}
										<a
											class="inline-flex items-center gap-1 hover:underline"
											href={target.href}
											target="_blank"
											rel="noreferrer"
										>
											{@render targetChip(target)}
										</a>
									{:else}
										<span class="inline-flex items-center gap-1">
											{@render targetChip(target)}
										</span>
									{/if}
								{:else}
									<span>{m.admin_comments_other_targets()}</span>
								{/if}
								{#if entry.reviewedAt}
									<span>{m.admin_comments_reviewed_at({ date: formatDate(entry.reviewedAt) })}</span
									>
								{/if}
								{#if entry.editedAt}
									<span>{m.comment_edited()}</span>
								{/if}
							</div>
						</div>
					</label>
				{/each}
			</div>

			{#if data.state !== 'approved'}
				<div
					class="flex shrink-0 items-center justify-end gap-2 border-t bg-surface-card px-4 py-3"
				>
					<Button type="submit" name="decision" value="approve" size="sm" class="gap-1">
						<IconCheck class="size-4" />{m.admin_comments_approve()}
					</Button>
					{#if data.state === 'pending'}
						<Button
							type="submit"
							name="decision"
							value="reject"
							variant="outline"
							size="sm"
							class="gap-1 border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
						>
							<IconTrash class="size-4" />{m.admin_comments_reject()}
						</Button>
					{/if}
				</div>
			{/if}
		</form>
	{/if}
</div>

<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { enhance } from '$app/forms';
	import * as Popover from '$lib/components/ui/popover';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { Button } from '$lib/components/ui/button';
	import IconChevronDown from '@tabler/icons-svelte-runes/icons/chevron-down';
	import IconDots from '@tabler/icons-svelte-runes/icons/dots';
	import type { SubmitFunction } from '@sveltejs/kit';

	type RelatedRow = { id: string; title: string; lang: string; status: string };

	/**
	 * The ordered "read next" list. It lives in a popover because the candidate
	 * list has no upper bound: inline it grew the settings panel with every post
	 * the blog gained.
	 *
	 * The form must stay inside the popover: `Popover.Content` portals to
	 * `<body>`, so hidden inputs rendered by the page would never reach a
	 * portalled submit. Save failures keep the popover open and surface
	 * `role="alert"`; success closes it (same contract as the notes emotions
	 * picker).
	 */
	let {
		postId,
		order,
		candidates,
		byId,
		max,
		dirty = false,
		status = null,
		open = $bindable(false),
		submit,
		onToggle,
		onMove
	}: {
		postId: string;
		order: string[];
		candidates: RelatedRow[];
		byId: Record<string, RelatedRow>;
		max: number;
		dirty?: boolean;
		status?: { saved?: boolean; error?: string } | null;
		open?: boolean;
		submit: SubmitFunction;
		onToggle: (id: string, checked: boolean) => void;
		onMove: (id: string, delta: number) => void;
	} = $props();

	const triggerLabel = $derived(
		`${m.admin_posts_edit_related_title()} ${order.length}/${max}${
			dirty ? ` · ${m.admin_posts_edit_related_unsaved()}` : ''
		}`
	);
	const full = $derived(order.length >= max);
</script>

<Popover.Root bind:open>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button
				variant="outline"
				size="sm"
				class="h-7 w-full justify-between gap-1 px-2 text-xs font-normal"
				{...props}
				aria-label={triggerLabel}
				data-testid="post-related-trigger"
			>
				<span class="flex min-w-0 items-center gap-1.5 tabular-nums">
					{order.length}/{max}
					{#if dirty}
						<span class="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true"></span>
					{/if}
				</span>
				<IconChevronDown class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
			</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content
		align="start"
		class="w-96 max-w-[calc(100vw-2rem)] p-3"
		role="dialog"
		aria-label={m.admin_posts_edit_related_title()}
	>
		<form
			method="POST"
			action="?/related"
			use:enhance={submit}
			class="flex flex-col gap-2"
			data-testid="post-related-form"
		>
			<input type="hidden" name="id" value={postId} />
			{#each order as id (id)}
				<input type="hidden" name="relatedId" value={id} />
			{/each}

			{#if order.length > 0}
				<ol class="flex flex-col gap-0.5" data-testid="post-related-selected">
					{#each order as id, index (id)}
						{@const entry = byId[id]}
						{#if entry}
							<li class="flex h-6 items-center gap-1 rounded-sm bg-muted/40 pr-0.5 pl-1">
								<span
									class="w-3 shrink-0 text-center text-[11px] text-muted-foreground tabular-nums"
								>
									{index + 1}
								</span>
								<span class="min-w-0 flex-1 truncate text-xs" title={entry.title}
									>{entry.title}</span
								>
								<DropdownMenu.Root>
									<DropdownMenu.Trigger>
										{#snippet child({ props })}
											<Button
												variant="ghost"
												size="icon-xs"
												{...props}
												aria-label={`${m.admin_posts_edit_related_title()}: ${entry.title}`}
											>
												<IconDots class="size-3.5" aria-hidden="true" />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end">
										<DropdownMenu.Item disabled={index === 0} onclick={() => onMove(id, -1)}>
											{m.admin_posts_edit_related_up()}
										</DropdownMenu.Item>
										<DropdownMenu.Item
											disabled={index === order.length - 1}
											onclick={() => onMove(id, 1)}
										>
											{m.admin_posts_edit_related_down()}
										</DropdownMenu.Item>
										<DropdownMenu.Separator />
										<DropdownMenu.Item variant="destructive" onclick={() => onToggle(id, false)}>
											{m.admin_posts_edit_related_remove()}
										</DropdownMenu.Item>
									</DropdownMenu.Content>
								</DropdownMenu.Root>
							</li>
						{/if}
					{/each}
				</ol>
				<div class="h-px shrink-0 bg-border"></div>
			{/if}

			{#if candidates.length > 0}
				<div
					class="flex max-h-64 flex-col gap-0.5 overflow-y-auto pr-1"
					data-testid="post-related-candidates"
				>
					{#each candidates as candidate (candidate.id)}
						<!-- A native checkbox inside its label: the whole row is the
						     target, and the Checkbox primitive's `after:-inset-*` hit-area
						     expansion would overlap the neighbouring row at this pitch. -->
						<label
							class="flex min-h-6 cursor-pointer items-start gap-1.5 rounded-sm px-1 py-0.5 text-xs hover:bg-muted/50"
						>
							<input
								type="checkbox"
								class="mt-0.5 size-3.5 shrink-0 rounded border-border bg-transparent focus-visible:ring-3 focus-visible:ring-ring/30"
								disabled={full}
								onchange={(event) => onToggle(candidate.id, event.currentTarget.checked)}
							/>
							<span class="line-clamp-2 min-w-0 flex-1 break-words" title={candidate.title}
								>{candidate.title}</span
							>
							<span class="mt-px shrink-0 text-[11px] text-muted-foreground">
								{candidate.lang} · {candidate.status}
							</span>
						</label>
					{/each}
				</div>
			{:else if order.length === 0}
				<p class="text-xs text-muted-foreground">{m.admin_posts_edit_related_empty()}</p>
			{/if}

			<Button type="submit" variant="outline" size="sm" class="w-full">
				{m.admin_posts_edit_related_save()}
			</Button>

			{#if status?.error}
				<p role="alert" class="text-[11px] text-destructive">{status.error}</p>
			{:else if status?.saved}
				<p aria-live="polite" class="text-[11px] text-emerald-600 dark:text-emerald-400">
					{m.admin_posts_edit_related_saved()}
				</p>
			{/if}

			<p class="text-[11px] leading-snug text-muted-foreground">
				{m.admin_posts_edit_related_desc()}
			</p>
		</form>
	</Popover.Content>
</Popover.Root>

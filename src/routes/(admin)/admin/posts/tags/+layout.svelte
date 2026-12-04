<script lang="ts">
	import type { LayoutData } from './$types';
	import { page } from '$app/state';
	import { m } from '$lib/paraglide/messages';
	import { Empty } from '$lib/components/ui/empty';
	import * as ListDetail from '$lib/components/admin/list-detail';
	import * as Collection from '$lib/components/admin/collection';
	import { Button } from '$lib/components/ui/button';
	import IconTag from '@tabler/icons-svelte-runes/icons/tag';
	import IconHash from '@tabler/icons-svelte-runes/icons/hash';
	import IconPlus from '@tabler/icons-svelte-runes/icons/plus';

	let { data, children }: { data: LayoutData; children: import('svelte').Snippet } = $props();

	let createOpen = $state(false);

	/** Selection lives in the route, so back/forward and deep links just work. */
	const selectedId = $derived(page.params.id ?? null);
</script>

<ListDetail.Root detailOpen={selectedId !== null}>
	<ListDetail.List label={m.admin_tags_nav()}>
		<ListDetail.Toolbar>
			<h2 class="truncate text-sm font-semibold">{m.admin_tags_nav()}</h2>
			<span class="ml-auto text-xs text-muted-foreground tabular-nums">
				{m.admin_master_detail_count({ count: data.tags.length })}
			</span>
			<Button size="sm" variant="ghost" onclick={() => (createOpen = true)}>
				<IconPlus data-icon="inline-start" />
				{m.admin_common_new()}
			</Button>
		</ListDetail.Toolbar>

		<div class="min-h-0 flex-1 overflow-y-auto">
			{#if data.tags.length === 0}
				<Empty class="py-8">
					<p class="text-sm text-muted-foreground">{m.admin_tags_empty()}</p>
					<p class="text-xs text-muted-foreground">{m.admin_tags_auto_hint()}</p>
				</Empty>
			{:else}
				{#each data.tags as tag (tag.id)}
					<ListDetail.Row href="/admin/posts/tags/{tag.id}" selected={selectedId === tag.id}>
						<IconTag class="size-4 shrink-0 text-muted-foreground" />
						<div class="min-w-0 flex-1">
							<h3 class="truncate text-sm font-medium">{tag.name}</h3>
							<p
								class="mt-0.5 inline-flex items-center gap-1 truncate font-mono text-xs text-muted-foreground"
							>
								<IconHash class="size-3 shrink-0" />
								{tag.slug}
							</p>
						</div>
						<span class="shrink-0 text-xs text-muted-foreground tabular-nums">
							{data.usageCounts[tag.id] ?? 0}
						</span>
					</ListDetail.Row>
				{/each}
			{/if}
		</div>
	</ListDetail.List>

	<ListDetail.Detail id={selectedId}>
		{@render children()}
	</ListDetail.Detail>
</ListDetail.Root>

<Collection.CreateDialog
	bind:open={createOpen}
	action="/admin/posts/tags?/create"
	title={m.admin_tags_dialog_create()}
	description={m.admin_tags_dialog_create_desc()}
	fields={[
		{ name: 'name', label: m.admin_tags_name(), required: true },
		{
			name: 'slug',
			label: 'Slug',
			required: true,
			mono: true,
			placeholder: m.admin_categories_slug_hint()
		}
	]}
/>

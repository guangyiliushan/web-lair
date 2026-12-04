<script lang="ts">
	import type { LayoutData } from './$types';
	import { page } from '$app/state';
	import { m } from '$lib/paraglide/messages';
	// Endonym + tag, e.g. `简体中文 (zh-cn)` — see the store for why locale
	// names are data, not catalog copy.
	import { localeOptionLabels as localeLabels } from '$lib/stores/locale.svelte';
	import { Empty } from '$lib/components/ui/empty';
	import * as ListDetail from '$lib/components/admin/list-detail';
	import * as Collection from '$lib/components/admin/collection';
	import type { CreateField } from '$lib/components/admin/collection';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import IconFolder from '@tabler/icons-svelte-runes/icons/folder';
	import IconHash from '@tabler/icons-svelte-runes/icons/hash';
	import IconPlus from '@tabler/icons-svelte-runes/icons/plus';

	let { data, children }: { data: LayoutData; children: import('svelte').Snippet } = $props();

	let createOpen = $state(false);

	const createFields: CreateField[] = [
		{
			kind: 'select',
			name: 'sourceLang',
			label: m.admin_taxonomy_source_lang(),
			value: 'zh-cn',
			options: Object.entries(localeLabels).map(([value, label]) => ({ value, label }))
		},
		{ name: 'name', label: m.admin_categories_name(), required: true },
		{
			name: 'slug',
			label: 'Slug',
			required: true,
			mono: true,
			hint: m.admin_categories_slug_hint()
		}
	];

	/** Selection lives in the route, so back/forward and deep links just work. */
	const selectedId = $derived(page.params.id ?? null);
</script>

<ListDetail.Root detailOpen={selectedId !== null}>
	<ListDetail.List label={m.nav_posts_categories()}>
		<ListDetail.Toolbar>
			<h2 class="truncate text-sm font-semibold">{m.nav_posts_categories()}</h2>
			<span class="ml-auto text-xs text-muted-foreground tabular-nums">
				{m.admin_master_detail_count({ count: data.categories.length })}
			</span>
			<Button size="sm" variant="ghost" onclick={() => (createOpen = true)}>
				<IconPlus data-icon="inline-start" />
				{m.admin_common_new()}
			</Button>
		</ListDetail.Toolbar>

		<div class="min-h-0 flex-1 overflow-y-auto">
			{#if data.categories.length === 0}
				<Empty class="py-8">
					<p class="text-sm text-muted-foreground">{m.admin_categories_empty()}</p>
				</Empty>
			{:else}
				{#each data.categories as cat (cat.id)}
					<ListDetail.Row href="/admin/posts/categories/{cat.id}" selected={selectedId === cat.id}>
						<IconFolder class="size-4 shrink-0 text-muted-foreground" />
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-1.5">
								<h3 class="truncate text-sm font-medium">{cat.name}</h3>
								{#if cat.isDefault}
									<Badge variant="secondary" class="shrink-0 text-[10px]">
										{m.admin_categories_default_badge()}
									</Badge>
								{/if}
							</div>
							<p
								class="mt-0.5 inline-flex items-center gap-1 truncate font-mono text-xs text-muted-foreground"
							>
								<IconHash class="size-3 shrink-0" />
								{cat.slug}
							</p>
						</div>
						<span class="text-xs text-muted-foreground tabular-nums">
							{data.postCounts[cat.id] ?? 0}
						</span>
						<span
							class="shrink-0 text-[10px] text-muted-foreground tabular-nums"
							title={m.admin_taxonomy_section()}
						>
							{m.admin_taxonomy_completeness({ done: cat.completeness, total: 3 })}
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
	action="/admin/posts/categories?/create"
	title={m.admin_categories_dialog_create()}
	description={m.admin_categories_dialog_create_desc()}
	fields={createFields}
/>

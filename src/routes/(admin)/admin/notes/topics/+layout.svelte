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
	import { NAV_ICON_NAMES } from '$lib/config/nav-icons';
	import IconHash from '@tabler/icons-svelte-runes/icons/hash';
	import IconPlus from '@tabler/icons-svelte-runes/icons/plus';
	import IconBulb from '@tabler/icons-svelte-runes/icons/bulb';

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
		{ name: 'name', label: m.admin_notes_topics_name(), required: true },
		{
			name: 'slug',
			label: 'Slug',
			required: true,
			mono: true,
			placeholder: m.admin_categories_slug_hint()
		},
		{
			kind: 'select',
			name: 'icon',
			label: m.admin_notes_topics_icon(),
			options: [
				{ value: '', label: m.admin_notes_topics_icon_none() },
				...NAV_ICON_NAMES.map((name) => ({ value: name, label: name }))
			]
		},
		{ kind: 'number', name: 'sortOrder', label: m.admin_notes_topics_sort(), value: '0' }
	];

	/** Selection lives in the route, so back/forward and deep links just work. */
	const selectedId = $derived(page.params.id ?? null);
</script>

<ListDetail.Root detailOpen={selectedId !== null}>
	<ListDetail.List label={m.admin_notes_topics()}>
		<ListDetail.Toolbar>
			<h2 class="truncate text-sm font-semibold">{m.admin_notes_topics()}</h2>
			<span class="ml-auto text-xs text-muted-foreground tabular-nums">
				{m.admin_master_detail_count({ count: data.topics.length })}
			</span>
			<Button size="sm" variant="ghost" onclick={() => (createOpen = true)}>
				<IconPlus data-icon="inline-start" />
				{m.admin_common_new()}
			</Button>
		</ListDetail.Toolbar>

		<div class="min-h-0 flex-1 overflow-y-auto">
			{#if data.topics.length === 0}
				<Empty class="py-8">
					<p class="text-sm text-muted-foreground">{m.admin_notes_topics_empty()}</p>
				</Empty>
			{:else}
				{#each data.topics as topic (topic.id)}
					<ListDetail.Row href="/admin/notes/topics/{topic.id}" selected={selectedId === topic.id}>
						<IconBulb class="size-4 shrink-0 text-muted-foreground" />
						<div class="min-w-0 flex-1">
							<h3 class="truncate text-sm font-medium">{topic.name}</h3>
							<p
								class="mt-0.5 inline-flex items-center gap-1 truncate font-mono text-xs text-muted-foreground"
							>
								<IconHash class="size-3 shrink-0" />
								{topic.slug}
							</p>
						</div>
						<span class="shrink-0 text-xs text-muted-foreground tabular-nums">
							{data.noteCounts[topic.id] ?? 0}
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
	action="/admin/notes/topics?/create"
	title={m.admin_notes_topics_create()}
	description={m.admin_notes_topics_create_desc()}
	fields={createFields}
/>

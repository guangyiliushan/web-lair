<script lang="ts">
	import { page } from '$app/state';
	import { m } from '$lib/paraglide/messages';
	import * as ListDetail from '$lib/components/admin/list-detail';
	import * as Collection from '$lib/components/admin/collection';
	import IconUser from '@tabler/icons-svelte-runes/icons/user';
	import IconWorld from '@tabler/icons-svelte-runes/icons/world';
	import IconMessage from '@tabler/icons-svelte-runes/icons/message';
	import IconBell from '@tabler/icons-svelte-runes/icons/bell';
	import IconDatabase from '@tabler/icons-svelte-runes/icons/database';
	import IconSparkles from '@tabler/icons-svelte-runes/icons/sparkles';
	import IconPuzzle from '@tabler/icons-svelte-runes/icons/puzzle';
	import IconShield from '@tabler/icons-svelte-runes/icons/shield';
	import type { Component, Snippet } from 'svelte';
	import { SETTINGS_SECTIONS, type SettingSection } from '$lib/settings/sections';

	let { children }: { children: Snippet } = $props();

	/**
	 * Final 8-page IA: Profile & Preferences / Site /
	 * Content / Notifications / Integrations / Storage / AI / Account.
	 * `system` is deleted and `search` is merged into Site, so neither appears
	 * here; the old `/user` and `/notification` routes redirect.
	 *
	 * The ordered id list lives in `$lib/server/settings/tiers`; this map only
	 * attaches the label/description/icon, so the list has one source.
	 */
	const SECTION_META: Record<
		SettingSection,
		{ label: () => string; desc: () => string; icon: Component }
	> = {
		profile: {
			label: m.admin_settings_user,
			desc: m.admin_settings_user_desc,
			icon: IconUser
		},
		site: {
			label: m.admin_settings_site,
			desc: m.admin_settings_site_desc,
			icon: IconWorld
		},
		content: {
			label: m.admin_settings_content,
			desc: m.admin_settings_content_desc,
			icon: IconMessage
		},
		notifications: {
			label: m.admin_settings_notification,
			desc: m.admin_settings_notification_desc,
			icon: IconBell
		},
		integrations: {
			label: m.admin_settings_integrations,
			desc: m.admin_settings_integrations_desc,
			icon: IconPuzzle
		},
		storage: {
			label: m.admin_settings_storage,
			desc: m.admin_settings_storage_desc,
			icon: IconDatabase
		},
		ai: {
			label: m.admin_settings_ai,
			desc: m.admin_settings_ai_desc,
			icon: IconSparkles
		},
		account: {
			label: m.admin_settings_account,
			desc: m.admin_settings_account_desc,
			icon: IconShield
		}
	};

	const sections = SETTINGS_SECTIONS.map((id) => ({
		id,
		label: SECTION_META[id].label(),
		desc: SECTION_META[id].desc(),
		icon: SECTION_META[id].icon
	}));

	/**
	 * Sections are already real routes (`/admin/settings/site`), so the browser
	 * back button closes one on narrow screens with no help from us. The exact
	 * pathname (not a route id) decides which section is open: route ids include
	 * route groups in this app, and a future nested page cannot shadow a section
	 * id because the match is exact.
	 */
	const path = $derived(page.url.pathname.replace(/\/+$/, ''));
	const active = $derived(
		sections.find((section) => path === `/admin/settings/${section.id}`) ?? null
	);
</script>

<ListDetail.Root detailOpen={active !== null}>
	<ListDetail.List label={m.admin_settings_title()}>
		<ListDetail.Toolbar>
			<h2 class="truncate text-sm font-semibold">{m.admin_settings_title()}</h2>
			<span class="ml-auto text-xs text-muted-foreground tabular-nums">
				{m.admin_master_detail_count({ count: sections.length })}
			</span>
		</ListDetail.Toolbar>

		<div class="min-h-0 flex-1 overflow-y-auto">
			{#each sections as section (section.id)}
				<ListDetail.Row href="/admin/settings/{section.id}" selected={active?.id === section.id}>
					<span class="flex size-8 shrink-0 items-center justify-center rounded bg-muted">
						<section.icon class="size-4" />
					</span>
					<span class="min-w-0 flex-1">
						<span class="block truncate text-sm font-medium">{section.label}</span>
						<span class="mt-0.5 block truncate text-xs text-muted-foreground">
							{section.desc}
						</span>
					</span>
				</ListDetail.Row>
			{/each}
		</div>
	</ListDetail.List>

	<ListDetail.Detail id={active?.id ?? null}>
		{#if active}
			<Collection.PanelHeader title={active.label}>
				<span class="hidden shrink-0 text-xs text-muted-foreground @min-[32rem]/detail:inline">
					{active.desc}
				</span>
			</Collection.PanelHeader>
		{/if}
		<Collection.PanelBody padded>{@render children()}</Collection.PanelBody>
	</ListDetail.Detail>
</ListDetail.Root>

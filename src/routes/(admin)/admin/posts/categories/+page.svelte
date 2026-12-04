<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { SeoHead } from '$lib/components/seo';
	import * as Collection from '$lib/components/admin/collection';
	import IconFolder from '@tabler/icons-svelte-runes/icons/folder';
</script>

<SeoHead title={`${m.admin_categories_title()} - Lair Admin`} noindex />

<Collection.EmptyDetail
	Icon={IconFolder}
	title={m.admin_categories_select()}
	hint={m.admin_categories_select_hint()}
/>

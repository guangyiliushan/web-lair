<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { SeoHead } from '$lib/components/seo';
	import * as Collection from '$lib/components/admin/collection';
	import IconTag from '@tabler/icons-svelte-runes/icons/tag';
</script>

<SeoHead title={`${m.admin_tags_title()} - Lair Admin`} noindex />

<Collection.EmptyDetail
	Icon={IconTag}
	title={m.admin_tags_select()}
	hint={m.admin_tags_select_hint()}
/>

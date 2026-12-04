<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { SeoHead } from '$lib/components/seo';
	import * as Collection from '$lib/components/admin/collection';
	import IconUsers from '@tabler/icons-svelte-runes/icons/users';
</script>

<SeoHead title={`${m.admin_readers_title()} - Lair Admin`} noindex />

<Collection.EmptyDetail
	Icon={IconUsers}
	title={m.admin_readers_select()}
	hint={m.admin_readers_select_desc()}
/>

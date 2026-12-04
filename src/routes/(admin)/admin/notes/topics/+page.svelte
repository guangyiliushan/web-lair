<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { SeoHead } from '$lib/components/seo';
	import * as Collection from '$lib/components/admin/collection';
	import IconBulb from '@tabler/icons-svelte-runes/icons/bulb';
</script>

<SeoHead title={`${m.admin_notes_topics_title()} - Lair Admin`} noindex />

<Collection.EmptyDetail
	Icon={IconBulb}
	title={m.admin_notes_topics_select()}
	hint={m.admin_notes_topics_select_desc()}
/>

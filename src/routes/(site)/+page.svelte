<script lang="ts">
	import Hero from './Hero.svelte';
	import { SeoHead } from '$lib/components/seo';
	import { m } from '$lib/paraglide/messages';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<SeoHead path="/" title={`${data.siteName} · ${m.nav_home()}`} />

<Hero owner={data.owner} links={data.ownerLinks} hero={data.hero} />

<script lang="ts">
	import Hero from './Hero.svelte';
	import { PulseTimeline } from '$lib/components/pulse';
	import { SeoHead } from '$lib/components/seo';
	import { m } from '$lib/paraglide/messages';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<SeoHead path="/" title={`${data.siteName} · ${m.nav_home()}`} />

<Hero owner={data.owner} links={data.ownerLinks} hero={data.hero} />

<div class="mx-auto mt-20 max-w-5xl px-4 pb-24 sm:mt-28 lg:px-0">
	<PulseTimeline model={data.pulse} />
</div>

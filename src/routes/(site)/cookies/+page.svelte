<script lang="ts">
	import { SeoHead } from '$lib/components/seo';
	import { m } from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const sections = [
		{ title: m.legal_cookies_essential_title, body: m.legal_cookies_essential_body },
		{ title: m.legal_cookies_preferences_title, body: m.legal_cookies_preferences_body },
		{ title: m.legal_cookies_third_party_title, body: m.legal_cookies_third_party_body },
		{ title: m.legal_cookies_managing_title, body: m.legal_cookies_managing_body }
	];

	function formatDate(value: string): string {
		if (!value) return '—';
		const date = new Date(value);
		return Number.isNaN(date.getTime())
			? value
			: new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long' }).format(date);
	}
</script>

<SeoHead title={m.legal_cookies_title()} description={m.legal_cookies_intro()} path="/cookies" />

<article class="mx-auto max-w-3xl px-4 pt-6 pb-16">
	<h1 class="text-2xl font-semibold tracking-tight">{m.legal_cookies_title()}</h1>
	<p class="mt-4 text-sm leading-relaxed text-muted-foreground">{m.legal_cookies_intro()}</p>
	{#if data.legal.settings.updatedAt}
		<p class="mt-2 text-xs text-muted-foreground">
			{m.legal_cookies_updated({ date: formatDate(data.legal.settings.updatedAt) })}
		</p>
	{/if}

	<div class="mt-10 flex flex-col gap-8">
		{#each sections as section, index (index)}
			<section>
				<h2 class="text-base font-medium">{section.title()}</h2>
				<p class="mt-2 text-sm leading-relaxed whitespace-pre-line text-muted-foreground">
					{section.body()}
				</p>
			</section>
		{/each}
	</div>
</article>

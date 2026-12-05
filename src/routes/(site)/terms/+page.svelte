<script lang="ts">
	import { SeoHead } from '$lib/components/seo';
	import { m } from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const sections = [
		{ title: m.legal_terms_acceptance_title, body: m.legal_terms_acceptance_body },
		{ title: m.legal_terms_use_title, body: m.legal_terms_use_body },
		{ title: m.legal_terms_accounts_title, body: m.legal_terms_accounts_body },
		{ title: m.legal_terms_comments_title, body: m.legal_terms_comments_body },
		{ title: m.legal_terms_ip_title, body: m.legal_terms_ip_body },
		{ title: m.legal_terms_moderation_title, body: m.legal_terms_moderation_body },
		{ title: m.legal_terms_disclaimer_title, body: m.legal_terms_disclaimer_body },
		{ title: m.legal_terms_changes_title, body: m.legal_terms_changes_body },
		{ title: m.legal_terms_contact_title, body: m.legal_terms_contact_body }
	];

	function formatDate(value: string): string {
		if (!value) return '—';
		const date = new Date(value);
		return Number.isNaN(date.getTime())
			? value
			: new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long' }).format(date);
	}
</script>

<SeoHead title={m.legal_terms_title()} description={m.legal_terms_intro()} path="/terms" />

<article class="mx-auto max-w-3xl px-4 pt-6 pb-16">
	<h1 class="text-2xl font-semibold tracking-tight">{m.legal_terms_title()}</h1>
	<p class="mt-4 text-sm leading-relaxed text-muted-foreground">{m.legal_terms_intro()}</p>
	{#if data.legal.settings.updatedAt}
		<p class="mt-2 text-xs text-muted-foreground">
			{m.legal_terms_updated({ date: formatDate(data.legal.settings.updatedAt) })}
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

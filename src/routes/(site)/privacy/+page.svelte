<script lang="ts">
	import { SeoHead } from '$lib/components/seo';
	import OperatorDetails from '$lib/components/legal/operator-details.svelte';
	import { m } from '$lib/paraglide/messages';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/**
	 * The public privacy notice. Every claim mirrors the code:
	 * comments store no raw IP, country only with the site + commenter opt-in,
	 * security logs are short-lived, and token-bearing paths stay out of them.
	 * Sections are message pairs so the three locales stay in lockstep.
	 */
	const sections = [
		{ title: m.privacy_account_title, body: m.privacy_account_body },
		{ title: m.privacy_comments_title, body: m.privacy_comments_body },
		{ title: m.privacy_ip_title, body: m.privacy_ip_body },
		{ title: m.privacy_cookies_title, body: m.privacy_cookies_body },
		{ title: m.privacy_third_parties_title, body: m.privacy_third_parties_body },
		{ title: m.privacy_retention_title, body: m.privacy_retention_body },
		{ title: m.privacy_rights_title, body: m.privacy_rights_body },
		{ title: m.privacy_contact_title, body: m.privacy_contact_body }
	];
</script>

<SeoHead title={m.privacy_title()} description={m.privacy_intro()} path="/privacy" />

<article class="mx-auto max-w-3xl px-4 pt-6 pb-16">
	<h1 class="text-2xl font-semibold tracking-tight">{m.privacy_title()}</h1>
	<p class="mt-4 text-sm leading-relaxed text-muted-foreground">{m.privacy_intro()}</p>
	<p class="mt-2 text-xs text-muted-foreground">{m.privacy_updated()}</p>

	<section class="mt-8">
		<h2 class="text-base font-medium">{m.legal_privacy_controller_title()}</h2>
		<p class="mt-2 text-sm leading-relaxed text-muted-foreground">
			{m.legal_privacy_controller_intro()}
		</p>
		<div class="mt-3">
			<OperatorDetails
				operator={data.operator}
				emptyMessage={m.legal_privacy_controller_missing()}
			/>
		</div>
	</section>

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

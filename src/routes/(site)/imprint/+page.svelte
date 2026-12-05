<script lang="ts">
	import { SeoHead } from '$lib/components/seo';
	import OperatorDetails from '$lib/components/legal/operator-details.svelte';
	import { m } from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { siteHref } from '$lib/utils/href';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const disputeNotices = $derived(
		data.legalPage.notices.filter((notice) => notice.enabled && notice.kind === 'consumerDispute')
	);

	function formatDate(value: string): string {
		if (!value) return '—';
		const date = new Date(value);
		return Number.isNaN(date.getTime())
			? value
			: new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long' }).format(date);
	}
</script>

<SeoHead title={m.legal_imprint_title()} description={m.legal_imprint_intro()} path="/imprint" />

<article class="mx-auto max-w-3xl px-4 pt-6 pb-16">
	<h1 class="text-2xl font-semibold tracking-tight">{m.legal_imprint_title()}</h1>
	<p class="mt-4 text-sm leading-relaxed text-muted-foreground">{m.legal_imprint_intro()}</p>
	{#if data.legalPage.updatedAt}
		<p class="mt-2 text-xs text-muted-foreground">
			{m.legal_imprint_updated({ date: formatDate(data.legalPage.updatedAt) })}
		</p>
	{/if}

	<section class="mt-10">
		<h2 class="text-base font-medium">{m.legal_imprint_operator_title()}</h2>
		<div class="mt-3">
			<OperatorDetails operator={data.legalPage.operator} />
		</div>
	</section>

	{#if disputeNotices.length > 0}
		<section class="mt-8">
			<h2 class="text-base font-medium">{m.legal_imprint_dispute_title()}</h2>
			<div class="mt-3 space-y-3 text-sm text-muted-foreground">
				{#each disputeNotices as notice (notice.id)}
					<div>
						{#if notice.showLabel && notice.label}
							<p class="font-medium text-foreground">{notice.label}</p>
						{/if}
						<p class="whitespace-pre-line">{notice.value}</p>
						{#if notice.href}
							<a
								href={siteHref(notice.href)}
								target={notice.external ? '_blank' : undefined}
								rel={notice.external ? 'noopener noreferrer' : undefined}
								class="mt-1 inline-block underline underline-offset-4 transition-colors hover:text-foreground"
							>
								{notice.href}
							</a>
						{/if}
					</div>
				{/each}
			</div>
		</section>
	{/if}
</article>

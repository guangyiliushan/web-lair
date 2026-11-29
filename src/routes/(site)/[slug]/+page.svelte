<script lang="ts">
	import { CommentsSection, SegmentCommentLayer } from '$lib/components/comments';
	import { MarkdownRenderer } from '$lib/components/markdown';
	import { SeoHead } from '$lib/components/seo';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// Segment comments need the live article root (selection -> anchor).
	let articleHost = $state<HTMLElement | null>(null);
</script>

<svelte:head>
	{#if data.page.description}
		<meta name="description" content={data.page.description} />
	{/if}
</svelte:head>

<SeoHead path={data.seo.path} alternates={data.seo.alternates} title={data.page.title} />

<article class="mx-auto mt-14 max-w-3xl px-4 lg:mt-20 lg:px-0">
	<header class="border-b border-border/50 pb-6">
		<h1 class="text-3xl font-normal">{data.page.title}</h1>
		{#if data.page.description}
			<p class="mt-2 text-sm text-muted-foreground">{data.page.description}</p>
		{/if}
	</header>

	<div class="mt-8" bind:this={articleHost}>
		<MarkdownRenderer html={data.html} prose />
	</div>

	{#if data.discussion && articleHost}
		<SegmentCommentLayer
			container={articleHost}
			threads={data.discussion}
			canComment={data.viewer.canComment}
			loginUrl={data.viewer.loginUrl}
			form={form ?? null}
		/>
	{/if}

	{#if data.discussion}
		<CommentsSection
			targetType="page"
			threads={data.discussion}
			canComment={data.viewer.canComment}
			emailVerified={data.viewer.emailVerified}
			loginUrl={data.viewer.loginUrl}
			form={form ?? null}
			privacyNotice={data.viewer.privacyNotice}
			countryOptIn={data.viewer.countryOptIn}
			commentsClosed={data.viewer.commentsClosed}
		/>
	{/if}
</article>

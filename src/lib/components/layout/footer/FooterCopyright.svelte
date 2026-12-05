<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import { ContentLicense } from '$lib/components/content';
	import IconExternalLink from '@tabler/icons-svelte-runes/icons/external-link';
	import type { ResolvedCopyright } from '$lib/utils/site-legal';

	interface Props {
		copyright: ResolvedCopyright;
		class?: string;
	}

	let { copyright, class: className }: Props = $props();

	/**
	 * The credit is localised as one sentence ("Powered by {name}", "由 {name}
	 * 驱动", "{name} で構築"). Split the rendered sentence around the name so
	 * only the framework name becomes a link; the prefix/suffix stay plain.
	 */
	let poweredByText = $derived(m.legal_powered_by({ name: copyright.poweredByName }));
	let poweredByParts = $derived.by(() => {
		const name = copyright.poweredByName;
		const at = poweredByText.indexOf(name);
		if (at < 0) return { before: poweredByText, after: '', linked: false };
		return {
			before: poweredByText.slice(0, at).trimEnd(),
			after: poweredByText.slice(at + name.length),
			linked: true
		};
	});
</script>

<div class={cn('flex flex-wrap items-center gap-x-3 gap-y-1', className)} data-legal="copyright">
	{#if copyright.enabled}
		<small class="text-xs text-foreground/85">
			<span class="sr-only">{m.legal_copyright_label()}</span>
			<span aria-hidden="true">©</span>
			{#if copyright.yearDateTime}
				<time datetime={copyright.yearDateTime}>{copyright.year}</time>
			{:else}
				<span>{copyright.year}</span>
			{/if}
			<span lang={copyright.holderLang}>{copyright.holder}</span>
		</small>
	{/if}

	{#if copyright.license}
		<ContentLicense license={copyright.license} class="text-foreground/85" />
	{:else if copyright.customLicense}
		<small class="text-xs text-foreground/85">
			{#if copyright.customLicense.url}
				<a
					href={copyright.customLicense.url}
					target="_blank"
					rel="noopener noreferrer"
					class="underline underline-offset-4 transition-colors hover:text-foreground"
				>
					{copyright.customLicense.name}
				</a>
			{:else}
				{copyright.customLicense.name}
			{/if}
		</small>
	{/if}

	{#if copyright.notice}
		<small class="text-xs text-foreground/85">{copyright.notice}</small>
	{/if}

	{#if copyright.showPoweredBy}
		<small class="text-xs text-foreground/85">
			{#if copyright.poweredByUrl && poweredByParts.linked}
				{#if poweredByParts.before}{poweredByParts.before}&nbsp;{/if}<a
					href={copyright.poweredByUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="inline-flex items-center gap-1 rounded-sm font-medium underline underline-offset-4 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
				>
					{copyright.poweredByName}
					<IconExternalLink class="size-3 shrink-0 opacity-70" aria-hidden="true" />
				</a>{poweredByParts.after}
			{:else}
				{poweredByText}
			{/if}
		</small>
	{/if}
</div>

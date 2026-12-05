<script lang="ts">
	import { cn } from '$lib/utils';
	import { m } from '$lib/paraglide/messages';
	import { siteHref } from '$lib/utils/href';
	import IconExternalLink from '@tabler/icons-svelte-runes/icons/external-link';
	import type { ResolvedLegalLink } from '$lib/utils/site-legal';

	interface Props {
		links: ResolvedLegalLink[];
		variant: 'column' | 'bottom';
		class?: string;
	}

	let { links, variant, class: className }: Props = $props();

	function label(link: ResolvedLegalLink): string {
		if (link.label) return link.label;
		switch (link.labelKey) {
			case 'terms':
				return m.legal_link_terms();
			case 'privacy':
				return m.legal_link_privacy();
			case 'cookies':
				return m.legal_link_cookies();
			case 'imprint':
				return m.legal_link_imprint();
			default:
				return '';
		}
	}
</script>

{#if links.length > 0}
	{#if variant === 'column'}
		<ul class={cn('flex flex-col gap-2', className)} role="list">
			{#each links as link (link.key)}
				<li>
					<a
						href={siteHref(link.href)}
						class="group/link inline-flex items-center gap-1.5 rounded-sm text-sm text-foreground/85 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
						target={link.external ? '_blank' : undefined}
						rel={link.external ? 'noopener noreferrer' : undefined}
						data-legal={link.key}
					>
						{label(link)}
						{#if link.external}
							<IconExternalLink
								class="size-3 shrink-0 opacity-0 transition-opacity group-hover/link:opacity-100 group-focus-visible/link:opacity-100"
								aria-hidden="true"
							/>
						{/if}
					</a>
				</li>
			{/each}
		</ul>
	{:else}
		<div class={cn('flex flex-wrap items-center gap-x-3 gap-y-1', className)}>
			{#each links as link (link.key)}
				<a
					href={siteHref(link.href)}
					class="inline-flex items-center gap-1 rounded-sm text-xs text-foreground/85 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
					target={link.external ? '_blank' : undefined}
					rel={link.external ? 'noopener noreferrer' : undefined}
					data-legal={link.key}
				>
					{label(link)}
					{#if link.external}
						<IconExternalLink class="size-3 shrink-0" aria-hidden="true" />
					{/if}
				</a>
			{/each}
		</div>
	{/if}
{/if}

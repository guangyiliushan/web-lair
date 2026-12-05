<script lang="ts">
	import { cn } from '$lib/utils';
	import { m } from '$lib/paraglide/messages';
	import { siteHref } from '$lib/utils/href';
	import IconExternalLink from '@tabler/icons-svelte-runes/icons/external-link';
	import type { ResolvedLegalNotice } from '$lib/utils/site-legal';

	interface Props {
		notices: ResolvedLegalNotice[];
		variant: 'column' | 'bottom';
		class?: string;
	}

	let { notices, variant, class: className }: Props = $props();

	function label(notice: ResolvedLegalNotice): string {
		if (notice.label) return notice.label;
		switch (notice.kind) {
			case 'icp':
				return m.legal_notice_icp();
			case 'publicSecurity':
				return m.legal_notice_public_security();
			case 'vat':
				return m.legal_notice_vat();
			case 'register':
				return m.legal_notice_register();
			case 'responsible':
				return m.legal_notice_responsible();
			case 'consumerDispute':
				return m.legal_notice_consumer_dispute();
			case 'custom':
				return '';
		}
	}
</script>

{#if notices.length > 0}
	{#if variant === 'column'}
		<dl class={cn('flex flex-col gap-2 text-xs text-foreground/85', className)}>
			{#each notices as notice (notice.key)}
				<div class="flex flex-col gap-0.5" data-legal={notice.key}>
					{#if notice.showLabel && label(notice)}
						<dt class="font-medium text-foreground">{label(notice)}</dt>
					{/if}
					<dd class="break-words">
						{#if notice.href}
							<a
								href={siteHref(notice.href)}
								class="inline-flex items-center gap-1 rounded-sm underline underline-offset-4 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
								target={notice.external ? '_blank' : undefined}
								rel={notice.external ? 'noopener noreferrer' : undefined}
								aria-label={!notice.showLabel && label(notice)
									? `${label(notice)}: ${notice.value}`
									: undefined}
							>
								{notice.value}
								{#if notice.external}
									<IconExternalLink class="size-3 shrink-0" aria-hidden="true" />
								{/if}
							</a>
						{:else}
							{notice.value}
						{/if}
					</dd>
				</div>
			{/each}
		</dl>
	{:else}
		<div
			class={cn(
				'flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground/85',
				className
			)}
		>
			{#each notices as notice (notice.key)}
				<span class="inline-flex items-center gap-1" data-legal={notice.key}>
					{#if notice.showLabel && label(notice)}
						<span class="text-foreground/85">{label(notice)}</span>
					{/if}
					{#if notice.href}
						<a
							href={siteHref(notice.href)}
							class="inline-flex items-center gap-1 rounded-sm underline underline-offset-4 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
							target={notice.external ? '_blank' : undefined}
							rel={notice.external ? 'noopener noreferrer' : undefined}
							aria-label={!notice.showLabel && label(notice)
								? `${label(notice)}: ${notice.value}`
								: undefined}
						>
							{notice.value}
							{#if notice.external}
								<IconExternalLink class="size-3 shrink-0" aria-hidden="true" />
							{/if}
						</a>
					{:else}
						<span>{notice.value}</span>
					{/if}
				</span>
			{/each}
		</div>
	{/if}
{/if}

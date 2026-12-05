<script lang="ts">
	import { base } from '$app/paths';
	import { m } from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import {
		licenseIcons,
		licenseName,
		licenseUrl,
		type ContentLicense,
		type LicenseIconId
	} from '$lib/utils/content-license';

	/**
	 * Inline license marker. The CC icons come from Creative Commons' official
	 * sprite and are decorative: the license name is the single canonical deed
	 * link, because a CC license is one combined license, not four independent
	 * icon licenses. See static/cc/README.md.
	 */
	interface Props {
		license: ContentLicense;
		class?: string;
	}

	let { license, class: className }: Props = $props();

	const sprite = `${base}/cc/cc-icons.svg`;
	const ICON_HREF: Record<LicenseIconId, string> = {
		cc: `${sprite}#cc-logo`,
		by: `${sprite}#cc-by`,
		nc: `${sprite}#cc-nc`,
		nd: `${sprite}#cc-nd`,
		sa: `${sprite}#cc-sa`,
		zero: `${sprite}#cc-zero`
	};

	const icons = $derived(licenseIcons(license));
	const href = $derived(licenseUrl(license));
	const name = $derived(
		license.kind === 'reserved' ? m.content_license_reserved() : licenseName(license)
	);
</script>

<span
	data-testid="content-license"
	class={cn('inline-flex flex-wrap items-center gap-1 text-xs text-muted-foreground', className)}
>
	{#each icons as icon (icon)}
		<svg class="size-3.5" viewBox="0 0 30 30" aria-hidden="true">
			<use href={ICON_HREF[icon]} />
		</svg>
	{/each}
	{#if href}
		<a
			{href}
			target="_blank"
			rel="noopener noreferrer"
			class="underline underline-offset-4 transition-colors hover:text-primary-text"
		>
			{name}
		</a>
	{:else}
		<span>{name}</span>
	{/if}
</span>

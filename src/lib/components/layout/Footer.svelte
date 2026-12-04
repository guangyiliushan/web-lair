<script lang="ts">
	import { cn } from '$lib/utils';
	import { m } from '$lib/paraglide/messages';
	import { siteHref } from '$lib/utils/href';
	import LangSwitcher from '$lib/components/layout/LangSwitcher.svelte';
	import ThemeToggle from '$lib/components/layout/ThemeToggle.svelte';
	import IconCodeCircle2 from '@tabler/icons-svelte-runes/icons/code-circle-2';
	import IconRss from '@tabler/icons-svelte-runes/icons/rss';
	import IconExternalLink from '@tabler/icons-svelte-runes/icons/external-link';

	/** Footer link item descriptor */
	interface FooterLink {
		label: string;
		href: string;
		external?: boolean;
		/** Stable unique key (pages rows pass their slug); hrefs are not unique. */
		key?: string;
	}

	/** Footer section descriptor */
	interface FooterSection {
		title: string;
		links: FooterLink[];
	}

	/** Footer component props */
	interface FooterProps {
		/** Optional custom navigation sections; falls back to localized defaults */
		sections?: FooterSection[];
		/** ICP filing number (for China-based sites) */
		icpNumber?: string;
		/** Online visitor count (optional) */
		onlineCount?: number;
		/** Default-page links for the About group (layout-provided) */
		pages?: FooterLink[];
		/** Additional CSS classes appended to the root footer element */
		class?: string;
	}

	let {
		sections: sectionProp,
		icpNumber,
		onlineCount,
		pages,
		class: className
	}: FooterProps = $props();

	/** Resolved sections — user-supplied or auto-generated localized defaults */
	let sections = $derived(sectionProp ?? buildDefaultSections());

	function buildDefaultSections(): FooterSection[] {
		return [
			{
				title: m.footer_about(),
				links: pages ?? []
			},
			{
				title: m.footer_more(),
				links: [
					{ label: m.footer_gallery(), href: '/gallery' },
					{ label: m.footer_monitor(), href: '/monitor', external: true }
				]
			},
			{
				title: m.footer_contact(),
				links: [
					{ label: m.footer_guestbook(), href: '/guestbook' },
					{ label: m.footer_email(), href: 'mailto:contact@example.com' },
					{ label: 'GitHub', href: 'https://github.com', external: true }
				]
			}
		];
	}

	function isExternal(href: string): boolean {
		return href.startsWith('http') || href.startsWith('mailto');
	}
</script>

<!-- Secondary text is foreground/85, not muted-foreground: in dark mode
     muted-foreground lands at APCA Lc 56, below the Lc 75 body-text minimum. -->
<footer
	class={cn('w-full border-t border-border/60', className)}
	aria-label={m.footer_aria_label()}
>
	<div class="mx-auto w-full max-w-5xl px-4 sm:px-6 lg:px-8">
		<div class="grid grid-cols-1 gap-x-10 gap-y-10 py-10 md:grid-cols-2 lg:grid-cols-12">
			<!-- Brand -->
			<div class="flex flex-col gap-4 md:col-span-2 lg:col-span-4">
				<a
					href={siteHref('/')}
					class="group flex w-fit items-center gap-2 rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
				>
					<IconCodeCircle2
						class="size-5 shrink-0 text-primary-text transition-colors group-hover:text-foreground"
						aria-hidden="true"
					/>
					<span class="text-[17px] leading-none font-bold tracking-tight">Lair</span>
				</a>

				<p class="max-w-xs text-sm leading-relaxed text-foreground/85 italic">
					{m.footer_tagline()}
				</p>

				{#if onlineCount !== undefined}
					<p class="flex items-center gap-2 text-xs text-foreground/85">
						<span class="relative flex size-1.5">
							<span
								class="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500/75"
								aria-hidden="true"
							></span>
							<span
								class="relative inline-flex size-1.5 rounded-full bg-emerald-500"
								aria-hidden="true"
							></span>
						</span>
						<span>{m.footer_online_visitors({ count: onlineCount })}</span>
					</p>
				{/if}
			</div>

			<!-- Navigation sections -->
			<div class="grid grid-cols-2 gap-x-8 gap-y-8 sm:grid-cols-3 md:col-span-2 lg:col-span-8">
				{#each sections as section (section.title)}
					{#if section.links.length > 0}
						<div class="flex flex-col gap-3">
							<!-- h2, not h3: axe heading-order — pages whose only heading is the
							page h1 used to jump h1 → h3 at the footer. -->
							<h2 class="text-sm font-semibold text-foreground">{section.title}</h2>
							<ul class="flex flex-col gap-2" role="list">
								{#each section.links as link (link.key ?? link.href)}
									<li>
										<a
											href={siteHref(link.href)}
											class={cn(
												'group/link inline-flex items-center gap-1.5 rounded-sm text-sm text-foreground/85',
												'transition-colors hover:text-foreground',
												'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none'
											)}
											target={link.external || isExternal(link.href) ? '_blank' : undefined}
											rel={link.external || isExternal(link.href)
												? 'noopener noreferrer'
												: undefined}
										>
											{link.label}
											{#if link.external || isExternal(link.href)}
												<IconExternalLink
													class="size-3 shrink-0 opacity-0 transition-opacity group-hover/link:opacity-100 group-focus-visible/link:opacity-100"
													aria-hidden="true"
												/>
											{/if}
										</a>
									</li>
								{/each}
							</ul>
						</div>
					{/if}
				{/each}
			</div>
		</div>

		<!-- Bottom bar -->
		<div
			class="flex flex-col gap-3 border-t border-border/60 py-5 text-xs text-foreground/85 sm:flex-row sm:items-center sm:justify-between"
			aria-label={m.footer_bottom_aria()}
		>
			<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
				<span>{m.footer_copyright({ year: new Date().getFullYear() })}</span>
				{#if icpNumber}
					<span aria-hidden="true">/</span>
					<span>{icpNumber}</span>
				{/if}
			</div>

			<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
				<!-- RSS / Sitemap / Subscribe -->
				<div class="flex flex-wrap items-center gap-3">
					<a
						href={siteHref('/rss.xml')}
						class="inline-flex items-center gap-1 rounded-sm transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
					>
						<IconRss class="size-3" aria-hidden="true" />
						<span>{m.footer_rss()}</span>
					</a>
					<span aria-hidden="true">·</span>
					<a
						href={siteHref('/sitemap.xml')}
						class="rounded-sm transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
					>
						{m.footer_sitemap()}
					</a>
					<span aria-hidden="true">·</span>
					<a
						href={siteHref('/subscribe')}
						class="rounded-sm transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
					>
						{m.footer_subscribe()}
					</a>
				</div>

				<!-- Language / theme switchers (reused from header layout) -->
				<div class="ml-auto flex items-center gap-2">
					<LangSwitcher />
					<ThemeToggle />
				</div>
			</div>
		</div>
	</div>
</footer>

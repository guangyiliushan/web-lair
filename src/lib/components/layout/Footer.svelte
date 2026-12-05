<script lang="ts">
	import { cn } from '$lib/utils';
	import { m } from '$lib/paraglide/messages';
	import { siteHref } from '$lib/utils/href';
	import { resolveLegalFooter, type LegalFooterData } from '$lib/utils/site-legal';
	import LangSwitcher from '$lib/components/layout/LangSwitcher.svelte';
	import ThemeToggle from '$lib/components/layout/ThemeToggle.svelte';
	import FooterCopyright from './footer/FooterCopyright.svelte';
	import FooterLegalLinks from './footer/FooterLegalLinks.svelte';
	import FooterLegalNotices from './footer/FooterLegalNotices.svelte';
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
		/** Owner-controlled legal profile plus the values used to resolve it. */
		legal: LegalFooterData;
		/** Online visitor count (optional) */
		onlineCount?: number;
		/** Default-page links for the About group (layout-provided) */
		pages?: FooterLink[];
		/** Additional CSS classes appended to the root footer element */
		class?: string;
	}

	let {
		sections: sectionProp,
		legal,
		onlineCount,
		pages,
		class: className
	}: FooterProps = $props();

	/** Resolved sections — user-supplied or auto-generated localized defaults */
	let sections = $derived(sectionProp ?? buildDefaultSections());

	let legalFooter = $derived(
		resolveLegalFooter(legal.settings, {
			year: legal.year,
			siteName: legal.siteName,
			ownerName: legal.ownerName,
			siteLicense: legal.siteLicense
		})
	);

	let legalLinksInColumn = $derived(
		legal.settings.enabled &&
			legal.settings.placements.links === 'column' &&
			legalFooter.links.length > 0
	);
	let legalNoticesInColumn = $derived(
		legal.settings.enabled &&
			legal.settings.placements.notices === 'column' &&
			legalFooter.notices.length > 0
	);
	let showLegalColumn = $derived(legalLinksInColumn || legalNoticesInColumn);
	let legalLinksInBottom = $derived(
		legal.settings.enabled &&
			legal.settings.placements.links === 'bottom' &&
			legalFooter.links.length > 0
	);
	let legalNoticesInBottom = $derived(
		legal.settings.enabled &&
			legal.settings.placements.notices === 'bottom' &&
			legalFooter.notices.length > 0
	);

	/** Groups actually rendered: non-empty sections plus the legal column. */
	let visibleSections = $derived(sections.filter((section) => section.links.length > 0));
	let navGroupCount = $derived(visibleSections.length + (showLegalColumn ? 1 : 0));
	let brandColumnClass = $derived(navGroupCount >= 4 ? 'lg:col-span-3' : 'lg:col-span-4');

	// Tracks follow the group count: a fixed four left an empty track with the
	// default three groups and squeezed every label into 132px. Four groups need
	// the tighter gutter plus the nine-track nav to keep the longest default
	// label, "About This Project", on one line. Literals only — Tailwind never
	// sees an interpolated class.
	function navColumnClass(count: number): string {
		if (count >= 4) return 'sm:grid-cols-2 md:grid-cols-4 lg:gap-x-6';
		if (count === 3) return 'sm:grid-cols-3';
		if (count === 2) return 'sm:grid-cols-2';
		return 'sm:grid-cols-1';
	}

	let navGridClass = $derived(navColumnClass(navGroupCount));

	function buildDefaultSections(): FooterSection[] {
		const contactLinks: FooterLink[] = [];
		if (legal.settings.operator.email) {
			contactLinks.push({
				label: m.footer_email(),
				href: `mailto:${legal.settings.operator.email}`
			});
		}
		return [
			{
				title: m.footer_about(),
				links: pages ?? []
			},
			{
				title: m.footer_more(),
				links: [
					{ label: m.footer_photos(), href: '/photos' },
					{ label: m.footer_projects(), href: '/projects' },
					{ label: m.footer_quotes(), href: '/quotes' },
					{ label: m.footer_friends(), href: '/friends' }
				]
			},
			{
				title: m.footer_contact(),
				links: contactLinks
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
			<div class={cn('flex flex-col gap-4 md:col-span-2', brandColumnClass)}>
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
			{#if navGroupCount > 0}
				<div
					class={cn(
						'grid grid-cols-2 gap-x-4 gap-y-8 sm:gap-x-8 md:col-span-2',
						navGroupCount >= 4 ? 'lg:col-span-9' : 'lg:col-span-8',
						navGridClass
					)}
				>
					{#each visibleSections as section (section.title)}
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
					{/each}

					{#if showLegalColumn}
						<div class="flex flex-col gap-3" data-legal-section>
							<h2 class="text-sm font-semibold text-foreground">{m.legal_footer_title()}</h2>
							{#if legalLinksInColumn}
								<FooterLegalLinks links={legalFooter.links} variant="column" />
							{/if}
							{#if legalNoticesInColumn}
								<FooterLegalNotices notices={legalFooter.notices} variant="column" />
							{/if}
						</div>
					{/if}
				</div>
			{/if}
		</div>

		<!-- Bottom bar -->
		<div
			class="flex flex-col gap-3 border-t border-border/60 py-5 text-xs text-foreground/85 sm:flex-row sm:items-center sm:justify-between"
			aria-label={m.footer_bottom_aria()}
		>
			<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
				<FooterCopyright copyright={legalFooter.copyright} />
				{#if legalNoticesInBottom}
					<FooterLegalNotices notices={legalFooter.notices} variant="bottom" />
				{/if}
				{#if legalLinksInBottom}
					<FooterLegalLinks links={legalFooter.links} variant="bottom" />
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

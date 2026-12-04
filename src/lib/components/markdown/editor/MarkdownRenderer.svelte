<script lang="ts">
	import { onDestroy, mount, unmount, untrack } from 'svelte';
	import { cn } from '$lib/utils';
	import {
		renderMarkdownToHtmlSync,
		type MarkdownRendererProps
	} from '$lib/components/markdown/editor/markdown-config';
	import EmbedCard from '$lib/components/markdown/embed/EmbedCard.svelte';
	import type { EmbedProviderId } from '$lib/components/markdown/embed/registry';
	import LinkCard from '$lib/components/markdown/link-card/LinkCard.svelte';
	import {
		LINK_CARD_MOUNT_CLASS,
		LINK_CARD_PLACEHOLDER_CLASS
	} from '$lib/components/markdown/link-card/placeholder';
	import { attachMagnetLinks } from '$lib/components/markdown/link-magnet';
	import { attachContentLightbox } from '$lib/components/markdown/content-lightbox';
	import { attachCarouselControls } from '$lib/components/markdown/grid/carousel-controls';
	import PhotosViewerOverlay from '$lib/components/photos/photos-viewer-overlay.svelte';
	import type { PlainImageSource } from '$lib/components/photos/viewer-source';
	import { scheduleMermaidRender } from './mermaid-client';
	import { m } from '$lib/paraglide/messages';
	import { themeStore } from '$lib/stores/theme.svelte';

	let {
		source,
		html: htmlProp,
		class: className,
		prose = false,
		children
	}: MarkdownRendererProps = $props();

	// Prefer the pre-rendered HTML (passed in by +page.server.ts on SSR)
	// otherwise render synchronously on the client (no Shiki highlighting)
	const renderedHtml = $derived(htmlProp ?? (source ? renderMarkdownToHtmlSync(source) : ''));
	const isEmpty = $derived(!renderedHtml);

	// Client enhancement (spec 3.4/7): upgrade every placeholder anchor to a
	// card component. SSR and no-JS keep the anchors themselves, so the
	// fallback stays a working plain link.
	let articleEl: HTMLElement | undefined = $state();
	const cardInstances: Array<ReturnType<typeof mount>> = [];
	const carouselCleanups: Array<() => void> = [];
	let detachMagnet: (() => void) | null = null;
	let uid = '';

	// Content lightbox (3d): set on first open and kept mounted afterwards so
	// the dialog's close animation and focus restore are never cut short.
	let lightboxSource = $state<PlainImageSource | null>(null);
	let lightboxOpen = $state(false);

	// The enhancement is reactive: `{@html}` swaps the article's children
	// whenever the rendered HTML changes, so the effect re-runs after every
	// such update — previously-mounted cards are unmounted first, the fresh
	// nodes are enhanced and the new anchors upgraded again.
	$effect(() => {
		void renderedHtml;
		// A re-rendered article (SPA navigation) while the lightbox is open
		// would keep showing the previous content with its modal trap still
		// armed - close it before re-enhancing. Runs before the article guard so a
		// swap-to-empty also closes. The restore
		// target is gone with the old tree, so focus lands on body - the same
		// outcome as a full page load, accepted.
		// untrack: the effect must not re-run because of its own state write.
		if (untrack(() => lightboxOpen)) lightboxOpen = false;
		for (const cleanup of carouselCleanups) cleanup();
		carouselCleanups.length = 0;
		const article = articleEl;
		if (!article) return;
		for (const instance of cardInstances) unmount(instance);
		cardInstances.length = 0;
		detachMagnet?.();
		detachMagnet = null;
		uid ||= Math.random().toString(36).slice(2, 8);
		enhanceTabs(article, uid);
		enhanceCarousels(article, uid);
		for (const anchor of article.querySelectorAll('a.embed-card')) {
			// The data-embed attribute is pipeline output from the closed registry
			const provider = (anchor.getAttribute('data-embed') ?? 'generic') as
				EmbedProviderId | 'generic';
			const url = anchor.getAttribute('data-url') ?? anchor.getAttribute('href') ?? '';
			const title = anchor.textContent?.trim() || url;
			const host = document.createElement('div');
			anchor.replaceWith(host);
			cardInstances.push(mount(EmbedCard, { target: host, props: { provider, url, title } }));
		}
		// Standalone bare https URLs (a line holding only the URL) arrive as placeholder
		// anchors. The card is static - zero requests of its own - so the
		// upgrade needs no fetch and the no-JS fallback stays the plain link.
		for (const anchor of article.querySelectorAll(`a.${LINK_CARD_PLACEHOLDER_CLASS}`)) {
			const url = anchor.getAttribute('data-url') ?? anchor.getAttribute('href') ?? '';
			if (!url) continue;
			const host = document.createElement('div');
			host.className = LINK_CARD_MOUNT_CLASS;
			anchor.replaceWith(host);
			cardInstances.push(mount(LinkCard, { target: host, props: { url, title: url } }));
		}
		// mermaid diagrams (spec 3.3/7): lazy import + render, raw text degrades
		scheduleMermaidRender([...article.querySelectorAll<HTMLElement>('.mermaid')]);
		// inline-link magnet hover (publish side only; the editor keeps
		// zero-offset text and uses LinkHoverEditor instead). The returned
		// cleanup runs both on the next {@html} swap and on destroy.
		detachMagnet = attachMagnetLinks(article);
		// Article images open the shared overlay viewer (3d content lightbox).
		// Node-level listeners only; nothing to detach.
		attachContentLightbox(article, (source) => {
			lightboxSource = source;
			lightboxOpen = true;
		});
	});

	// A theme flip re-renders the diagrams (their palette is baked at render
	// time); the archive filter keeps the first run and same-flush content
	// swaps from queueing anything.
	$effect(() => {
		void themeStore.resolved;
		const article = articleEl;
		if (!article) return;
		scheduleMermaidRender([...article.querySelectorAll<HTMLElement>('.mermaid[data-md-source]')]);
	});
	onDestroy(() => {
		for (const cleanup of carouselCleanups) cleanup();
		carouselCleanups.length = 0;
		for (const instance of cardInstances) unmount(instance);
		cardInstances.length = 0;
		detachMagnet?.();
		detachMagnet = null;
	});

	/**
	 * Carousel enhancement: native overflow/scroll snap remains the baseline,
	 * while the mounted view adds arrow buttons, dots and live edge state.
	 * Observers outlive the article swap, so their cleanup is owned by the
	 * effect rather than relying on node removal.
	 */
	function enhanceCarousels(article: HTMLElement, uid: string): void {
		article.querySelectorAll<HTMLElement>('[data-layout="carousel"]').forEach((carousel, index) => {
			carousel.id ||= `md-carousel-${uid}-${index}`;
			carousel.setAttribute('tabindex', '0');
			carousel.setAttribute('role', 'region');
			carousel.setAttribute('aria-roledescription', m.md_carousel());
			carousel.setAttribute('aria-label', m.md_carousel_label());
			carouselCleanups.push(
				attachCarouselControls(carousel, {
					previous: m.md_carousel_prev(),
					next: m.md_carousel_next(),
					goTo: (index) => m.md_carousel_go_to({ index })
				})
			);
		});
	}

	function enhanceTabs(article: HTMLElement, uid: string): void {
		article.querySelectorAll('.md-tabs').forEach((tabs, tabsIndex) => {
			const panels = Array.from(tabs.children).filter(
				(child): child is HTMLElement =>
					child instanceof HTMLElement && child.classList.contains('md-tab')
			);
			const labels = panels
				.map((panel) =>
					Array.from(panel.children).find(
						(child): child is HTMLElement =>
							child instanceof HTMLElement && child.classList.contains('md-tab-label')
					)
				)
				.filter((label): label is HTMLElement => label !== undefined);
			if (panels.length === 0 || labels.length !== panels.length) return;

			tabs.setAttribute('role', 'tablist');

			const activate = (activeIndex: number, focus = false) => {
				panels.forEach((panel, index) => {
					const label = labels[index];
					const active = index === activeIndex;
					const panelId = `md-tab-${uid}-${tabsIndex}-${index}`;
					panel.id = panelId;
					label.id = `${panelId}-label`;
					label.setAttribute('role', 'tab');
					label.setAttribute('aria-selected', String(active));
					label.setAttribute('aria-controls', panelId);
					label.tabIndex = active ? 0 : -1;
					panel.setAttribute('role', 'tabpanel');
					panel.setAttribute('aria-labelledby', label.id);
					panel.toggleAttribute('hidden', !active);
				});
				if (focus) labels[activeIndex].focus();
			};

			const count = panels.length;
			labels.forEach((label, index) => {
				label.addEventListener('click', () => activate(index));
				label.addEventListener('keydown', (event) => {
					// Enter/Space activate the focused tab (ARIA tabs pattern)
					if (event.key === 'Enter' || event.key === ' ') {
						event.preventDefault();
						activate(index, true);
						return;
					}
					let next: number;
					if (event.key === 'ArrowRight') next = (index + 1) % count;
					else if (event.key === 'ArrowLeft') next = (index - 1 + count) % count;
					else if (event.key === 'Home') next = 0;
					else if (event.key === 'End') next = count - 1;
					else return;
					event.preventDefault();
					activate(next, true);
				});
			});

			activate(0);
		});
	}
</script>

{#if isEmpty}
	{@render children?.()}
{:else}
	<article
		bind:this={articleEl}
		class={cn(
			prose && 'prose max-w-none',
			'markdown-body',
			// Block-level wide constructs scroll inside their own box (pre/table/
			// .katex-display below). Inline runs have no such box, so an
			// unbreakable token (40-char mention, bare URL, identifier) would set
			// the article's width; on mobile the layout viewport then widens to
			// fit it and the whole page gains a horizontal scrollbar. Giving text
			// a break opportunity keeps it inside the column instead.
			'wrap-break-word',
			'[&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted/50 [&_pre]:p-4',
			'[&_code]:rounded [&_code]:bg-muted/50 [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-sm',
			'[&_pre_code]:bg-transparent [&_pre_code]:p-0',
			'[&_table]:block [&_table]:w-full [&_table]:overflow-x-auto',
			'[&_img]:max-w-full [&_img]:rounded-lg',
			'[&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground [&_blockquote]:italic',
			'[&_ul]:list-disc [&_ul]:pl-6',
			'[&_ol]:list-decimal [&_ol]:pl-6',
			'[&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden',
			'[&_.katex]:text-base',
			className
		)}
	>
		<!-- eslint-disable-next-line svelte/no-at-html-tags -- Safe: HTML is sanitized by rehype-sanitize -->
		{@html renderedHtml}
	</article>
{/if}

{#if lightboxSource}
	<PhotosViewerOverlay bind:open={lightboxOpen} plain={lightboxSource} />
{/if}

<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import IconChevronDown from '@tabler/icons-svelte-runes/icons/chevron-down';
	import { cn } from '$lib/utils';
	import ProgressRing from '../article-layout/progress-ring.svelte';
	import type { TocNode } from './types';

	interface Props {
		nodes: TocNode[];
		activeId: string | null;
		expandedIds: ReadonlySet<string>;
		/** Article reading progress, 0–100. */
		progress: number;
		/** Distinguishes multiple instances; panel ids must be unique per document. */
		idPrefix: string;
		onToggle: (id: string) => void;
		onNavigate?: (id: string) => void;
	}

	let { nodes, activeId, expandedIds, progress, idPrefix, onToggle, onNavigate }: Props = $props();

	const label = m.content_toc_label();
	const percent = $derived(Math.round(Math.min(100, Math.max(0, progress))));
	let listEl = $state<HTMLElement | null>(null);
	let indicatorTop = $state(0);
	let indicatorHeight = $state(0);
	let indicatorVisible = $state(false);

	function panelId(node: TocNode): string {
		return `${idPrefix}-toc-panel-${node.id}`;
	}

	function activeLink(list: HTMLElement): HTMLElement | null {
		if (!activeId) return null;
		return (
			Array.from(list.querySelectorAll<HTMLElement>('[data-toc-id]')).find(
				(element) => element.dataset.tocId === activeId
			) ?? null
		);
	}

	function measure(list: HTMLElement): void {
		const link = activeLink(list);
		if (!link) {
			indicatorVisible = false;
			return;
		}
		const listRect = list.getBoundingClientRect();
		const linkRect = link.getBoundingClientRect();
		indicatorTop = linkRect.top - listRect.top + list.scrollTop;
		indicatorHeight = linkRect.height;
		indicatorVisible = true;
	}

	/** Scroll only the TOC's own list; never drag the article with it. */
	function revealActive(list: HTMLElement): void {
		const link = activeLink(list);
		if (!link) return;
		const listRect = list.getBoundingClientRect();
		const linkRect = link.getBoundingClientRect();
		const target =
			linkRect.top - listRect.top + list.scrollTop - list.clientHeight / 2 + linkRect.height / 2;
		const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		list.scrollTo({ top: Math.max(0, target), behavior: reduceMotion ? 'auto' : 'smooth' });
	}

	// The active row moves only after an active change (or a resize); toggling a
	// group remeasures after the grid transition settles but must not scroll.
	$effect(() => {
		const list = listEl;
		if (!list || !activeId) return;
		const timers = [0, 350].map((delay) =>
			setTimeout(() => {
				if (listEl !== list) return;
				if (delay === 0) revealActive(list);
				measure(list);
			}, delay)
		);
		return () => {
			for (const timer of timers) clearTimeout(timer);
		};
	});

	$effect(() => {
		const list = listEl;
		// Reading size subscribes to every mutation of the reactive set.
		const version = expandedIds.size;
		void version;
		if (!list) return;
		const timer = setTimeout(() => measure(list), 350);
		return () => clearTimeout(timer);
	});

	$effect(() => {
		const list = listEl;
		if (!list) return;
		const observer = new ResizeObserver(() => measure(list));
		observer.observe(list);
		const onResize = () => measure(list);
		window.addEventListener('resize', onResize);
		measure(list);
		return () => {
			observer.disconnect();
			window.removeEventListener('resize', onResize);
		};
	});
</script>

<!-- A fixed TOC height keeps the action group below at a predictable position:
     8rem sticky offsets + 15rem reserved for the actions. The list scrolls. -->
<nav
	aria-label={label}
	class="flex h-[min(24rem,calc(100svh-23rem))] min-h-0 flex-col"
	data-slot="toc"
>
	<div
		class="flex shrink-0 items-center gap-1.5 px-2 py-1 text-[11px] text-muted-foreground/60"
		role="progressbar"
		aria-label={m.reader_progress_aria({ percent })}
		aria-valuemin={0}
		aria-valuemax={100}
		aria-valuenow={percent}
		data-slot="toc-progress"
	>
		<ProgressRing {percent} class="size-3.5" />
		<span aria-hidden="true" class="tabular-nums">{percent}%</span>
	</div>

	<div
		bind:this={listEl}
		class="relative min-h-0 flex-1 [scrollbar-width:none] overflow-y-auto overscroll-contain px-2 py-1 [&::-webkit-scrollbar]:hidden"
	>
		<span
			aria-hidden="true"
			class="pointer-events-none absolute left-2 w-0.5 rounded-full bg-linear-to-b from-primary-text from-80% to-transparent opacity-0 transition-[top,height,opacity] duration-300 ease-out motion-reduce:transition-none"
			style:top={`${indicatorTop}px`}
			style:height={`${indicatorHeight}px`}
			style:opacity={indicatorVisible ? 1 : 0}
			data-slot="toc-indicator"
		></span>

		{#snippet tree(items: TocNode[], level: number)}
			<ul class="flex flex-col gap-0.5">
				{#each items as node (node.id)}
					{@const open = expandedIds.has(node.id)}
					{@const active = node.id === activeId}
					<li>
						<div class="flex items-start gap-0.5">
							<a
								href={`#${encodeURIComponent(node.id)}`}
								data-toc-id={node.id}
								title={node.text}
								aria-current={active ? 'location' : undefined}
								class={cn(
									'min-w-0 flex-1 truncate rounded-sm py-1 pe-1 text-start text-[13px] leading-snug transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring',
									active
										? 'font-medium text-primary-text'
										: 'text-muted-foreground/70 hover:text-foreground'
								)}
								style:padding-inline-start={`${0.5 + level * 0.65}rem`}
								onclick={() => onNavigate?.(node.id)}
							>
								{node.text}
							</a>
							{#if node.children.length > 0}
								<button
									type="button"
									aria-expanded={open}
									aria-controls={panelId(node)}
									aria-label={open
										? m.content_toc_collapse({ title: node.text })
										: m.content_toc_expand({ title: node.text })}
									class="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground/60 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
									onclick={() => onToggle(node.id)}
								>
									<IconChevronDown
										class={cn(
											'size-3.5 transition-transform duration-200 motion-reduce:transition-none',
											!open && '-rotate-90'
										)}
									/>
								</button>
							{/if}
						</div>
						{#if node.children.length > 0}
							<div
								id={panelId(node)}
								class={cn(
									'grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none',
									open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
								)}
								inert={!open}
							>
								<div class="min-h-0 overflow-hidden">
									{@render tree(node.children, level + 1)}
								</div>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/snippet}

		{@render tree(nodes, 0)}
	</div>
</nav>

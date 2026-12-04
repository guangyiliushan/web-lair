<script lang="ts">
	import { contentProgress } from '$lib/components/presence/presence-client';
	import { SvelteSet } from 'svelte/reactivity';
	import type { Snippet } from 'svelte';
	import TocNav from './toc-nav.svelte';
	import {
		buildTocTree,
		findTocNode,
		firstTocId,
		flattenTocTree,
		pickActiveHeading,
		pathToNode,
		subtreeIds
	} from './toc-tree';
	import type { TocHeading } from './types';

	interface Props {
		headings: TocHeading[];
		/** The article body container (comments/footer excluded). */
		container: HTMLElement | null;
		/** Optional actions rendered under the TOC inside the same sticky rail. */
		children?: Snippet;
	}

	let { headings, container, children }: Props = $props();

	const tree = $derived(buildTocTree(headings));
	const flat = $derived(flattenTocTree(tree));
	const headingKey = $derived(headings.map((heading) => heading.id).join('\u0000'));

	let activeId = $state<string | null>(null);
	/** Reactive collection: mutating it is enough to update the TOC. */
	const expandedIds = new SvelteSet<string>();
	let progress = $state(0);
	let frame = 0;

	/** Reading line: fixed header height plus breathing room. */
	const READ_LINE = 120;

	function resetExpanded(): void {
		const first = firstTocId(tree);
		activeId = null;
		expandedIds.clear();
		if (first) expandedIds.add(first);
	}

	$effect(() => {
		void headingKey;
		resetExpanded();
	});

	function syncActive(): void {
		const body = container;
		if (!body) return;

		const positions = flat.flatMap((node) => {
			const target = document.getElementById(node.id);
			return target ? [{ id: node.id, top: target.getBoundingClientRect().top }] : [];
		});
		if (positions.length === 0) return;

		const atBottom =
			window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
		const next = pickActiveHeading(positions, READ_LINE, atBottom);
		if (!next || next === activeId) return;

		activeId = next;
		expandedIds.clear();
		for (const ancestorId of pathToNode(tree, next)) expandedIds.add(ancestorId);
	}

	$effect(() => {
		const body = container;
		void headingKey;
		if (!body) return;

		const measure = (): void => {
			frame = 0;
			const rect = body.getBoundingClientRect();
			progress = contentProgress({ top: rect.top, height: rect.height }, window.innerHeight);
			syncActive();
		};
		const schedule = (): void => {
			if (frame === 0) frame = requestAnimationFrame(measure);
		};

		const observer = new ResizeObserver(schedule);
		observer.observe(body);
		window.addEventListener('scroll', schedule, { passive: true });
		window.addEventListener('resize', schedule, { passive: true });
		measure();

		return () => {
			if (frame !== 0) cancelAnimationFrame(frame);
			observer.disconnect();
			window.removeEventListener('scroll', schedule);
			window.removeEventListener('resize', schedule);
		};
	});

	// Deep links (including back/forward) move the marker even before a scroll.
	$effect(() => {
		const syncFromHash = (): void => {
			const raw = window.location.hash.slice(1);
			if (!raw) return;
			let id = raw;
			try {
				id = decodeURIComponent(raw);
			} catch {
				// keep the raw hash; it will simply not match a heading
			}
			if (!flat.some((node) => node.id === id)) return;
			activeId = id;
			expandedIds.clear();
			for (const ancestorId of pathToNode(tree, id)) expandedIds.add(ancestorId);
		};

		syncFromHash();
		window.addEventListener('hashchange', syncFromHash);
		return () => window.removeEventListener('hashchange', syncFromHash);
	});

	/** Accordion: opening one group closes every other branch. */
	function toggleGroup(id: string): void {
		const node = findTocNode(tree, id);
		if (!node) return;

		if (expandedIds.has(id)) {
			for (const descendantId of subtreeIds(node)) expandedIds.delete(descendantId);
		} else {
			expandedIds.clear();
			for (const ancestorId of pathToNode(tree, id)) expandedIds.add(ancestorId);
		}
	}

	function handleNavigate(id: string): void {
		activeId = id;
		expandedIds.clear();
		for (const ancestorId of pathToNode(tree, id)) expandedIds.add(ancestorId);
	}
</script>

{#if flat.length >= 2}
	<div class="sticky top-24 flex max-h-[calc(100svh-8rem)] flex-col" data-slot="toc-rail">
		<TocNav
			nodes={tree}
			{activeId}
			{expandedIds}
			{progress}
			idPrefix="rail"
			onToggle={toggleGroup}
			onNavigate={handleNavigate}
		/>
		{#if children}
			{@render children()}
		{/if}
	</div>
{/if}

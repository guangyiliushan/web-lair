<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import IconList from '@tabler/icons-svelte-runes/icons/list';
	import { buildTocTree, flattenTocTree } from '../table-of-contents/toc-tree';
	import type { TocHeading } from '../table-of-contents/types';

	interface Props {
		headings: TocHeading[];
	}

	let { headings }: Props = $props();

	const tree = $derived(buildTocTree(headings));
	const flat = $derived(flattenTocTree(tree));
</script>

{#if flat.length >= 2}
	<details
		class="article-inline-toc group mt-6 rounded-lg border border-border/50 bg-muted/20"
		data-slot="inline-toc"
	>
		<summary
			class="flex cursor-pointer list-none items-center gap-2 px-4 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
		>
			<IconList class="size-3.5" />
			<span>{m.content_toc_label()}</span>
		</summary>
		<ul class="max-h-[50svh] overflow-y-auto overscroll-contain px-4 pb-3">
			{#each flat as node (node.id)}
				<li>
					<a
						href={`#${encodeURIComponent(node.id)}`}
						title={node.text}
						class="block truncate py-1 text-[13px] leading-snug text-muted-foreground/70 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
						style:padding-inline-start={`${0.5 + node.level * 0.65}rem`}
					>
						{node.text}
					</a>
				</li>
			{/each}
		</ul>
	</details>
{/if}

<script lang="ts">
	import { siteHref } from '$lib/utils/href';
	import LockMark from '$lib/components/notes/LockMark.svelte';

	export interface NoteRowItem {
		slug: string;
		title: string;
		date: string;
		excerpt: string | null;
		image: string | null;
		locked: boolean;
	}

	let { items }: { items: NoteRowItem[] } = $props();
</script>

<ul class="min-w-0">
	{#each items as item (item.slug)}
		<li class="list-none">
			<a
				href={siteHref(`/notes/${item.slug}`)}
				class="group -mx-3 flex items-start gap-4 rounded-md border-b border-foreground/5 px-3 py-4 transition-[background] duration-300 ease-out hover:bg-linear-to-r hover:from-transparent hover:via-primary/6 hover:to-transparent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:gap-5"
			>
				{#if item.image}
					<span
						class="block w-28 shrink-0 overflow-hidden rounded-md border border-border/30 bg-muted sm:w-44"
					>
						<img
							src={item.image}
							alt=""
							loading="lazy"
							class="aspect-video w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
						/>
					</span>
				{/if}
				<span class="min-w-0 flex-1 py-0.5">
					<span class="flex items-center gap-1.5">
						<span
							class="min-w-0 truncate text-sm font-normal text-foreground/85 transition-colors duration-200 group-hover:text-primary group-focus-visible:text-primary"
						>
							{item.title}
						</span>
						{#if item.locked}
							<LockMark class="size-3.5 shrink-0 text-muted-foreground/60" />
						{/if}
					</span>
					{#if item.excerpt}
						<span class="mt-1 line-clamp-2 text-xs leading-normal text-muted-foreground">
							{item.excerpt}
						</span>
					{/if}
					<span class="mt-2 block text-xs text-muted-foreground tabular-nums">
						{item.date}
					</span>
				</span>
			</a>
		</li>
	{/each}
</ul>

<script lang="ts">
	import { resolve } from '$app/paths';
	import * as Card from '$lib/components/ui/card';
	import { siteHref } from '$lib/utils/href';
	import LockMark from '$lib/components/notes/LockMark.svelte';
	import IconArrowRight from '@tabler/icons-svelte-runes/icons/arrow-right';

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

<ul class="flex min-w-0 flex-col gap-5">
	{#each items as item (item.slug)}
		<li class="list-none">
			<a
				href={resolve(siteHref(`/notes/${item.slug}`) as '/notes/[slug]')}
				class="group block rounded-xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
			>
				<Card.Root
					class="gap-0 rounded-xl bg-card p-0 ring-1 ring-border/70 transition-[transform,box-shadow,background-color] duration-200 ease-out group-hover:-translate-y-0.5 group-hover:shadow-md motion-reduce:transform-none motion-reduce:transition-none"
				>
					{#if item.image}
						<div
							data-slot="note-cover"
							class="relative h-28 overflow-hidden bg-muted sm:h-32 md:h-36"
						>
							<img
								src={item.image}
								alt=""
								loading="lazy"
								decoding="async"
								class="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.02] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
							/>
						</div>
					{/if}

					<Card.Content class="flex flex-col gap-3 p-4 sm:p-5">
						<Card.Header class="gap-2 p-0">
							<div class="flex items-start gap-2">
								<Card.Title
									class="line-clamp-2 min-h-12 min-w-0 flex-1 text-base leading-6 font-medium text-foreground transition-colors duration-200 group-hover:text-primary"
								>
									{item.title}
								</Card.Title>
								{#if item.locked}
									<LockMark class="mt-1 size-4 text-muted-foreground/70" />
								{/if}
							</div>
							{#if item.excerpt}
								<Card.Description class="line-clamp-2 text-sm leading-relaxed">
									{item.excerpt}
								</Card.Description>
							{/if}
						</Card.Header>

						<Card.Footer
							class="mt-1 flex justify-between border-0 bg-transparent p-0 text-xs text-muted-foreground tabular-nums"
						>
							<span>{item.date}</span>
							<IconArrowRight
								aria-hidden="true"
								class="size-4 shrink-0 text-primary/70 transition-transform duration-200 group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0"
							/>
						</Card.Footer>
					</Card.Content>
				</Card.Root>
			</a>
		</li>
	{/each}
</ul>

<script lang="ts">
	import { cn } from '$lib/utils';

	type FilterChip = { href: string; label: string; active: boolean; hint?: string | number };

	let {
		items,
		ariaLabel,
		class: className
	}: { items: readonly FilterChip[]; ariaLabel: string; class?: string } = $props();
</script>

<nav class={cn('flex flex-wrap gap-1.5', className)} aria-label={ariaLabel}>
	{#each items as item (item.href)}
		<a
			href={item.href}
			class={cn(
				'rounded-full px-3 py-1 text-xs whitespace-nowrap transition-colors',
				item.active
					? 'bg-primary/10 text-primary'
					: 'text-muted-foreground hover:bg-muted hover:text-foreground'
			)}
			aria-current={item.active ? 'true' : undefined}
		>
			{item.label}{#if item.hint !== undefined}<span
					class="ml-1 text-muted-foreground/50 tabular-nums">{item.hint}</span
				>{/if}
		</a>
	{/each}
</nav>

<script lang="ts">
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();
</script>

<div class="mt-6 w-full px-4 sm:px-6 lg:mt-20 lg:px-8">
	<div class="mx-auto w-full max-w-3xl min-w-0">
		{@render children()}
	</div>
</div>

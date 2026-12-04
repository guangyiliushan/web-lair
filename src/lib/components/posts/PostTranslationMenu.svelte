<script lang="ts">
	import TranslationMenu from '$lib/components/content/TranslationMenu.svelte';

	/**
	 * Posts' language switcher. The markup lives in the shared component; this
	 * wrapper only pins the post-specific test id the e2e suite drives.
	 */

	interface Translation {
		lang: string;
		path: string;
		isSource: boolean;
	}

	interface Props {
		translations: Translation[];
		current: string;
	}

	let { translations, current }: Props = $props();
</script>

<TranslationMenu {translations} {current} testId="post-translation" />

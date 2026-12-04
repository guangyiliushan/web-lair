<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { m } from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import IconArrowUp from '@tabler/icons-svelte-runes/icons/arrow-up';
	import IconBell from '@tabler/icons-svelte-runes/icons/bell';
	import IconCheck from '@tabler/icons-svelte-runes/icons/check';
	import IconMessageCircle from '@tabler/icons-svelte-runes/icons/message-circle';
	import IconRss from '@tabler/icons-svelte-runes/icons/rss';
	import IconShare3 from '@tabler/icons-svelte-runes/icons/share-3';
	import { onDestroy, type Component } from 'svelte';

	type Variant = 'rail' | 'inline';
	type Feedback = 'copied' | 'failed' | null;

	interface Props {
		variant: Variant;
		title: string;
		commentsHref?: string | null;
		subscribeHref: string;
		rssHref: string;
		class?: string;
	}

	let { variant, title, commentsHref, subscribeHref, rssHref, class: className }: Props = $props();

	let feedback = $state<Feedback>(null);
	let feedbackTimer = 0;

	const shareLabel = $derived(
		feedback === 'copied'
			? m.content_action_share_copied()
			: feedback === 'failed'
				? m.content_action_share_failed()
				: m.content_action_share()
	);
	const statusText = $derived(
		feedback === 'copied'
			? m.content_action_share_copied()
			: feedback === 'failed'
				? m.content_action_share_failed()
				: ''
	);

	const groupClass = $derived(
		variant === 'inline'
			? 'flex flex-wrap items-center gap-2'
			: 'mt-1 flex shrink-0 max-h-[400px] flex-col gap-1 overflow-x-hidden overflow-y-auto border-t border-border/40 p-2 transition-opacity duration-300'
	);
	const buttonClass = $derived(
		variant === 'inline'
			? 'inline-flex h-8 items-center gap-1.5 rounded-md border border-border/60 bg-card/40 px-2.5 text-xs text-muted-foreground transition-colors outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'
			: 'group flex h-10 items-center gap-2 rounded-lg px-2 text-muted-foreground transition-colors outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'
	);
	const iconClass = $derived(
		variant === 'inline'
			? 'size-4 shrink-0'
			: 'size-5 shrink-0 transition-transform duration-200 group-hover:scale-110 motion-reduce:transform-none'
	);
	const labelClass = $derived(
		variant === 'inline'
			? 'whitespace-nowrap'
			: 'max-w-0 overflow-hidden whitespace-nowrap text-[13px] opacity-0 -translate-x-1 transition-[max-width,opacity,transform] duration-200 group-hover:max-w-[104px] group-hover:translate-x-0 group-hover:opacity-100 group-focus-visible:max-w-[104px] group-focus-visible:translate-x-0 group-focus-visible:opacity-100 motion-reduce:transition-none'
	);

	function clearFeedbackLater(): void {
		window.clearTimeout(feedbackTimer);
		feedbackTimer = window.setTimeout(() => {
			feedback = null;
		}, 2200);
	}

	async function copyText(text: string): Promise<void> {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return;
		}

		const area = document.createElement('textarea');
		area.value = text;
		area.setAttribute('readonly', '');
		area.style.position = 'fixed';
		area.style.opacity = '0';
		document.body.appendChild(area);
		area.select();
		const copied = document.execCommand('copy');
		area.remove();
		if (!copied) throw new Error('copy failed');
	}

	async function shareArticle(): Promise<void> {
		const url = window.location.href;
		if (navigator.share) {
			try {
				await navigator.share({ title, url });
				return;
			} catch (error) {
				if (error instanceof DOMException && error.name === 'AbortError') return;
			}
		}

		try {
			await copyText(url);
			feedback = 'copied';
		} catch {
			feedback = 'failed';
		}
		clearFeedbackLater();
	}

	function backToTop(): void {
		const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
		replaceState(`${window.location.pathname}${window.location.search}`, history.state);
	}

	onDestroy(() => {
		window.clearTimeout(feedbackTimer);
	});

	interface ActionProps {
		id: string;
		icon: Component<{ class?: string }>;
		label: string;
		href?: string;
		onclick?: () => void;
	}
</script>

{#snippet actionLabel(action: ActionProps)}
	<span class={labelClass} aria-hidden="true">{action.label}</span>
{/snippet}

{#snippet actionButton(action: ActionProps)}
	{@const Icon = action.icon}
	{#if action.href}
		<a
			href={action.href}
			class={buttonClass}
			aria-label={action.label}
			title={action.label}
			data-action={action.id}
		>
			<Icon class={iconClass} />
			{@render actionLabel(action)}
		</a>
	{:else}
		<button
			type="button"
			class={buttonClass}
			aria-label={action.label}
			title={action.label}
			onclick={action.onclick}
			data-action={action.id}
		>
			<Icon class={iconClass} />
			{@render actionLabel(action)}
		</button>
	{/if}
{/snippet}

<aside
	class={cn(groupClass, className)}
	aria-label={m.content_actions_label()}
	data-slot="article-actions"
	data-variant={variant}
>
	{@render actionButton({
		id: 'share',
		icon: feedback === 'copied' ? IconCheck : IconShare3,
		label: shareLabel,
		onclick: shareArticle
	})}
	{@render actionButton({
		id: 'subscribe',
		icon: IconBell,
		label: m.content_action_subscribe(),
		href: subscribeHref
	})}
	{@render actionButton({ id: 'rss', icon: IconRss, label: m.content_action_rss(), href: rssHref })}
	{#if commentsHref}
		{@render actionButton({
			id: 'comments',
			icon: IconMessageCircle,
			label: m.content_action_comments(),
			href: commentsHref
		})}
	{/if}
	{@render actionButton({
		id: 'top',
		icon: IconArrowUp,
		label: m.content_action_back_to_top(),
		onclick: backToTop
	})}
	<span class="sr-only" aria-live="polite">{statusText}</span>
</aside>

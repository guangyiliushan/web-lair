<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { localizeHref } from '$lib/paraglide/runtime';
	import CommentComposer from './CommentComposer.svelte';
	import CommentItem from './CommentItem.svelte';
	import type { CommentFormState, CommentTargetType, ThreadsPage } from './types';

	interface Props {
		/** Exclusive-arc target kind (frozen API for the notes/pages mounts). */
		targetType: CommentTargetType;
		/** Assembled threads from `services/comments.ts#loadThreads`. */
		threads: ThreadsPage;
		/** Viewer may submit right now (signed in + verified + thread open). */
		canComment: boolean;
		/** Signed-in viewer's email verification state (hint when false). */
		emailVerified: boolean;
		/** Login link for guests; null once signed in. */
		loginUrl: string | null;
		/** Latest form action result (page form), when present. */
		form?: CommentFormState | null;
		/** Show the privacy notice under the composer. */
		privacyNotice?: boolean;
		/** Offer the public-country opt-in checkbox. */
		countryOptIn?: boolean;
		/** New comments are closed (site or per-post switch). */
		commentsClosed?: boolean;
	}

	let {
		targetType,
		threads,
		canComment,
		emailVerified,
		loginUrl,
		form = null,
		privacyNotice = false,
		countryOptIn = false,
		commentsClosed = false
	}: Props = $props();

	// View-model compat: `orphans`/`orphanCount` are optional so producers
	// from before segment anchors keep rendering (derive instead of crashing).
	const orphans = $derived(threads.orphans ?? []);
	const orphanCount = $derived(threads.orphanCount ?? orphans.length);

	// A failed submission/action renders one section-level alert; pull focus
	// to it so a reader deep in the thread is not left guessing.
	let messageEl = $state<HTMLElement | null>(null);
	$effect(() => {
		// The segment panel renders the same message and owns focus while open;
		// stealing it here would scroll the reader away from their composer.
		if (form?.message && !document.querySelector('[data-slot="comment-selection-panel"]')) {
			messageEl?.focus();
		}
	});

	// `#comment-<id>` deep links land on a list row. A folded orphan (stale or
	// cross-language thread) lives inside a closed <details>: open the fold
	// before scrolling, or the target the link promised would stay invisible.
	$effect(() => {
		const reveal = () => {
			const hash = window.location.hash;
			if (!hash.startsWith('#comment-')) return;
			const id = hash.slice('#comment-'.length);
			if (!/^[\w-]+$/.test(id)) return;
			const target = document.getElementById(`comment-${id}`);
			if (!target) return;
			const fold = target.closest('[data-slot="comment-orphans"]');
			if (fold instanceof HTMLDetailsElement) fold.open = true;
			target.scrollIntoView({ block: 'center' });
			target.focus({ preventScroll: true });
		};
		reveal();
		window.addEventListener('hashchange', reveal);
		return () => window.removeEventListener('hashchange', reveal);
	});
</script>

<section
	id="comments"
	class="mt-16 border-t border-border/40 pt-8"
	aria-labelledby="comments-title"
	data-comment-target={targetType}
	data-slot="comments-section"
>
	<h2 id="comments-title" tabindex="-1" class="text-lg font-medium">
		{m.comment_title()}
		<span class="text-muted-foreground">({threads.visibleCount})</span>
		{#if orphanCount > 0}
			<!-- Orphaned threads are visible, never silently hidden:
			     the count sits next to the main one, the threads in the fold below. -->
			<span class="ml-2 text-xs text-muted-foreground" data-slot="comment-orphan-count">
				{m.comment_orphan_count({ count: orphanCount })}
			</span>
		{/if}
	</h2>

	{#if form?.submitted}
		<p class="mt-4 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground" role="status">
			{form.submitted === 'approved'
				? m.comment_submitted_approved()
				: m.comment_submitted_pending()}
		</p>
	{/if}
	{#if form?.deleted}
		<p class="mt-4 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground" role="status">
			{m.comment_deleted()}
		</p>
	{/if}
	{#if form?.message}
		<p
			bind:this={messageEl}
			class="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
			role="alert"
			tabindex="-1"
		>
			{form.message}
		</p>
	{/if}

	<div class="mt-6">
		{#if canComment}
			<CommentComposer action="?/comment" showCountryOptIn={countryOptIn} />
			{#if privacyNotice}
				<p class="mt-2 text-xs leading-relaxed text-muted-foreground">
					{m.comment_privacy_notice()}
					<a class="wl-accent-link underline underline-offset-2" href={localizeHref('/privacy')}>
						{m.comment_privacy_link()}
					</a>
				</p>
			{/if}
		{:else if loginUrl}
			<p class="text-sm text-muted-foreground">
				{m.comment_login_prompt()}
				<a class="wl-accent-link underline underline-offset-2" href={loginUrl}>
					{m.comment_login_action()}
				</a>
			</p>
		{:else if !emailVerified}
			<p class="text-sm text-muted-foreground">{m.comment_verify_hint()}</p>
		{:else if commentsClosed}
			<p class="text-sm text-muted-foreground">{m.comment_disabled()}</p>
		{/if}
	</div>

	{#if threads.roots.length === 0 && orphans.length === 0}
		<p class="mt-6 text-sm text-muted-foreground">{m.comment_empty()}</p>
	{:else}
		<ul class="mt-2">
			{#each threads.roots as root (root.id)}
				<CommentItem {root} {canComment} />
			{/each}
		</ul>
	{/if}

	{#if threads.truncated}
		<p class="mt-4 text-xs text-muted-foreground">{m.comment_truncated()}</p>
	{/if}

	{#if orphans.length > 0}
		<!-- Folded "original text changed" area: quote-first, own count,
		     never part of the main list numbering. -->
		<details class="mt-6 rounded-md border border-border/50 px-3 py-2" data-slot="comment-orphans">
			<summary
				class="cursor-pointer rounded-sm text-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
			>
				{m.comment_orphan_title()} ({orphanCount})
			</summary>
			<p class="mt-2 text-xs text-muted-foreground">{m.comment_orphan_hint()}</p>
			<ul class="mt-2">
				{#each orphans as root (root.id)}
					<CommentItem {root} {canComment} />
				{/each}
			</ul>
		</details>
	{/if}
</section>

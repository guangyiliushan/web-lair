<script lang="ts">
	import LockMark from '$lib/components/notes/LockMark.svelte';
	import { m } from '$lib/paraglide/messages';
	import { siteHref } from '$lib/utils/href';
	import { formatNavDate } from '$lib/utils/i18n';
	import {
		PULSE_TIP_LIMIT,
		type PulseDot,
		type PulseEntry,
		type PulseModel
	} from '$lib/utils/pulse';

	/**
	 * Homepage "recent" block: one year of publishing as a scale — a hairline
	 * rail, month ticks and one dot per active week — followed by the newest
	 * entries.
	 *
	 * Every dot is a button: hover or focus lists the week's publications and
	 * the padded button is the hit target, not the 5px mark. The rail itself
	 * is server rendered; the only client work is a one-shot draw.
	 */

	const RECENT_LIMIT = 4;

	interface Props {
		model: PulseModel;
	}

	let { model }: Props = $props();

	let rail = $state<HTMLDivElement>();
	let armed = $state(false);
	let drawn = $state(false);
	let active = $state<number | null>(null);

	const recent = $derived(
		model.dots
			.flatMap((dot) => dot.entries)
			.reverse()
			.slice(0, RECENT_LIMIT)
	);
	const activeDot = $derived(active === null ? null : (model.dots[active] ?? null));
	/** Newest first, capped so a busy week cannot flood the card. */
	const tipEntries = $derived(activeDot ? activeDot.entries.slice(-PULSE_TIP_LIMIT).reverse() : []);
	const tipMore = $derived(activeDot ? Math.max(0, activeDot.count - tipEntries.length) : 0);

	function clampLabel(x: number): number {
		return Math.min(Math.max(x, 2.5), 97.5);
	}

	function entryHref(entry: PulseEntry): string {
		const path = entry.kind === 'note' ? `/notes/${entry.slug}` : `/posts/${entry.slug}`;
		const lang = entry.lang?.trim();
		// A blank language would turn the path protocol-relative (`//posts/...`);
		// fall back to the current locale instead.
		return siteHref(lang ? `/${lang}${path}` : path);
	}

	function dotLabel(dot: PulseDot): string {
		const shown = dot.entries.slice(-PULSE_TIP_LIMIT);
		const extra = Math.max(0, dot.count - shown.length);
		const titles = shown.map((entry) => entry.title).join(' · ');
		return m.pulse_dot_aria({
			date: formatNavDate(dot.date),
			titles: extra > 0 ? `${titles} · ${m.pulse_dot_more({ count: extra })}` : titles
		});
	}

	let closeTimer: ReturnType<typeof setTimeout> | undefined;

	function cancelClose(): void {
		clearTimeout(closeTimer);
	}

	function openDot(index: number): void {
		cancelClose();
		active = index;
	}

	function closeSoon(): void {
		cancelClose();
		closeTimer = setTimeout(() => {
			active = null;
		}, 140);
	}

	function closeNow(): void {
		cancelClose();
		active = null;
	}

	function closeTipOnLeave(event: FocusEvent): void {
		const next = event.relatedTarget as Node | null;
		if (next && (event.currentTarget as HTMLElement).contains(next)) return;
		closeSoon();
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape') closeNow();
	}

	$effect(() => () => clearTimeout(closeTimer));

	// Touch has no mouseleave, so any press outside the rail dismisses the card.
	$effect(() => {
		if (active === null) return;
		const onPointerDown = (event: PointerEvent) => {
			if (!rail?.contains(event.target as Node)) closeNow();
		};
		document.addEventListener('pointerdown', onPointerDown);
		return () => document.removeEventListener('pointerdown', onPointerDown);
	});

	$effect(() => {
		if (!rail) return;
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			drawn = true;
			return;
		}
		armed = true;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				drawn = true;
				observer.disconnect();
			},
			{ threshold: 0.4 }
		);
		observer.observe(rail);
		return () => observer.disconnect();
	});

	const popLeft = $derived(activeDot ? `clamp(9rem, ${activeDot.x}%, calc(100% - 9rem))` : '0%');
</script>

<section class="recent" aria-labelledby="recent-title">
	<div class="flex items-baseline justify-between gap-6">
		<h2 id="recent-title" class="text-lg leading-none font-medium">{m.pulse_recent()}</h2>
		<a class="recent-all" href={siteHref('/timeline')}>
			{m.pulse_all()}
			<span aria-hidden="true">↗</span>
		</a>
	</div>

	<div class="recent-rail" class:is-armed={armed} class:is-drawn={drawn} bind:this={rail}>
		<div class="recent-scale">
			<svg
				class="recent-axis"
				viewBox="0 0 100 100"
				preserveAspectRatio="none"
				role="img"
				aria-label={m.pulse_rule_label()}
				focusable="false"
			>
				<g class="recent-line">
					<line x1="0" x2="100" y1="100" y2="100" vector-effect="non-scaling-stroke" />
				</g>
				{#each model.months as month (month.x)}
					<line
						class="recent-tick"
						x1={month.x}
						x2={month.x}
						y1="100"
						y2="16"
						style:--x={month.x / 100}
						vector-effect="non-scaling-stroke"
					/>
				{/each}
			</svg>

			{#each model.dots as dot, index (dot.x)}
				<button
					type="button"
					class="recent-dot"
					class:is-multi={dot.count > 1}
					class:is-latest={index === model.dots.length - 1}
					class:is-open={active === index}
					style:left={`${dot.x}%`}
					style:--x={dot.x / 100}
					aria-label={dotLabel(dot)}
					aria-describedby={active === index ? 'recent-dot-tip' : undefined}
					onmouseenter={() => openDot(index)}
					onmouseleave={closeSoon}
					onfocus={() => openDot(index)}
					onblur={closeSoon}
					onclick={() => openDot(index)}
					onkeydown={handleKeydown}
				>
					<span class="recent-dot-mark" aria-hidden="true"></span>
				</button>
			{/each}
		</div>

		<div class="recent-months">
			{#each model.months as month, index (month.x)}
				<span
					class="recent-month"
					class:max-sm:hidden={index % 3 !== 0 && index !== model.months.length - 1}
					style:left={`${clampLabel(month.x)}%`}
					style:--x={month.x / 100}
				>
					{month.label}
				</span>
			{/each}
		</div>

		{#if activeDot}
			<!-- The card holds real links, so it is a popover rather than a passive
			     tooltip; pointer handlers keep it open while the cursor is inside. -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="recent-pop"
				id="recent-dot-tip"
				style:left={popLeft}
				onmouseenter={cancelClose}
				onmouseleave={closeSoon}
				onfocusin={cancelClose}
				onfocusout={closeTipOnLeave}
				onkeydown={handleKeydown}
			>
				{#each tipEntries as entry (entry.kind + entry.lang + entry.slug)}
					<a href={entryHref(entry)}>
						<span class="recent-pop-title">{entry.title}</span>
						<span class="recent-pop-date">{formatNavDate(entry.date)}</span>
					</a>
				{/each}
				{#if tipMore > 0}
					<a class="recent-pop-more" href={siteHref('/timeline')}>
						{m.pulse_dot_more({ count: tipMore })}
						<span aria-hidden="true">↗</span>
					</a>
				{/if}
			</div>
		{/if}
	</div>

	{#if recent.length > 0}
		<ul>
			{#each recent as entry (entry.kind + entry.lang + entry.slug)}
				<li>
					<a
						class="group -mx-3 flex items-baseline gap-4 border-b border-foreground/5 px-3 py-3.5 transition-[background] duration-300 ease-out hover:bg-linear-to-r hover:from-transparent hover:via-primary/6 hover:to-transparent sm:gap-6"
						href={entryHref(entry)}
					>
						<span
							class="w-12 shrink-0 text-xs whitespace-nowrap text-muted-foreground/50 tabular-nums"
						>
							{formatNavDate(entry.date)}
						</span>
						<span
							class="min-w-0 flex-1 truncate text-sm font-normal text-foreground/85 transition-colors duration-200 group-hover:text-primary group-focus-visible:text-primary"
						>
							{entry.title}
						</span>
						{#if entry.locked}
							<LockMark class="size-3.5 shrink-0 text-muted-foreground/60" />
						{/if}
					</a>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="mt-5 text-sm text-muted-foreground">{m.timeline_empty()}</p>
	{/if}
</section>

<style>
	.recent-all {
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		font-size: 12px;
		color: var(--muted-foreground);
		text-decoration: none;
		transition: color 120ms ease;
	}

	.recent-all:hover,
	.recent-all:focus-visible {
		color: var(--primary-text);
	}

	.recent-rail {
		position: relative;
		display: flex;
		flex-direction: column;
		margin-top: 0.9rem;
	}

	.recent-scale {
		position: relative;
		height: 2rem;
	}

	.recent-axis {
		display: block;
		width: 100%;
		height: 100%;
		overflow: visible;
	}

	.recent-line {
		clip-path: inset(0 0 0 0);
	}

	.recent-line line {
		stroke: color-mix(in oklch, var(--border-strong) 75%, transparent);
		stroke-width: 1;
	}

	.recent-tick {
		stroke: color-mix(in oklch, var(--border-strong) 50%, transparent);
		stroke-width: 1;
		stroke-dasharray: 2 4;
	}

	.recent-dot {
		position: absolute;
		top: 100%;
		translate: -50% -50%;
		display: grid;
		place-items: center;
		padding: 0.5rem;
		border: 0;
		border-radius: 999px;
		background: transparent;
		cursor: pointer;
	}

	.recent-dot:focus-visible {
		outline: 1px dashed var(--ring);
		outline-offset: 1px;
	}

	.recent-dot-mark {
		display: block;
		width: 5px;
		height: 5px;
		border-radius: 999px;
		background: color-mix(in oklch, var(--primary-text) 60%, transparent);
		transition:
			transform 160ms ease,
			background-color 160ms ease;
	}

	.recent-dot.is-multi .recent-dot-mark {
		background: var(--primary-text);
	}

	.recent-dot.is-latest .recent-dot-mark {
		width: 6px;
		height: 6px;
		background: var(--primary-text);
	}

	.recent-dot:hover .recent-dot-mark,
	.recent-dot:focus-visible .recent-dot-mark,
	.recent-dot.is-open .recent-dot-mark {
		transform: scale(1.6);
	}

	.recent-pop {
		position: absolute;
		z-index: 40;
		top: calc(100% + 0.5rem);
		transform: translateX(-50%);
		width: max-content;
		max-width: min(18rem, 88vw);
		padding: 0.5rem 0.65rem;
		border: 1px solid var(--border);
		border-radius: 0.5rem;
		background: var(--popover);
		box-shadow: 0 10px 28px rgb(0 0 0 / 0.1);
		animation: recent-tip 140ms ease both;
	}

	.recent-pop a {
		display: flex;
		align-items: baseline;
		gap: 0.6rem;
		font-size: 12px;
		line-height: 1.45;
		color: var(--foreground);
		text-decoration: none;
	}

	.recent-pop a + a {
		margin-top: 0.3rem;
	}

	.recent-pop a:hover,
	.recent-pop a:focus-visible {
		color: var(--primary-text);
	}

	.recent-pop .recent-pop-more {
		justify-content: flex-end;
		margin-top: 0.45rem;
		padding-top: 0.4rem;
		border-top: 1px solid var(--border);
		font-size: 11px;
		color: var(--muted-foreground);
	}

	.recent-pop .recent-pop-more:hover,
	.recent-pop .recent-pop-more:focus-visible {
		color: var(--primary-text);
	}

	.recent-pop-title {
		min-width: 0;
	}

	.recent-pop-date {
		margin-left: auto;
		font-size: 10px;
		color: var(--muted-foreground);
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}

	.recent-months {
		position: relative;
		height: 1rem;
		margin-top: 0.45rem;
	}

	.recent-month {
		position: absolute;
		top: 0;
		transform: translateX(-50%);
		font-size: 10px;
		line-height: 1rem;
		letter-spacing: 0.08em;
		white-space: nowrap;
		color: var(--muted-foreground);
	}

	/* Armed only after mount so SSR/no-JS output is the finished rail;
	   the section lives below the fold, so the rewind is never visible. */
	.recent-rail.is-armed:not(.is-drawn) .recent-line {
		clip-path: inset(0 100% 0 0);
	}

	.recent-rail.is-armed:not(.is-drawn) .recent-tick,
	.recent-rail.is-armed:not(.is-drawn) .recent-month,
	.recent-rail.is-armed:not(.is-drawn) .recent-dot {
		opacity: 0;
	}

	.recent-rail.is-drawn .recent-line {
		animation: recent-draw 700ms cubic-bezier(0.22, 1, 0.36, 1) both;
	}

	.recent-rail.is-drawn .recent-tick,
	.recent-rail.is-drawn .recent-month {
		animation: recent-fade 320ms ease both;
		animation-delay: calc(300ms + var(--x) * 350ms);
	}

	.recent-rail.is-drawn .recent-dot {
		animation: recent-dot-in 260ms cubic-bezier(0.22, 1, 0.36, 1) both;
		animation-delay: calc(520ms + var(--x) * 350ms);
	}

	@keyframes recent-draw {
		from {
			clip-path: inset(0 100% 0 0);
		}
		to {
			clip-path: inset(0 0 0 0);
		}
	}

	@keyframes recent-fade {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	@keyframes recent-dot-in {
		from {
			opacity: 0;
			transform: scale(0.4);
		}
		to {
			opacity: 1;
			transform: scale(1);
		}
	}

	@keyframes recent-tip {
		from {
			opacity: 0;
			transform: translateX(-50%) translateY(-4px);
		}
		to {
			opacity: 1;
			transform: translateX(-50%) translateY(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.recent-line {
			clip-path: inset(0 0 0 0);
		}

		.recent-rail.is-drawn .recent-line,
		.recent-rail.is-drawn .recent-tick,
		.recent-rail.is-drawn .recent-month,
		.recent-rail.is-drawn .recent-dot,
		.recent-pop {
			animation: none;
		}

		.recent-tick,
		.recent-month,
		.recent-dot {
			opacity: 1;
		}

		.recent-dot-mark {
			transition: none;
		}
	}
</style>

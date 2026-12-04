<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import {
		clusterDots,
		contentProgress,
		histogramBuckets,
		type BucketCount
	} from './presence-client';
	import { subscribePresenceStream } from './presence-channel';

	/**
	 * Reader progress rail: a lemonkoi-style fixed left rail with two lanes.
	 * The personal lane measures the content container (comments/footer
	 * excluded) and never reports its percentage. The other-readers lane is
	 * hidden until hover: at rest only tiny dots sit at the edge; on hover the
	 * guide line appears, the dots grow and each marker's percent + time-left
	 * label shows. Dots sharing a 5% bucket collapse into one marker; adjacent
	 * buckets stay separate so individual readers remain visible. Without
	 * per-person dots the same markers are rebuilt from the histogram, never
	 * from a single median. Client-only: the server renders nothing, so the
	 * rail adds no markup for crawlers and no layout shift.
	 */

	interface PresenceConfig {
		enabled: boolean;
		readerView: boolean;
		/** Effective reader-facing dots switch (option OR admin). */
		readerDots?: boolean;
	}

	interface PresencePayload {
		content?: { count: number; hist: number[] } | null;
		dots?: number[] | null;
	}

	interface Props {
		/** Server estimate for the whole article; Article JSON-LD uses the same value. */
		readingSeconds: number;
		/** The article body container (comments and footer stay out of the rail). */
		container: HTMLElement | null;
		/** Content id for the shared presence stream; omit to keep the rail local. */
		contentId?: string;
		/** Aggregate lane gates; omitted disables the second lane entirely. */
		presence?: PresenceConfig | null;
	}

	let { readingSeconds, container, contentId, presence }: Props = $props();

	let visible = $state(false);
	let percent = $state(0);
	let count = $state(0);
	let histogram = $state<number[]>([]);
	let dots = $state<number[]>([]);

	const HISTOGRAM_BUCKETS = 20;
	const clamped = $derived(Math.min(100, Math.max(0, percent)));
	const remainingSeconds = $derived(Math.max(0, Math.round(readingSeconds * (1 - clamped / 100))));
	const timeLabel = $derived(
		remainingSeconds >= 60
			? m.reader_progress_remaining_minutes({ minutes: Math.floor(remainingSeconds / 60) })
			: m.reader_progress_remaining_seconds({ seconds: remainingSeconds })
	);
	const percentLabel = $derived(m.reader_progress_you({ percent: Math.round(clamped) }));
	const ariaLabel = $derived(m.reader_progress_aria({ percent: Math.round(clamped) }));
	const ariaValueText = $derived(`${percentLabel} · ${timeLabel}`);

	interface RailMarker {
		percent: number;
		count: number;
		label: string;
	}

	/**
	 * One marker per non-empty 5% bucket: individual dots when the reader-facing
	 * dots switch is on, otherwise the same geometry from the histogram. The
	 * server truncates per-person dots to PRESENCE_DOTS_LIMIT, so a short list
	 * falls back to the complete histogram rather than hiding readers.
	 */
	const markers = $derived.by((): RailMarker[] => {
		if (count < 2) return [];

		let buckets: BucketCount[] = [];
		if (presence?.readerDots && dots.length > 0 && dots.length >= count) {
			buckets = clusterDots(dots);
		} else if (presence?.readerView || presence?.readerDots) {
			buckets = histogramBuckets(histogram);
		}

		return buckets.map(({ bucket, count: clusterCount }) => {
			const markerPercent = (bucket + 0.5) * (100 / HISTOGRAM_BUCKETS);
			const remaining = Math.max(0, Math.round(readingSeconds * (1 - markerPercent / 100)));
			const time =
				remaining >= 60
					? m.reader_progress_remaining_minutes({ minutes: Math.floor(remaining / 60) })
					: m.reader_progress_remaining_seconds({ seconds: remaining });
			const rounded = Math.round(markerPercent);
			const label =
				clusterCount >= 2
					? `${m.reader_progress_people({ count: clusterCount })} · ${rounded}% · ${time}`
					: `${rounded}% · ${time}`;
			return { percent: markerPercent, count: clusterCount, label };
		});
	});

	$effect(() => {
		const content = container;
		if (!content) return;

		let frame = 0;
		const measure = (): void => {
			frame = 0;
			const rect = content.getBoundingClientRect();
			const scrollable = rect.height - window.innerHeight;
			visible = scrollable > 0;
			percent = contentProgress({ top: rect.top, height: rect.height }, window.innerHeight);
		};
		const schedule = (): void => {
			if (frame === 0) frame = requestAnimationFrame(measure);
		};

		const observer = new ResizeObserver(schedule);
		observer.observe(content);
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

	$effect(() => {
		if (!contentId || !presence?.enabled) return;
		if (!presence.readerView && !presence.readerDots) return;
		return subscribePresenceStream(contentId, (payload) => {
			const data = payload as PresencePayload;
			const content = data.content;
			if (!content || !Array.isArray(content.hist)) {
				count = 0;
				histogram = [];
				dots = [];
				return;
			}
			count = content.count;
			histogram = content.hist;
			dots = Array.isArray(data.dots) ? data.dots : [];
		});
	});
</script>

{#if visible}
	<div
		class="group fixed inset-y-20 left-0 z-[3] hidden w-8 lg:block"
		data-slot="reader-progress-rail"
	>
		<!-- Personal lane: a hairline at the viewport edge. -->
		<div class="pointer-events-none absolute inset-y-0 left-0 w-px bg-border/60" aria-hidden="true">
			<div class="absolute inset-x-0 top-0 bg-primary-text/35" style:height={`${clamped}%`}></div>
		</div>

		<!-- Lemonkoi pill: the personal marker and the rail's hover target. -->
		<div
			class="absolute h-2 w-8 -translate-x-4 cursor-default rounded-full bg-primary-text/80 opacity-80 transition-[width,transform,opacity] duration-200 ease-out group-hover:opacity-100 hover:w-10 hover:-translate-x-2 hover:opacity-100 motion-reduce:transition-none"
			style:top={`calc(${clamped}% - 0.25rem)`}
			role="progressbar"
			aria-label={ariaLabel}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={Math.round(clamped)}
			aria-valuetext={ariaValueText}
			data-slot="reader-progress"
		>
			<span
				class="absolute top-full left-5 mt-1.5 text-[11px] whitespace-nowrap text-primary-text"
				data-slot="reader-progress-you"
			>
				{percentLabel}
				<span
					class="text-muted-foreground opacity-0 transition-opacity duration-200 group-hover:opacity-90 motion-reduce:transition-none"
				>
					· {timeLabel}
				</span>
			</span>
		</div>

		<!-- Other readers: guide line only on hover; the dots stay at the edge. -->
		{#if markers.length > 0}
			<div
				class="pointer-events-none absolute inset-y-0 left-1.5 w-0.5 opacity-0 transition-opacity duration-200 group-hover:opacity-100 motion-reduce:transition-none"
				aria-hidden="true"
				data-slot="reader-progress-aggregate"
			>
				<div class="absolute inset-0 bg-border/50"></div>
			</div>

			{#each markers as marker, index (index)}
				<div
					class="pointer-events-none absolute inset-y-0 left-1.5 w-0.5"
					aria-hidden="true"
					data-slot="reader-progress-marker"
				>
					<div
						class="absolute left-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground opacity-70 ring-1 ring-background transition-[width,height,opacity] duration-200 group-hover:size-2 group-hover:opacity-100 motion-reduce:transition-none"
						style:top={`${marker.percent}%`}
					></div>
					<span
						class="absolute left-2 -translate-y-1/2 rounded-sm bg-background/80 px-1 py-0.5 text-[11px] whitespace-nowrap text-muted-foreground opacity-0 transition-opacity duration-200 group-hover:opacity-90 motion-reduce:transition-none"
						style:top={`${marker.percent}%`}
					>
						{marker.label}
					</span>
				</div>
			{/each}
		{/if}
	</div>
{/if}

<script lang="ts">
	import { contentProgress } from '$lib/components/presence/presence-client';
	import { m } from '$lib/paraglide/messages';
	import ProgressRing from './progress-ring.svelte';

	interface Props {
		container: HTMLElement | null;
	}

	let { container }: Props = $props();

	let progress = $state(0);
	let frame = 0;

	const percent = $derived(Math.round(Math.min(100, Math.max(0, progress))));
	const label = $derived(m.reader_progress_aria({ percent }));

	$effect(() => {
		const body = container;
		if (!body) return;

		const measure = () => {
			frame = 0;
			const rect = body.getBoundingClientRect();
			progress = contentProgress({ top: rect.top, height: rect.height }, window.innerHeight);
		};
		const schedule = () => {
			if (frame === 0) frame = requestAnimationFrame(measure);
		};

		const observer = new ResizeObserver(schedule);
		observer.observe(body);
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
</script>

<div
	class="flex w-full flex-col items-center gap-2 rounded-lg border border-border/40 px-3 py-4 text-muted-foreground/70"
	role="progressbar"
	aria-label={label}
	aria-valuemin={0}
	aria-valuemax={100}
	aria-valuenow={percent}
	data-slot="article-progress-card"
>
	<ProgressRing {percent} class="size-8" />
	<span aria-hidden="true" class="text-sm font-medium tabular-nums">{percent}%</span>
	<span aria-hidden="true" class="text-[10px] tracking-[2px] uppercase">
		{m.content_progress_label()}
	</span>
</div>

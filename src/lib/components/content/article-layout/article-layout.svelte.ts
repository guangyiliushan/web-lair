import { browser } from '$app/environment';
import { resolveArticleLayout, type ArticleLayout } from './article-layout';

/**
 * Reactive viewport classification. The CSS grid skeleton uses the same
 * breakpoints and is SSR-correct; this store only decides which side
 * components are mounted after hydration, so mobile never starts their
 * observers or presence subscriptions.
 */
export function createArticleLayout(getHeadingCount: () => number) {
	// Resolve the first client render from the real viewport. Waiting for an
	// effect would flash the mobile/inline variant on desktop.
	let layout = $state<ArticleLayout>(
		browser
			? resolveArticleLayout({
					width: window.innerWidth,
					height: window.innerHeight,
					headingCount: getHeadingCount()
				})
			: resolveArticleLayout({ width: 0, height: 0, headingCount: 0 })
	);
	let timer = 0;

	$effect(() => {
		const update = () => {
			layout = resolveArticleLayout({
				width: window.innerWidth,
				height: window.innerHeight,
				headingCount: getHeadingCount()
			});
		};
		const schedule = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(update, 120);
		};

		update();
		window.addEventListener('resize', schedule, { passive: true });
		window.visualViewport?.addEventListener('resize', schedule);

		return () => {
			window.clearTimeout(timer);
			window.removeEventListener('resize', schedule);
			window.visualViewport?.removeEventListener('resize', schedule);
		};
	});

	return {
		get current(): ArticleLayout {
			return layout;
		}
	};
}

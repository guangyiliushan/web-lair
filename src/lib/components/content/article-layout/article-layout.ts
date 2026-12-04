/** Below this width no sidebar feature is mounted at all. */
export const MOBILE_MAX = 767;
/** Desktop two-column layout. */
export const DESKTOP_MIN = 1280;
/** Wide three-column layout: progress/actions left, article center, TOC right. */
export const WIDE_MIN = 1536;
/** Sidebars need a minimum viewport height to be usable. */
export const MIN_SIDEBAR_HEIGHT = 600;

export const TABLET_RAIL_WIDTH = 168;
export const DESKTOP_RAIL_WIDTH = 200;
export const TABLET_RAIL_GAP = 16;
export const DESKTOP_RAIL_GAP = 32;

export type ArticleLayoutTier = 'mobile' | 'tablet' | 'desktop' | 'wide';

export interface ArticleLayoutInput {
	/** CSS viewport width (window.innerWidth, the same base as media queries). */
	width: number;
	height: number;
	headingCount: number;
}

export interface ArticleLayout {
	tier: ArticleLayoutTier;
	/** Mount the right TOC rail. */
	showSidebar: boolean;
	/** Show the server-rendered inline TOC when the rail is not usable. */
	showInlineToc: boolean;
	/** Mount the fixed left reader-progress rail (desktop only). */
	showProgressRail: boolean;
	/** Show the wide-screen left progress column. */
	showLeftColumn: boolean;
	/** Show the vertical article action group in the left margin/column. */
	showSideActions: boolean;
	/** Show the horizontal action group at the end of the article. */
	showInlineActions: boolean;
	railWidth: number;
	railGap: number;
}

const NO_SIDEBAR: Omit<
	ArticleLayout,
	'tier' | 'showInlineToc' | 'showSideActions' | 'showInlineActions'
> = {
	showSidebar: false,
	showProgressRail: false,
	showLeftColumn: false,
	railWidth: 0,
	railGap: 0
};

/**
 * Resolve the article chrome from the viewport, not from a single breakpoint.
 *
 * Mobile intentionally mounts nothing. Tablet keeps the sidebar the user asked
 * for, but with a narrower rail and a flexible article column so 768×1024 still
 * fits. Below the height floor the inline TOC takes over. Wide screens move the
 * progress/actions into a left column, away from the TOC.
 */
export function resolveArticleLayout(input: ArticleLayoutInput): ArticleLayout {
	const { width, height, headingCount } = input;
	const hasHeadings = headingCount >= 2;
	const sidebarUsable = hasHeadings && height >= MIN_SIDEBAR_HEIGHT;
	const showSideActions = width > MOBILE_MAX && sidebarUsable;
	const actionPlacement = {
		showSideActions,
		showInlineActions: !showSideActions
	};

	if (width <= MOBILE_MAX || !hasHeadings) {
		return {
			tier: width <= MOBILE_MAX ? 'mobile' : tierForWidth(width),
			showInlineToc: false,
			...NO_SIDEBAR,
			...actionPlacement
		};
	}

	if (!sidebarUsable) {
		return {
			tier: tierForWidth(width),
			showInlineToc: true,
			...NO_SIDEBAR,
			...actionPlacement
		};
	}

	if (width < DESKTOP_MIN) {
		return {
			tier: 'tablet',
			showSidebar: true,
			showInlineToc: false,
			showProgressRail: false,
			showLeftColumn: false,
			...actionPlacement,
			railWidth: TABLET_RAIL_WIDTH,
			railGap: TABLET_RAIL_GAP
		};
	}

	if (width < WIDE_MIN) {
		return {
			tier: 'desktop',
			showSidebar: true,
			showInlineToc: false,
			showProgressRail: true,
			showLeftColumn: false,
			...actionPlacement,
			railWidth: DESKTOP_RAIL_WIDTH,
			railGap: DESKTOP_RAIL_GAP
		};
	}

	return {
		tier: 'wide',
		showSidebar: true,
		showInlineToc: false,
		showProgressRail: false,
		showLeftColumn: true,
		...actionPlacement,
		railWidth: DESKTOP_RAIL_WIDTH,
		railGap: DESKTOP_RAIL_GAP
	};
}

function tierForWidth(width: number): ArticleLayoutTier {
	if (width <= MOBILE_MAX) return 'mobile';
	if (width < DESKTOP_MIN) return 'tablet';
	if (width < WIDE_MIN) return 'desktop';
	return 'wide';
}

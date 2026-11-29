/**
 * Runtime controls for the rendered markdown carousel.
 *
 * The `.md-grid[data-layout=carousel]` element stays the native scroll
 * container, so no-JS keeps the scrollable strip. Once mounted, this wraps it
 * with a stage and adds previous/next buttons plus snap-stop dots. All
 * measurements come from the live layout, so the controls follow resize and
 * changing slide widths without a second source of truth.
 */

export interface CarouselLabels {
	previous: string;
	next: string;
	goTo: (index: number) => string;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function chevron(doc: Document, path: string): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');

	const line = doc.createElementNS(SVG_NS, 'path');
	line.setAttribute('d', path);
	line.setAttribute('stroke', 'currentColor');
	line.setAttribute('stroke-width', '2');
	line.setAttribute('stroke-linecap', 'round');
	line.setAttribute('stroke-linejoin', 'round');
	svg.append(line);
	return svg;
}

function control(doc: Document, className: string, label: string, path: string): HTMLButtonElement {
	const button = doc.createElement('button');
	button.type = 'button';
	button.className = `md-carousel-control ${className}`;
	button.setAttribute('aria-label', label);
	button.append(chevron(doc, path));
	return button;
}

/**
 * @returns cleanup for observers/listeners that outlive the carousel nodes.
 */
export function attachCarouselControls(carousel: HTMLElement, labels: CarouselLabels): () => void {
	// The enhancer runs again after a content swap; never stack two shells on
	// the same element if a caller reuses it.
	if (carousel.parentElement?.classList.contains('md-carousel-stage')) {
		return () => {};
	}

	const doc = carousel.ownerDocument;
	const wrapper = doc.createElement('div');
	wrapper.className = 'md-carousel';
	const stage = doc.createElement('div');
	stage.className = 'md-carousel-stage';
	const dots = doc.createElement('div');
	dots.className = 'md-carousel-dots';
	const previous = control(doc, 'md-carousel-prev', labels.previous, 'M15 18l-6-6 6-6');
	const next = control(doc, 'md-carousel-next', labels.next, 'M9 18l6-6-6-6');
	if (carousel.id) {
		previous.setAttribute('aria-controls', carousel.id);
		next.setAttribute('aria-controls', carousel.id);
	}

	carousel.replaceWith(wrapper);
	stage.append(carousel, previous, next);
	wrapper.append(stage, dots);

	let step = 0;
	let pages = 1;
	let page = 0;
	let rafId = 0;
	const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');

	const maxScroll = () => Math.max(0, carousel.scrollWidth - carousel.clientWidth);

	function scrollToPage(target: number): void {
		page = Math.max(0, Math.min(pages - 1, target));
		carousel.scrollTo({
			left: Math.min(page * step, maxScroll()),
			behavior: reducedMotion?.matches ? 'auto' : 'smooth'
		});
	}

	function sync(): void {
		const max = maxScroll();
		const scrollable = max > 1 && step > 0;
		previous.hidden = !scrollable;
		next.hidden = !scrollable;
		dots.hidden = !scrollable;
		if (!scrollable) return;

		page = Math.min(pages - 1, Math.max(0, Math.round(carousel.scrollLeft / step)));
		previous.disabled = page <= 0;
		next.disabled = page >= pages - 1;
		for (const [index, dot] of Array.from(dots.children).entries()) {
			if (index === page) dot.setAttribute('aria-current', 'true');
			else dot.removeAttribute('aria-current');
		}
	}

	function renderDots(): void {
		if (dots.childElementCount === pages) return;
		dots.replaceChildren();
		for (let index = 0; index < pages; index += 1) {
			const dot = doc.createElement('button');
			dot.type = 'button';
			dot.className = 'md-carousel-dot';
			dot.setAttribute('aria-label', labels.goTo(index + 1));
			if (carousel.id) dot.setAttribute('aria-controls', carousel.id);
			dot.addEventListener('click', () => scrollToPage(index));
			dots.append(dot);
		}
	}

	function measure(): void {
		const first = carousel.firstElementChild as HTMLElement | null;
		const gap = Number.parseFloat(getComputedStyle(carousel).columnGap) || 0;
		step = (first?.getBoundingClientRect().width ?? 0) + gap;
		pages = step > 0 ? Math.max(1, Math.round(maxScroll() / step) + 1) : 1;
		renderDots();
		sync();
	}

	function scheduleSync(): void {
		if (rafId) return;
		rafId = requestAnimationFrame(() => {
			rafId = 0;
			sync();
		});
	}

	previous.addEventListener('click', () => scrollToPage(page - 1));
	next.addEventListener('click', () => scrollToPage(page + 1));
	carousel.addEventListener('scroll', scheduleSync, { passive: true });
	const resizeObserver = new ResizeObserver(measure);
	resizeObserver.observe(carousel);
	measure();
	// The first synchronous measure can run before the browser has laid the
	// freshly wrapped stage out; take one post-layout sample as well.
	const initialFrame = requestAnimationFrame(measure);

	return () => {
		cancelAnimationFrame(initialFrame);
		if (rafId) cancelAnimationFrame(rafId);
		resizeObserver.disconnect();
		carousel.removeEventListener('scroll', scheduleSync);
	};
}

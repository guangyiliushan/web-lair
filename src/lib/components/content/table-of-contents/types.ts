/** One heading extracted from the rendered markdown tree. */
export interface TocHeading {
	/** DOM id assigned by `rehypeHeadingAnchors` (validated, unique per page). */
	id: string;
	/** Visible heading text: inline markup flattened, trailing `#` anchor excluded. */
	text: string;
	/** Absolute heading level: 2, 3 or 4. */
	depth: number;
}

/** A heading plus its nested children, normalized for display. */
export interface TocNode extends TocHeading {
	/** Zero-based display level; the tree is compressed to at most 3 levels. */
	level: number;
	children: TocNode[];
}

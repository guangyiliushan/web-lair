/**
 * Reference-link/image support for the editor.
 *
 * @lexical/markdown's core LINK transformer only understands inline links and
 * images. CommonMark/GFM reference definitions (`[ref]: url "title"`) are
 * resolved here before the Lexical import, while their source lines are kept
 * aside so saving does not silently drop them. The actual content still becomes
 * normal LinkNode / ImageNode values; this is not a second rich-text tree.
 */

export interface ReferenceDefinition {
	label: string;
	url: string;
	title: string;
	raw: string;
}

export interface ReferenceDocument {
	body: string;
	definitions: string;
	byLabel: Map<string, ReferenceDefinition>;
}

const DEFINITION = /^\[([^\]]+)\]:[ \t]*(\S+)(?:[ \t]+["'](.*)["'])?[ \t]*$/;

export function splitReferenceDefinitions(markdown: string): ReferenceDocument {
	const lines = markdown.split('\n');
	const body: string[] = [];
	const definitions: ReferenceDefinition[] = [];
	const byLabel = new Map<string, ReferenceDefinition>();
	let fence: { char: string; length: number } | null = null;

	for (const line of lines) {
		const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (opener) {
			const marker = opener[1];
			if (!fence) {
				fence = { char: marker[0], length: marker.length };
			} else {
				const rest = line.slice(opener[0].length).trim();
				if (marker[0] === fence.char && marker.length >= fence.length && rest === '') {
					fence = null;
				}
			}
			body.push(line);
			continue;
		}
		if (fence) {
			body.push(line);
			continue;
		}
		const match = DEFINITION.exec(line);
		if (!match || match[1].trim().startsWith('^')) {
			body.push(line);
			continue;
		}
		const definition: ReferenceDefinition = {
			label: match[1].trim().toLowerCase(),
			url: match[2],
			title: match[3] ?? '',
			raw: line
		};
		definitions.push(definition);
		byLabel.set(definition.label, definition);
	}

	return {
		body: body.join('\n'),
		definitions: definitions.map((definition) => definition.raw).join('\n'),
		byLabel
	};
}

/** Resolve `[text][label]` and `![alt][label]` to their inline equivalents. */
export function resolveReferenceUsages(
	markdown: string,
	byLabel: Map<string, ReferenceDefinition>
): string {
	if (byLabel.size === 0) return markdown;

	const target = (label: string): string | null => {
		const definition = byLabel.get(label.trim().toLowerCase());
		if (!definition) return null;
		const title = definition.title ? ` "${definition.title.replace(/"/g, '\\"')}"` : '';
		return `${definition.url}${title}`;
	};

	return markdown
		.replace(/!\[([^\]]*)\]\[([^\]]+)\]/g, (whole, alt: string, label: string) => {
			const resolved = target(label);
			return resolved ? `![${alt}](${resolved})` : whole;
		})
		.replace(/(?<!!)\[([^\]]+)\]\[([^\]]+)\]/g, (whole, text: string, label: string) => {
			const resolved = target(label);
			return resolved ? `[${text}](${resolved})` : whole;
		});
}

/** Append the saved definition lines without adding an extra blank line. */
export function joinReferenceDefinitions(body: string, definitions: string): string {
	if (!definitions.trim()) return body;
	const base = body.endsWith('\n') ? body : `${body}\n`;
	return `${base}\n${definitions}`;
}

import type { Element, Nodes, Root as HastRoot } from 'hast';
import type { Plugin } from 'unified';
import { visit } from 'unist-util-visit';

function taskText(node: Nodes, input: Element): string {
	if (node.type === 'text') return node.value;
	if (node === input) return '';
	if (node.type === 'element' && (node.tagName === 'ul' || node.tagName === 'ol')) return '';
	if (!('children' in node)) return '';
	return node.children.map((child) => taskText(child as Nodes, input)).join('');
}

function findInput(node: Nodes): Element | null {
	if (node.type === 'element' && node.tagName === 'input' && node.properties?.type === 'checkbox') {
		return node;
	}
	if (node.type === 'element' && (node.tagName === 'ul' || node.tagName === 'ol')) return null;
	if (!('children' in node)) return null;
	for (const child of node.children) {
		const found = findInput(child as Nodes);
		if (found) return found;
	}
	return null;
}

/**
 * GFM task lists render a disabled checkbox with no accessible name. Give each
 * checkbox the task text it controls; nested task lists stay out of the label.
 */
export const rehypeTaskListLabels: Plugin<[], HastRoot> = () => {
	return (tree) => {
		visit(tree, 'element', (node: Element) => {
			if (node.tagName !== 'li') return;
			const classNames = node.properties?.className;
			if (!Array.isArray(classNames) || !classNames.includes('task-list-item')) return;

			const input = findInput(node);
			if (!input) return;

			const label = node.children
				.map((child) => taskText(child as Nodes, input))
				.join(' ')
				.replace(/\s+/g, ' ')
				.trim();
			input.properties = {
				...input.properties,
				ariaLabel: label || 'Task'
			};
		});
	};
};

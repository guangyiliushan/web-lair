import type { HTMLInputAttributes } from 'svelte/elements';

/** One option of a `select` field in `Collection.CreateDialog`. */
export type CreateFieldOption = { value: string; label: string };

/**
 * A field in the shared create dialog.
 *
 * Text-ish fields render a plain `Input`; `select` fields render a bits-ui
 * select plus the hidden input that carries its value into the form (a bits-ui
 * select does not submit on its own).
 */
export type CreateField =
	| {
			kind?: 'text' | 'email' | 'number';
			name: string;
			label: string;
			required?: boolean;
			/** Monospace input, for slugs. */
			mono?: boolean;
			placeholder?: string;
			hint?: string;
			value?: string;
			min?: number;
			max?: number;
			/** Native autocomplete hint, e.g. `off` for an invitee's email. */
			autocomplete?: HTMLInputAttributes['autocomplete'];
	  }
	| {
			kind: 'select';
			name: string;
			label: string;
			hint?: string;
			/** Selected value; defaults to the first option. */
			value?: string;
			options: CreateFieldOption[];
	  };

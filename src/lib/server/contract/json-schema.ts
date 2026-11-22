/**
 * Minimal JSON Schema 2020-12 validator, scoped to the subset
 * `deploy/contract.schema.json` uses.
 *
 * The repository has no JSON Schema library on purpose: one dependency for one
 * document is not worth the supply-chain surface, and the Go installer validates
 * the same file on its side. The trade-off is that this module must refuse a
 * schema keyword it does not implement instead of silently ignoring it —
 * `assertSupportedSchema` throws, so extending the contract schema means
 * extending the validator in the same change.
 *
 * Supported keywords: `$ref` (root and `#/$defs/<name>`), `type`, `const`,
 * `enum`, `required`, `properties`, `additionalProperties` (boolean or schema),
 * `items`, `minItems`, `uniqueItems`, `minLength`, `minimum`, `maximum`,
 * `pattern`; annotations (`title`, `description`, `$comment`, `$defs`) are
 * ignored. `uniqueItems` compares with `JSON.stringify`, which is exact for the
 * primitives and plain objects the contract contains.
 */

const KNOWN_KEYWORDS = new Set([
	'$schema',
	'$id',
	'title',
	'description',
	'$comment',
	'$defs',
	'$ref',
	'type',
	'const',
	'enum',
	'required',
	'properties',
	'additionalProperties',
	'items',
	'minItems',
	'uniqueItems',
	'minLength',
	'minimum',
	'maximum',
	'pattern'
]);

const JSON_TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'] as const;

type JsonType = (typeof JSON_TYPES)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describeType(value: unknown): string {
	if (value === null) return 'null';
	if (Array.isArray(value)) return 'array';
	return typeof value;
}

function matchesType(value: unknown, type: JsonType): boolean {
	switch (type) {
		case 'string':
			return typeof value === 'string';
		case 'number':
			return typeof value === 'number' && Number.isFinite(value);
		case 'integer':
			return typeof value === 'number' && Number.isInteger(value);
		case 'boolean':
			return typeof value === 'boolean';
		case 'object':
			return isRecord(value);
		case 'array':
			return Array.isArray(value);
		case 'null':
			return value === null;
	}
}

function resolveRef(root: unknown, ref: string): unknown {
	if (ref === '#') return root;
	const prefix = '#/$defs/';
	if (!ref.startsWith(prefix)) throw new Error(`json-schema: unsupported $ref '${ref}'`);
	const defs = isRecord(root) ? root.$defs : undefined;
	const name = ref.slice(prefix.length);
	if (!isRecord(defs) || !(name in defs)) {
		throw new Error(`json-schema: unresolved $ref '${ref}'`);
	}
	return defs[name];
}

/**
 * Walk the whole schema once and reject anything this validator would ignore:
 * a contract schema that grows `oneOf`/`allOf` must fail loudly rather than
 * pass every document.
 */
export function assertSupportedSchema(schema: unknown, path = '#'): void {
	if (typeof schema === 'boolean') return;
	if (!isRecord(schema)) throw new Error(`json-schema: ${path} is not an object`);
	for (const key of Object.keys(schema)) {
		if (!KNOWN_KEYWORDS.has(key)) {
			throw new Error(`json-schema: unsupported keyword '${key}' at ${path}`);
		}
	}
	if (isRecord(schema.$defs)) {
		for (const [name, sub] of Object.entries(schema.$defs)) {
			assertSupportedSchema(sub, `${path}/$defs/${name}`);
		}
	}
	if (isRecord(schema.properties)) {
		for (const [name, sub] of Object.entries(schema.properties)) {
			assertSupportedSchema(sub, `${path}/properties/${name}`);
		}
	}
	for (const key of ['items', 'additionalProperties'] as const) {
		if (schema[key] !== undefined && typeof schema[key] !== 'boolean') {
			assertSupportedSchema(schema[key], `${path}/${key}`);
		}
	}
	const declared = schema.type;
	if (declared !== undefined) {
		const list = Array.isArray(declared) ? declared : [declared];
		for (const type of list) {
			if (!JSON_TYPES.includes(type as JsonType)) {
				throw new Error(`json-schema: unknown type '${String(type)}' at ${path}`);
			}
		}
	}
}

function check(
	schema: unknown,
	value: unknown,
	root: unknown,
	path: string,
	errors: string[]
): void {
	if (typeof schema === 'boolean') {
		if (!schema) errors.push(`${path}: refused by schema (false)`);
		return;
	}
	if (!isRecord(schema)) return;

	if (typeof schema.$ref === 'string') {
		check(resolveRef(root, schema.$ref), value, root, path, errors);
	}

	if (schema.type !== undefined) {
		const types = Array.isArray(schema.type) ? schema.type : [schema.type];
		const ok = types.some((type) => matchesType(value, type as JsonType));
		if (!ok) {
			errors.push(`${path}: expected ${types.join('|')}, got ${describeType(value)}`);
			return;
		}
	}

	if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) {
		errors.push(`${path}: expected const ${JSON.stringify(schema.const)}`);
	}

	if (Array.isArray(schema.enum)) {
		const serialised = JSON.stringify(value);
		if (!schema.enum.some((option) => JSON.stringify(option) === serialised)) {
			errors.push(`${path}: ${serialised} is not one of ${JSON.stringify(schema.enum)}`);
		}
	}

	if (typeof value === 'string') {
		if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
			errors.push(`${path}: shorter than ${schema.minLength}`);
		}
		if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value)) {
			errors.push(`${path}: ${JSON.stringify(value)} does not match ${schema.pattern}`);
		}
	}

	if (typeof value === 'number') {
		if (typeof schema.minimum === 'number' && value < schema.minimum) {
			errors.push(`${path}: ${value} is below the minimum ${schema.minimum}`);
		}
		if (typeof schema.maximum === 'number' && value > schema.maximum) {
			errors.push(`${path}: ${value} is above the maximum ${schema.maximum}`);
		}
	}

	if (Array.isArray(value)) {
		if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
			errors.push(`${path}: needs at least ${schema.minItems} item(s)`);
		}
		if (schema.uniqueItems === true) {
			const seen = new Set<string>();
			for (const item of value) {
				const key = JSON.stringify(item);
				if (seen.has(key)) errors.push(`${path}: duplicate item ${key}`);
				seen.add(key);
			}
		}
		if (schema.items !== undefined) {
			value.forEach((item, index) => check(schema.items, item, root, `${path}[${index}]`, errors));
		}
	}

	if (isRecord(value)) {
		if (Array.isArray(schema.required)) {
			for (const name of schema.required) {
				if (!(name in value)) errors.push(`${path}: missing required property '${String(name)}'`);
			}
		}
		const properties = isRecord(schema.properties) ? schema.properties : {};
		for (const [name, sub] of Object.entries(properties)) {
			if (name in value) check(sub, value[name], root, `${path}.${name}`, errors);
		}
		if (schema.additionalProperties === false) {
			for (const name of Object.keys(value)) {
				if (!(name in properties)) errors.push(`${path}: unexpected property '${name}'`);
			}
		} else if (isRecord(schema.additionalProperties)) {
			for (const [name, item] of Object.entries(value)) {
				if (!(name in properties)) {
					check(schema.additionalProperties, item, root, `${path}.${name}`, errors);
				}
			}
		}
	}
}

/**
 * Validate `value` against `schema`. Returns human-readable violations in
 * document order; an empty array means valid.
 */
export function validate(schema: unknown, value: unknown): string[] {
	assertSupportedSchema(schema);
	const errors: string[] = [];
	check(schema, value, schema, '$', errors);
	return errors;
}

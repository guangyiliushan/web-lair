#!/usr/bin/env node
/**
 * Render the contract tables in `deploy/contract.md` from `deploy/contract.json`.
 *
 * The JSON is the single source of truth; this script owns every table between
 * the two markers and leaves the prose outside them alone, so hand-written
 * sections survive regeneration. `--check` compares the rendered document with
 * the file on disk and exits 1 on drift (the CI gate); without it the file is
 * rewritten in place.
 *
 * Usage:
 *   node scripts/contract-docs.ts          # render into deploy/contract.md
 *   node scripts/contract-docs.ts --check  # exit 1 if the file is stale
 *
 * Runs on plain Node (native type stripping): no `$lib` imports, no tsx.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONTRACT_PATH = `${ROOT}deploy/contract.json`;
const DOC_PATH = `${ROOT}deploy/contract.md`;

const BEGIN_MARKER = '<!-- BEGIN GENERATED: contract-tables -->';
const END_MARKER = '<!-- END GENERATED: contract-tables -->';

interface DerivedFrom {
	by: string;
	template: string;
}

interface EnvEntry {
	name: string;
	layer: 'compose' | 'app';
	required: boolean;
	sensitive: boolean;
	lifecycle: string;
	enforcedBy: string;
	derivedFrom?: DerivedFrom;
	derivedTo?: string[];
}

interface Contract {
	schemaVersion: number;
	contractVersion: string;
	hostRequirements?: string;
	image: {
		repository: string;
		platforms: string[];
		user: string;
		port: number;
		digestPinned: boolean;
	};
	env: { compose: EnvEntry[]; app: EnvEntry[] };
	installer: {
		registry: string;
		digestSource: string;
		pullCredential: {
			env: string;
			scope: string;
			sensitive: boolean;
			lifecycle: string;
			credentialSession: string;
		};
	};
	probes: Record<string, string | number>;
	signals: Record<string, string | number | boolean>;
	storage: { postgresMin: number; s3Style: string; s3Ops: string[] };
	migrations: Record<string, string>;
	logs: Record<string, string>;
	verify: Record<string, string>;
}

/** Pad every cell to the widest one, matching the formatting Prettier expects. */
function markdownTable(headers: string[], rows: string[][]): string {
	const widths = headers.map((header, column) =>
		Math.max(3, header.length, ...rows.map((row) => (row[column] ?? '').length))
	);
	const renderRow = (cells: string[]): string =>
		`| ${cells.map((cell, column) => cell.padEnd(widths[column])).join(' | ')} |`;
	const separator = `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`;
	return [renderRow(headers), separator, ...rows.map(renderRow)].join('\n');
}

function keyValueTable(entries: Array<[string, string]>): string {
	return markdownTable(
		['field', 'value'],
		entries.map(([key, value]) => [key, value])
	);
}

function yesNo(value: boolean): string {
	return value ? 'yes' : 'no';
}

function codeList(values: string[]): string {
	return values.map((value) => `\`${value}\``).join(', ');
}

function derivation(entry: EnvEntry): string {
	if (!entry.derivedFrom) return '-';
	return `\`${entry.derivedFrom.by}\`: \`${entry.derivedFrom.template}\``;
}

function envTable(entries: EnvEntry[]): string {
	return markdownTable(
		['name', 'required', 'sensitive', 'lifecycle', 'enforced by', 'derived from', 'derived to'],
		entries.map((entry) => [
			`\`${entry.name}\``,
			yesNo(entry.required),
			yesNo(entry.sensitive),
			entry.lifecycle,
			entry.enforcedBy,
			derivation(entry),
			entry.derivedTo ? codeList(entry.derivedTo) : '-'
		])
	);
}

/** The whole generated block, markers excluded. Kept free of timestamps so a check is stable. */
export function renderTables(contract: Contract): string {
	const { image, installer, probes, signals, storage, migrations, logs, verify } = contract;
	const credential = installer.pullCredential;
	return [
		'### Versions',
		'',
		keyValueTable([
			['schemaVersion', String(contract.schemaVersion)],
			['contractVersion', contract.contractVersion]
		]),
		'',
		'### Image',
		'',
		keyValueTable([
			['repository', `\`${image.repository}\``],
			['platforms', codeList(image.platforms)],
			['user', `\`${image.user}\``],
			['port', String(image.port)],
			['digest pinned', yesNo(image.digestPinned)]
		]),
		'',
		'### Environment',
		'',
		'`required` means the installer must produce a non-empty value; `sensitive` means the',
		'value is a credential or capability URL and must not reach logs or receipts.',
		'`enforcedBy: boot` fails the process at startup, `feature` disables one feature,',
		'`installer` is generated during installation, `optional` has a working default.',
		'',
		`#### compose layer (${contract.env.compose.length})`,
		'',
		envTable(contract.env.compose),
		'',
		`#### app layer (${contract.env.app.length})`,
		'',
		envTable(contract.env.app),
		'',
		'### Installer',
		'',
		keyValueTable([
			['registry', `\`${installer.registry}\``],
			['digest source', `\`${installer.digestSource}\``],
			['pull credential', `\`${credential.env}\``],
			['pull scope', `\`${credential.scope}\``],
			['pull lifecycle', credential.lifecycle],
			['credential session', `\`${credential.credentialSession}\``],
			['credential sensitive', yesNo(credential.sensitive)]
		]),
		'',
		'### Probes',
		'',
		keyValueTable(Object.entries(probes).map(([key, value]) => [key, `\`${value}\``])),
		'',
		'### Signals',
		'',
		keyValueTable(Object.entries(signals).map(([key, value]) => [key, `\`${String(value)}\``])),
		'',
		'### Storage',
		'',
		keyValueTable([
			['postgres minimum', String(storage.postgresMin)],
			['s3 addressing', `\`${storage.s3Style}\``],
			['s3 operations', codeList(storage.s3Ops)]
		]),
		'',
		'### Migrations',
		'',
		keyValueTable(Object.entries(migrations).map(([key, value]) => [key, `\`${value}\``])),
		'',
		'### Logs',
		'',
		keyValueTable(Object.entries(logs).map(([key, value]) => [key, `\`${value}\``])),
		'',
		'### Verify',
		'',
		keyValueTable(Object.entries(verify).map(([key, value]) => [key, `\`${value}\``])),
		''
	].join('\n');
}

function spliceBlock(document: string, block: string): string {
	const start = document.indexOf(BEGIN_MARKER);
	const end = document.indexOf(END_MARKER);
	if (start === -1 || end === -1) {
		throw new Error(
			`${DOC_PATH}: expected the markers ${BEGIN_MARKER} and ${END_MARKER}; not rewriting`
		);
	}
	if (end < start) throw new Error(`${DOC_PATH}: the generated markers are out of order`);
	return `${document.slice(0, start + BEGIN_MARKER.length)}\n\n${block}\n${document.slice(end)}`;
}

const TEMPLATE = `# Install contract

\`deploy/contract.json\` is the machine-readable install contract and
\`deploy/contract.schema.json\` validates its structure. This page is its human view:
everything between the markers below is generated, everything outside them is hand-written.

${BEGIN_MARKER}

${END_MARKER}
`;

export function renderDocument(document: string, contract: Contract): string {
	const withBlock = spliceBlock(document, renderTables(contract));
	return withBlock.endsWith('\n') ? withBlock : `${withBlock}\n`;
}

function readContract(): Contract {
	return JSON.parse(readFileSync(CONTRACT_PATH, 'utf8')) as Contract;
}

function main(argv: string[]): number {
	if (argv.includes('--help') || argv.includes('-h')) {
		process.stdout.write(
			'Usage: node scripts/contract-docs.ts [--check]\n' +
				'  (no flag)  rewrite deploy/contract.md from deploy/contract.json\n' +
				'  --check    exit 1 when the committed document is stale\n'
		);
		return 0;
	}

	const check = argv.includes('--check');
	const contract = readContract();

	if (check && !existsSync(DOC_PATH)) {
		process.stderr.write(`contract docs: ${DOC_PATH} does not exist; run without --check\n`);
		return 1;
	}

	const document = existsSync(DOC_PATH) ? readFileSync(DOC_PATH, 'utf8') : TEMPLATE;
	const rendered = renderDocument(document, contract);

	if (!check) {
		if (rendered !== document) writeFileSync(DOC_PATH, rendered, 'utf8');
		process.stdout.write(`contract docs: wrote ${DOC_PATH}\n`);
		return 0;
	}

	if (rendered === document) {
		process.stdout.write('contract docs: deploy/contract.md is up to date\n');
		return 0;
	}

	const before = document.split('\n');
	const after = rendered.split('\n');
	const index = before.findIndex((line, position) => line !== after[position]);
	process.stderr.write(
		'contract docs: deploy/contract.md is stale\n' +
			`  first difference at line ${index + 1}:\n` +
			`  on disk: ${before[index] ?? '<end of file>'}\n` +
			`  expected: ${after[index] ?? '<end of file>'}\n` +
			'  regenerate: node scripts/contract-docs.ts\n'
	);
	return 1;
}

const entryPoint = process.argv[1];
const invokedDirectly =
	entryPoint !== undefined && pathToFileURL(entryPoint).href === import.meta.url;

if (invokedDirectly) process.exitCode = main(process.argv.slice(2));

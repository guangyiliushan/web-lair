// scripts/jobs-export-scripts.ts
//
// The rollback path for the DB-backed job scripts: write every `job_scripts`
// row back into the filesystem user-layer layout
// (`<out>/<name>.ts` plus `<out>/.meta/<name>.json`) that
// `JOBS_SCRIPTS_SOURCE=fs` reads. Together with the importer this is the
// export -> wipe -> import drill for the table.
//
// Integrity:
//   - sha256(code) must equal the row's `content_hash`; one mismatch aborts
//     the whole export before a single file is written (the loader refuses
//     such a row at run time for the same reason);
//   - an existing target file with different bytes is a conflict and aborts
//     unless --force; identical files are reported as unchanged, so a second
//     export is a no-op;
//   - files in the target directory that have no DB row are left untouched
//     and reported - deleting them could break the live fallback.
//
// Dry-run is the default; --apply is required to write. Script code is never
// printed, only names and hashes.
//
// Pure Node: no `$lib` alias, no extensionless relative imports. The store is
// injectable, so tests run without a database.
//
//   pnpm ops jobs export-scripts --out PATH [--apply] [--force]

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { builtinModuleFile } from '../src/lib/server/jobs/registry.ts';
import {
	isCanonicalJobName,
	jobNameForUserFile,
	sidecarPath
} from '../src/lib/server/jobs/user-layer.ts';
import { createPostgresScriptStore, scriptContentHash } from './jobs-import-scripts.ts';
import type { ScriptMeta, ScriptStore, StoredScript } from './jobs-import-scripts.ts';
import type { UserJobMeta } from '../src/lib/server/jobs/user-layer.ts';

export interface ExportConflict {
	name: string;
	/** Hash of the file already in the target directory. */
	existingHash: string;
	/** Hash of the row we would write. */
	dbHash: string;
}

export interface ExportReport {
	ok: boolean;
	/** True only when files were actually written. */
	applied: boolean;
	out: string;
	/** Rows whose hash was verified against `content_hash`. */
	verified: number;
	written: string[];
	unchanged: string[];
	conflicts: ExportConflict[];
	/** `*.ts` files in the target that no DB row claims (never deleted). */
	extraneous: string[];
	errors: string[];
}

export interface ExportOptions {
	/** Target jobs directory (the exporter creates `<out>/.meta`). */
	out: string;
	apply: boolean;
	force: boolean;
	store: ScriptStore;
	log?: (line: string) => void;
}

function shortHash(hash: string): string {
	return hash.slice(0, 12);
}

/** Sidecar body for a row; only defined fields are written. */
export function scriptMetaForRow(row: ScriptMeta): UserJobMeta {
	const meta: UserJobMeta = {};
	if (row.builtinHash !== null) meta.builtin_hash = row.builtinHash;
	if (row.forkedAt !== null) meta.forked_at = row.forkedAt;
	if (row.dismissedHashes.length > 0) meta.dismissed_hashes = row.dismissedHashes;
	if (row.timeoutMs !== null) meta.timeout_ms = row.timeoutMs;
	return meta;
}

function metaContent(row: ScriptMeta): string {
	return `${JSON.stringify(scriptMetaForRow(row), null, '\t')}\n`;
}

/** Null when nothing is there; a real IO error still throws. */
async function readIfExists(path: string): Promise<string | null> {
	try {
		return (await readFile(path)).toString('utf8');
	} catch (error) {
		const code = (error as { code?: string }).code;
		if (code === 'ENOENT' || code === 'ENOTDIR') return null;
		throw error;
	}
}

/** tmp + rename so an interrupted export never leaves a truncated script. */
async function atomicWrite(path: string, content: string): Promise<void> {
	const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
	try {
		await writeFile(tmp, content, 'utf8');
		await rename(tmp, path);
	} catch (error) {
		await rm(tmp, { force: true }).catch(() => {});
		throw error;
	}
}

/** `*.ts` files under `out` that do not belong to any exported row. */
async function findExtraneous(out: string, known: Set<string>): Promise<string[]> {
	let entries;
	try {
		entries = await readdir(out, { withFileTypes: true });
	} catch (error) {
		const code = (error as { code?: string }).code;
		if (code === 'ENOENT' || code === 'ENOTDIR') return [];
		throw error;
	}
	const extraneous: string[] = [];
	for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.isFile()) continue;
		const name = jobNameForUserFile(entry.name);
		if (name !== null && !known.has(name)) extraneous.push(entry.name);
	}
	return extraneous;
}

interface PlannedWrite {
	row: StoredScript;
	file: string;
	metaFile: string;
	meta: string;
	/** False when the target already holds identical bytes (meta only). */
	writeCode: boolean;
}

/**
 * Export every row. Integrity and conflict checks run over the full set before
 * any write, so the command either writes a complete, hash-verified snapshot
 * or changes nothing.
 */
export async function runExportScripts(options: ExportOptions): Promise<ExportReport> {
	const log = options.log ?? ((line: string) => console.log(line));
	const report: ExportReport = {
		ok: true,
		applied: false,
		out: options.out,
		verified: 0,
		written: [],
		unchanged: [],
		conflicts: [],
		extraneous: [],
		errors: []
	};

	let rows: StoredScript[];
	try {
		rows = await options.store.listAll();
	} catch (error) {
		report.ok = false;
		report.errors.push(`cannot read job_scripts: ${(error as Error).message}`);
		log(`jobs export-scripts: ${options.out}`);
		log(`  error    ${report.errors[0]}`);
		return report;
	}

	// Integrity and name checks first: a corrupt row must stop the export
	// before any target file is created or overwritten.
	for (const row of rows) {
		if (!isCanonicalJobName(row.name)) {
			report.errors.push(`job_scripts.name "${row.name}" is not a canonical job name`);
			continue;
		}
		const actual = scriptContentHash(row.code);
		if (actual !== row.contentHash) {
			report.errors.push(
				`${row.name}: content_hash ${shortHash(row.contentHash)} does not match sha256(code) ${shortHash(actual)}`
			);
			continue;
		}
		report.verified += 1;
	}
	if (report.errors.length > 0) {
		report.ok = false;
		log(`jobs export-scripts: ${options.out}`);
		for (const error of report.errors) log(`  error    ${error}`);
		log('aborted: job_scripts failed verification; no files written');
		return report;
	}

	const plans: PlannedWrite[] = [];
	for (const row of rows) {
		const file = join(options.out, builtinModuleFile(row.name));
		const metaFile = sidecarPath(options.out, row.name);
		const meta = metaContent(row);
		const existingCode = await readIfExists(file);
		const existingMeta = await readIfExists(metaFile);
		if (existingCode === row.code && existingMeta === meta) {
			report.unchanged.push(row.name);
			continue;
		}
		if (existingCode !== null && existingCode !== row.code && !options.force) {
			report.conflicts.push({
				name: row.name,
				existingHash: scriptContentHash(existingCode),
				dbHash: row.contentHash
			});
			continue;
		}
		plans.push({
			row,
			file,
			metaFile,
			meta,
			writeCode: existingCode !== row.code
		});
	}

	report.extraneous = await findExtraneous(options.out, new Set(rows.map((row) => row.name)));

	log(`jobs export-scripts: ${options.out} (${options.apply ? 'apply' : 'dry-run'})`);
	for (const plan of plans) {
		const codeState = plan.writeCode ? 'write' : 'meta';
		log(`  ${codeState.padEnd(8)} ${plan.row.name}  ${shortHash(plan.row.contentHash)}`);
	}
	for (const name of report.unchanged) log(`  unchanged ${name}`);
	for (const conflict of report.conflicts) {
		log(
			`  conflict ${conflict.name}  existing=${shortHash(conflict.existingHash)} db=${shortHash(conflict.dbHash)}`
		);
	}
	for (const file of report.extraneous)
		log(`  extraneous ${file} (no job_scripts row; left untouched)`);

	if (report.conflicts.length > 0) {
		report.ok = false;
		log(
			`aborted: ${report.conflicts.length} target file(s) differ; re-run with --force to overwrite (no files written)`
		);
		return report;
	}

	report.written = plans.map((plan) => plan.row.name);
	log(
		`summary: ${rows.length} row(s) verified - ${plans.length} to write, ${report.unchanged.length} unchanged`
	);
	if (!options.apply) {
		log('dry-run only - re-run with --apply to write.');
		return report;
	}
	if (plans.length === 0) {
		log('nothing to write; the target already matches job_scripts');
		return report;
	}

	await mkdir(join(options.out, '.meta'), { recursive: true });
	let wrote = false;
	for (const plan of plans) {
		try {
			await mkdir(dirname(plan.metaFile), { recursive: true });
			if (plan.writeCode) await atomicWrite(plan.file, plan.row.code);
			await atomicWrite(plan.metaFile, plan.meta);
			wrote = true;
		} catch (error) {
			report.ok = false;
			report.applied = wrote;
			report.errors.push(`${plan.row.name}: ${(error as Error).message}`);
			log(`  error    write ${plan.row.name}: ${(error as Error).message}`);
			return report;
		}
	}

	report.applied = wrote;
	log(`applied: ${plans.length} file(s) written to ${options.out}`);
	return report;
}

const USAGE = `usage: lair jobs export-scripts --out PATH [--apply] [--force]

Writes every job_scripts row as <out>/<name>.ts plus <out>/.meta/<name>.json,
the layout JOBS_SCRIPTS_SOURCE=fs reads. Each row's sha256(code) is checked
against content_hash before anything is written. An existing file with
different bytes aborts the export unless --force.
Dry-run by default: pass --apply to write.`;

interface ExportArgs {
	out: string | null;
	apply: boolean;
	force: boolean;
	help: boolean;
}

function parseArgs(argv: string[]): ExportArgs {
	const args: ExportArgs = { out: null, apply: false, force: false, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--apply') args.apply = true;
		else if (arg === '--force') args.force = true;
		else if (arg === '--help' || arg === '-h') args.help = true;
		else if (arg === '--out') {
			const value = argv[index + 1];
			if (!value) throw new Error('--out requires a path');
			args.out = value;
			index += 1;
		} else if (arg.startsWith('--out=')) {
			args.out = arg.slice('--out='.length);
			if (!args.out) throw new Error('--out requires a path');
		} else {
			throw new Error(`unknown argument: ${arg}`);
		}
	}
	return args;
}

async function main(argv: string[]): Promise<void> {
	let args: ExportArgs;
	try {
		args = parseArgs(argv);
	} catch (error) {
		console.error(`jobs export-scripts: ${(error as Error).message}`);
		console.error(USAGE);
		process.exitCode = 2;
		return;
	}
	if (args.help) {
		console.log(USAGE);
		return;
	}
	if (!args.out) {
		console.error('jobs export-scripts: --out PATH is required');
		console.error(USAGE);
		process.exitCode = 2;
		return;
	}
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) {
		console.error('jobs export-scripts: DATABASE_URL is required');
		process.exitCode = 2;
		return;
	}
	const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
	try {
		const report = await runExportScripts({
			out: args.out,
			apply: args.apply,
			force: args.force,
			store: createPostgresScriptStore(sql)
		});
		process.exitCode = report.ok ? 0 : 1;
	} catch (error) {
		console.error(`jobs export-scripts: ${(error as Error).message}`);
		process.exitCode = 1;
	} finally {
		await sql.end({ timeout: 5 });
	}
}

const invokedDirectly =
	process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) await main(process.argv.slice(2));

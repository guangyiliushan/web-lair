// scripts/verify-request-log.ts
//
// 5xx reconciliation for the two logs that describe the same traffic: the app's
// `[req]` lines (`src/lib/server/observability/request-log.ts`) and the edge's
// JSON access log (`deploy/Caddyfile`: `format json`, `log_append
// request_uuid`). Both sides name the same request: Caddy mints the id
// (`header_up X-Request-Id`), the app prints it as `id=`, the access log records
// it as `request_uuid`.
//
// The window is NOT detected here - export both logs for the SAME period first.
// Known asymmetries make some difference legitimate:
//   - `/api/health`, `/api/ready` are silent in the app and `log_skip`ped at the
//     edge (the access log never sees them at all);
//   - `/api/auth/*`, confirm/unsubscribe/reset-password are `log_skip`ped at the
//     edge but still produce an app line, so an app-side 5xx there has no edge
//     twin;
//   - Caddy itself answers `/api/ready*` with 404 and 502/504 when the upstream
//     never responded, so the edge can record a 5xx the app never logged;
//   - a process killed mid-request emits no line at all.
// Hence `--tolerance`: 0 for one clean window, widen it when rotation
// boundaries are included.
//
// Both files are read into memory. Logs from a whole month should be
// pre-filtered (`grep '\[req\]'`, `grep '"status":5'`) - the parser ignores
// everything it is not looking for, so the 5xx counts are unchanged (the
// `requests` totals then only describe what the filter kept). A
// `docker compose logs` prefix on either side is tolerated.
//
// Usage:
//   node scripts/verify-request-log.ts --app app.log --edge access.log
//   cat app.log | node scripts/verify-request-log.ts --app - --edge access.log
//   node scripts/verify-request-log.ts --app app.log --edge access.log \
//     --tolerance 2 --json
//
// Exit codes: 0 = within tolerance, 1 = over threshold, 2 = usage/IO error.

import { readFileSync } from 'node:fs';

/**
 * `[req]` line exactly as `formatRequestLog` writes it. Matching anywhere in
 * the line lets the same parser read a bare file, `docker compose logs` output
 * (timestamp + service prefix) and a `grep` result, without trusting the prefix.
 */
const APP_LINE = /\[req\] id=(\S+) method=(\S+) path=(\S+) status=(\d{3}) dur_ms=\d+/;

const EXAMPLE_LIMIT = 10;

export interface RequestRecord {
	/** Correlation id. `null` only for an edge entry whose `request_uuid` is missing. */
	readonly id: string | null;
	readonly method: string | null;
	/** Path only: query strings on this site carry permanent bearer tokens. */
	readonly path: string | null;
	readonly status: number;
}

export interface ParsedLog {
	readonly records: RequestRecord[];
	/** Lines that looked like the format but did not parse (a format drift signal). */
	readonly unrecognised: number;
}

export function parseAppLog(text: string): ParsedLog {
	const records: RequestRecord[] = [];
	let unrecognised = 0;
	for (const line of text.split(/\r?\n/)) {
		if (!line.includes('[req]')) continue;
		const match = APP_LINE.exec(line);
		if (match === null) {
			unrecognised += 1;
			continue;
		}
		records.push({
			id: match[1],
			method: match[2],
			path: match[3],
			status: Number(match[4])
		});
	}
	return { records, unrecognised };
}

/**
 * Strip query and hash before anything is printed. The Caddyfile skips the
 * token-bearing paths, but a URI that merely looks harmless can still carry a
 * query string, and this report is meant to be pasted into a ticket.
 */
function pathOnly(uri: string): string {
	return uri.split(/[?#]/)[0];
}

export function parseEdgeLog(text: string): ParsedLog {
	const records: RequestRecord[] = [];
	let unrecognised = 0;
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		// `docker compose logs` prefixes each line with a timestamp and service
		// name; the JSON object starts after it. A line with no `{` (compose
		// warnings, shell prompts) is not an access-log entry at all.
		const start = trimmed.indexOf('{');
		if (start === -1) continue;
		const candidate = trimmed.slice(start);
		let parsed: unknown;
		try {
			parsed = JSON.parse(candidate);
		} catch {
			// Only a bare JSON line that fails to parse is a format problem; a
			// prefixed line that merely contains a brace is noise.
			if (start === 0) unrecognised += 1;
			continue;
		}
		if (typeof parsed !== 'object' || parsed === null) {
			if (start === 0) unrecognised += 1;
			continue;
		}
		const entry = parsed as Record<string, unknown>;
		// Caddy's other JSON loggers (tls, admin) carry no numeric `status`.
		if (typeof entry.status !== 'number') continue;
		const request = (
			typeof entry.request === 'object' && entry.request !== null ? entry.request : {}
		) as Record<string, unknown>;
		records.push({
			id: typeof entry.request_uuid === 'string' ? entry.request_uuid : null,
			method: typeof request.method === 'string' ? request.method : null,
			path: typeof request.uri === 'string' ? pathOnly(request.uri) : null,
			status: entry.status
		});
	}
	return { records, unrecognised };
}

export interface Reconciliation {
	readonly app: { total: number; serverErrors: number; unrecognised: number };
	readonly edge: { total: number; serverErrors: number; unrecognised: number };
	/** edge minus app; signed so the report says which side is ahead. */
	readonly delta: number;
	readonly tolerance: number;
	readonly ok: boolean;
	/** 5xx ids present on both sides. */
	readonly matched: number;
	/** 5xx in the app log with no 5xx entry at the edge (auth paths, pid killed). */
	readonly onlyApp: RequestRecord[];
	/** 5xx at the edge with no app line (edge-answered 404/502, app killed). */
	readonly onlyEdge: RequestRecord[];
	readonly edgeWithoutId: number;
}

const isServerError = (status: number): boolean => status >= 500 && status <= 599;

export function reconcile(app: ParsedLog, edge: ParsedLog, tolerance: number): Reconciliation {
	const appErrors = app.records.filter((record) => isServerError(record.status));
	const edgeErrors = edge.records.filter((record) => isServerError(record.status));

	const appIds = new Set<string>();
	for (const record of appErrors) if (record.id !== null) appIds.add(record.id);
	const edgeIds = new Set<string>();
	let edgeWithoutId = 0;
	for (const record of edgeErrors) {
		if (record.id === null) edgeWithoutId += 1;
		else edgeIds.add(record.id);
	}

	const onlyApp = appErrors.filter((record) => record.id !== null && !edgeIds.has(record.id));
	const onlyEdge = edgeErrors.filter((record) => record.id !== null && !appIds.has(record.id));
	const matched = appErrors.filter((record) => record.id !== null && edgeIds.has(record.id)).length;
	const delta = edgeErrors.length - appErrors.length;

	return {
		app: {
			total: app.records.length,
			serverErrors: appErrors.length,
			unrecognised: app.unrecognised
		},
		edge: {
			total: edge.records.length,
			serverErrors: edgeErrors.length,
			unrecognised: edge.unrecognised
		},
		delta,
		tolerance,
		ok: Math.abs(delta) <= tolerance,
		matched,
		onlyApp,
		onlyEdge,
		edgeWithoutId
	};
}

function describe(record: RequestRecord): string {
	return `${record.id ?? '(no id)'} ${record.method ?? '?'} ${record.path ?? '?'} (${record.status})`;
}

function unrecognisedNote(count: number, what: string): string {
	return count === 0 ? '' : ` [${count} ${what} lines unrecognised]`;
}

function sign(value: number): string {
	return value > 0 ? `+${value}` : String(value);
}

function report(result: Reconciliation, appSource: string, edgeSource: string): void {
	console.log(
		`→ app  ${appSource}: ${result.app.total} requests, ${result.app.serverErrors} × 5xx` +
			unrecognisedNote(result.app.unrecognised, '[req]')
	);
	console.log(
		`→ edge ${edgeSource}: ${result.edge.total} requests, ${result.edge.serverErrors} × 5xx` +
			unrecognisedNote(result.edge.unrecognised, 'JSON')
	);
	console.log(
		`→ join matched=${result.matched} app-only=${result.onlyApp.length}` +
			` edge-only=${result.onlyEdge.length} edge-without-id=${result.edgeWithoutId}`
	);
	for (const record of result.onlyApp.slice(0, EXAMPLE_LIMIT))
		console.log(`    app-only  ${describe(record)}`);
	for (const record of result.onlyEdge.slice(0, EXAMPLE_LIMIT))
		console.log(`    edge-only ${describe(record)}`);
	const hidden =
		Math.max(0, result.onlyApp.length - EXAMPLE_LIMIT) +
		Math.max(0, result.onlyEdge.length - EXAMPLE_LIMIT);
	if (hidden > 0) console.log(`    (+${hidden} more not shown)`);

	console.log(
		`${result.ok ? '✓' : '✗'} 5xx delta ${sign(result.delta)} (edge - app), ` +
			`tolerance ${result.tolerance}`
	);
}

function reportJson(result: Reconciliation, appSource: string, edgeSource: string): void {
	console.log(
		JSON.stringify({
			ok: result.ok,
			app: { source: appSource, ...result.app },
			edge: { source: edgeSource, ...result.edge },
			delta: result.delta,
			tolerance: result.tolerance,
			ids: {
				matched: result.matched,
				onlyApp: result.onlyApp.map(describe),
				onlyEdge: result.onlyEdge.map(describe),
				edgeWithoutId: result.edgeWithoutId
			}
		})
	);
}

const USAGE = [
	'usage: node scripts/verify-request-log.ts --app <file|-> --edge <file|-> [--tolerance N] [--json]',
	'',
	'  --app <path>       app log containing `[req]` lines (`-` reads stdin)',
	'  --edge <path>      Caddy JSON access log           (`-` reads stdin)',
	'  --tolerance <n>    allowed |edge - app| before exiting 1 (default 0)',
	'  --json             print one machine-readable summary instead of the report',
	'  -h, --help         this text',
	'',
	'Export both logs for the same window; the script cannot infer one.'
].join('\n');

function usageError(message: string): never {
	console.error(`verify-request-log: ${message}\n\n${USAGE}`);
	process.exit(2);
}

function parseArgs(argv: string[]): {
	app: string;
	edge: string;
	tolerance: number;
	json: boolean;
} {
	let app: string | null = null;
	let edge: string | null = null;
	let tolerance = 0;
	let json = false;

	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--app') {
			app = argv[index + 1] ?? usageError('--app needs a path');
			index += 1;
		} else if (arg === '--edge') {
			edge = argv[index + 1] ?? usageError('--edge needs a path');
			index += 1;
		} else if (arg === '--tolerance') {
			const raw = argv[index + 1];
			if (raw === undefined || !/^\d+$/.test(raw))
				usageError('--tolerance expects a non-negative integer');
			tolerance = Number(raw);
			index += 1;
		} else if (arg === '--json') {
			json = true;
		} else if (arg === '-h' || arg === '--help') {
			console.log(USAGE);
			process.exit(0);
		} else {
			usageError(`unknown argument: ${arg}`);
		}
	}

	if (app === null || edge === null) usageError('both --app and --edge are required');
	if (app === '-' && edge === '-') usageError('only one input may read stdin');
	return { app, edge, tolerance, json };
}

async function readSource(source: string): Promise<string> {
	if (source !== '-') {
		try {
			return readFileSync(source, 'utf8');
		} catch (error) {
			usageError(
				`cannot read ${source}: ${error instanceof Error ? error.message : String(error)}`
			);
		}
	}
	// Streaming rather than readFileSync(0): fd 0 is not readable that way on
	// every platform this repository runs on.
	return new Promise<string>((resolve, reject) => {
		let data = '';
		process.stdin.setEncoding('utf8');
		process.stdin.on('data', (chunk: string) => {
			data += chunk;
		});
		process.stdin.on('end', () => resolve(data));
		process.stdin.on('error', reject);
	});
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	const app = parseAppLog(await readSource(args.app));
	const edge = parseEdgeLog(await readSource(args.edge));

	// Both sides empty is not a pass: it means the paths, the format or the
	// window are wrong, and a silent green would hide a disabled request log.
	if (app.records.length === 0 && edge.records.length === 0) {
		console.error(
			'verify-request-log: parsed no requests on either side - check the paths, ' +
				'the format and the window'
		);
		process.exitCode = 2;
		return;
	}

	const result = reconcile(app, edge, args.tolerance);
	if (args.json) reportJson(result, args.app, args.edge);
	else report(result, args.app, args.edge);
	process.exitCode = result.ok ? 0 : 1;
}

main().catch((error: unknown) => {
	console.error(
		'✗ verify-request-log failed:',
		error instanceof Error ? error.message : String(error)
	);
	process.exitCode = 2;
});

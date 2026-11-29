import { randomFillSync } from 'node:crypto';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit';

declare global {
	// Declaration merging is the only way to extend SvelteKit's global `App.Locals`;
	// the rule targets runtime namespaces, and this block emits no JavaScript.
	// eslint-disable-next-line @typescript-eslint/no-namespace -- ambient merge into SvelteKit's App.Locals
	namespace App {
		interface Locals {
			/**
			 * Correlation id for the request being handled: the value the edge minted
			 * when it is well-formed, otherwise one generated here. Error handling reads
			 * it back off `locals` to print the same id as the request line, so a 500 in
			 * the log can be joined to the access-log entry that caused it.
			 */
			requestId?: string;
		}
	}
}

/**
 * Header the edge uses to hand its id down and the app uses to hand it back.
 *
 * Lowercase because HTTP/2 normalises header names and Node's `Headers` already
 * does; keeping one spelling in the constant means the Caddyfile check and the
 * response writer cannot drift apart by casing alone.
 */
export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * What an inbound id is allowed to be.
 *
 * Only characters that are inert in a log line are accepted: the id is
 * interpolated into `[req] id=...` verbatim, so allowing spaces, `=` or control
 * characters would let a caller forge or split log entries. Length is capped at
 * 64 so a header cannot be used to bloat every access-log record. Anything that
 * fails this pattern is replaced by a generated id - it is never rejected,
 * because a bad header is not a reason to fail an otherwise valid request.
 */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Paths that must not be correlated or logged.
 *
 * `/api/health` is polled by the container supervisor every few seconds and
 * `/api/ready` by the installer/operator; logging them would bury real traffic
 * under a constant drip and mint an id per probe for no reader. Sub-paths are
 * included so a future `/api/health/live` cannot quietly reintroduce the noise.
 */
const SILENT_PATH_PATTERN = /^\/api\/(?:health|ready)(?:\/|$)/;

export function isSilentPath(pathname: string): boolean {
	return SILENT_PATH_PATTERN.test(pathname);
}

/**
 * RFC 9562 version 7 UUID: 48-bit big-endian Unix milliseconds, version and
 * variant bits, the rest random.
 *
 * The time prefix makes ids sort in roughly arrival order when logs from
 * several processes are merged, and needs no coordination between replicas -
 * unlike a counter, which would have to be shared. Ordering *within* one
 * millisecond is random; nothing indexes by this value, it only has to be
 * unique and cheap.
 */
export function generateUuidV7(now: number = Date.now()): string {
	const bytes = Buffer.alloc(16);
	let timestamp = BigInt(Math.max(0, Math.trunc(now)));
	for (let index = 5; index >= 0; index -= 1) {
		bytes[index] = Number(timestamp & 0xffn);
		timestamp >>= 8n;
	}
	randomFillSync(bytes, 6, 10);
	bytes[6] = (bytes[6] & 0x0f) | 0x70;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;

	const hex = bytes.toString('hex');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Adopt the caller's id when it is safe to print, otherwise mint one.
 *
 * No trimming: an id with padding did not come from our own edge, and silently
 * "repairing" it would make two different strings look like one correlation.
 * Starting a new trail is the honest outcome.
 */
export function resolveRequestId(inbound: string | null): string {
	return inbound !== null && REQUEST_ID_PATTERN.test(inbound) ? inbound : generateUuidV7();
}

export interface RequestLogEntry {
	readonly id: string;
	readonly method: string;
	/** Path only. The query string is never part of a request line. */
	readonly pathname: string;
	readonly status: number;
	readonly durationMs: number;
}

/**
 * One line per request, greppable by `[req]` and joinable to the edge log by
 * `id`. Field order is fixed so `awk`/`grep -o` extraction stays trivial.
 *
 * The pathname only: query strings on this site carry permanent bearer tokens
 * (subscribe confirmation, unsubscribe, password reset), so logging the full
 * URI would leak control of a subscriber's record to anyone who can read logs.
 */
export function formatRequestLog({
	id,
	method,
	pathname,
	status,
	durationMs
}: RequestLogEntry): string {
	return `[req] id=${id} method=${method} path=${pathname} status=${status} dur_ms=${Math.round(durationMs)}`;
}

export interface RequestLogOptions {
	/** Monotonic clock; injected so tests do not depend on wall-clock timing. */
	readonly now?: () => number;
	/** Sink for the finished line; defaults to stdout via `console.info`. */
	readonly log?: (line: string) => void;
}

/**
 * Status to print for a request whose `resolve` threw.
 *
 * Three shapes reach the catch below, and only one of them is a server fault:
 *
 * - `redirect()` is ordinary control flow — a form POST answered with 303, the
 *   tailnet hand-off with 307. The edge records the 3xx; printing 500 would turn
 *   every signed-out `/admin` visit into a phantom server error and page whoever
 *   watches 5xx.
 * - `error(status)` is a deliberate refusal (404, 403, 429) that already carries
 *   the status the edge will log.
 * - Anything else is the unknown failure this line exists for: 500.
 *
 * Kit's own `isRedirect`/`isHttpError` are used rather than `instanceof` against
 * the classes: the framework branches the same way in its renderer, and the
 * predicates keep working if a second copy of the kit module is ever resolved.
 */
function statusOfThrown(error: unknown): number {
	if (isRedirect(error)) return error.status;
	if (isHttpError(error)) return error.status;
	return 500;
}

/**
 * Attach the correlation id to the response and emit the request line.
 *
 * Mount it as the OUTERMOST hook so it also covers responses that never reach a
 * route - the CSRF rejection, for instance - and so its duration spans locale
 * negotiation and session lookup rather than just rendering. The `catch` is
 * there for the same reason: a request whose `resolve` throws is exactly the
 * one whose line matters most for a post-mortem, so it is logged before the
 * error propagates to `handleError` (which prints the same id). The status on
 * that line is the thrown value's own when it carries one, 500 otherwise.
 */
export function createRequestLogHandle(options: RequestLogOptions = {}): Handle {
	const now = options.now ?? (() => performance.now());
	const log = options.log ?? ((line: string) => console.info(line));

	return async ({ event, resolve }) => {
		const { pathname } = event.url;
		if (isSilentPath(pathname)) return resolve(event);

		const id = resolveRequestId(event.request.headers.get(REQUEST_ID_HEADER));
		const method = event.request.method;
		event.locals.requestId = id;

		const started = now();
		const entry = (status: number): RequestLogEntry => ({
			id,
			method,
			pathname,
			status,
			durationMs: now() - started
		});

		let response: Response;
		try {
			response = await resolve(event);
		} catch (error) {
			log(formatRequestLog(entry(statusOfThrown(error))));
			throw error;
		}

		log(formatRequestLog(entry(response.status)));
		return withRequestId(response, id);
	};
}

/**
 * Set the header in place, rebuilding only when the runtime made it immutable.
 *
 * Mutating is preferred: rebuilding a `Response` from `Headers` risks collapsing
 * repeated `Set-Cookie` entries, which would break sign-in. Streaming bodies are
 * passed straight through in the fallback, so SSE and downloads are not buffered.
 */
function withRequestId(response: Response, id: string): Response {
	try {
		response.headers.set(REQUEST_ID_HEADER, id);
		return response;
	} catch {
		const headers = new Headers(response.headers);
		headers.set(REQUEST_ID_HEADER, id);
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers
		});
	}
}

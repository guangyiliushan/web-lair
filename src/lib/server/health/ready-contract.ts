// Wire contract for `GET /api/ready`, kept out of the route module on purpose:
// SvelteKit only allows HTTP handlers and config exports from `+server.ts`, so
// a non-HTTP `export` there fails `vite build` with "Invalid export". The route
// imports these constants; `ready-route.test.ts` pins them to literals so a
// change to the status set or the body field list is a deliberate compatibility
// decision, not a refactor.
import type { ReadyResult } from './ready';

/**
 * The four answers this route can give, named once so a test and a monitor read
 * the same numbers. `hidden` is a real 404 with no body, not a JSON error: to an
 * unauthenticated caller the probe must be indistinguishable from a route that
 * does not exist.
 */
export const READY_STATUS = {
	ready: 200,
	notReady: 503,
	unauthorized: 401,
	hidden: 404
} as const;

/**
 * Fields of the 200/503 body, in the order they are built. The route's
 * `wireBody` copies exactly these off the probe result instead of spreading it,
 * so a future `ReadyResult` field cannot leak onto the wire by default; the
 * route test pins the list as a literal.
 */
export const READY_RESPONSE_FIELDS = ['status', 'db', 'valkey', 'checkedAt', 'cached'] as const;

/** The 200/503 body: exactly the frozen fields, nothing from `ReadyResult` beyond them. */
export type ReadyWireBody = Pick<ReadyResult, (typeof READY_RESPONSE_FIELDS)[number]>;

/** The complete 401 body: no detail about the expected token, no per-check data. */
export const READY_UNAUTHORIZED_BODY = { status: 'unauthorized' } as const;

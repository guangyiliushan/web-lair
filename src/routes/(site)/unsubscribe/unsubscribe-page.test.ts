import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The unsubscribe landing page must accept the stable opt-out token that the
 * confirmation mail now embeds. The service lookup is mocked here on purpose:
 * this test pins the route-to-service wiring, while `subscriptions.test.ts`
 * pins the dual-hash predicate itself.
 */
const { state, byUnsubscribeMock, unsubscribeMock } = vi.hoisted(() => ({
	state: { row: null as null | { status: string; email: string; expired: boolean } },
	byUnsubscribeMock: vi.fn(),
	unsubscribeMock: vi.fn()
}));

vi.mock('$lib/server/services/subscriptions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/services/subscriptions')>();
	return {
		...actual,
		subscriptionByUnsubscribeToken: byUnsubscribeMock,
		unsubscribe: unsubscribeMock
	};
});

import { actions, load } from './+page.server';

const STABLE = 'b'.repeat(43);

function event(token: string) {
	const headers = vi.fn();
	return {
		headers,
		event: {
			url: new URL(`http://localhost/zh-cn/unsubscribe?token=${token}`),
			setHeaders: headers
		} as never
	};
}

beforeEach(() => {
	byUnsubscribeMock.mockReset();
	unsubscribeMock.mockReset();
	state.row = null;
});

describe('unsubscribe landing page', () => {
	it('renders the form for a stable opt-out token', async () => {
		state.row = { status: 'subscribed', email: 'reader@example.com', expired: false };
		byUnsubscribeMock.mockResolvedValue(state.row);

		const { event: requestEvent, headers } = event(STABLE);
		const data = (await load(requestEvent as never)) as {
			status: string;
			email: string | null;
			token: string;
		};

		expect(byUnsubscribeMock).toHaveBeenCalledWith(STABLE);
		expect(data).toMatchObject({ status: 'subscribed', email: 'reader@example.com' });
		expect(headers).toHaveBeenCalledWith({
			'referrer-policy': 'strict-origin',
			'cache-control': 'no-store'
		});
	});

	it('does not query the service for a malformed token', async () => {
		const { event: requestEvent } = event('not-a-token');
		const data = (await load(requestEvent as never)) as { status: string };
		expect(byUnsubscribeMock).not.toHaveBeenCalled();
		expect(data.status).toBe('invalid');
	});

	it('POSTs a stable token to unsubscribe()', async () => {
		unsubscribeMock.mockResolvedValue('unsubscribed');
		const body = new FormData();
		body.set('token', STABLE);
		const result = await actions.default({
			request: new Request('http://localhost/zh-cn/unsubscribe', { method: 'POST', body })
		} as never);
		expect(unsubscribeMock).toHaveBeenCalledWith(STABLE);
		expect(result).toEqual({ result: 'unsubscribed' });
	});
});

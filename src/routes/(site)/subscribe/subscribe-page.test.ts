import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Subscribe action: honeypot first, validation before the
 * service, fail-open rate limiting, an indistinguishable success for
 * pending/already-subscribed, and a visible 503 when the confirmation mail
 * cannot be sent.
 */
const { state, requestSubscriptionMock, sendMailMock, rateLimitMock, discardMock, restoreMock } =
	vi.hoisted(() => {
		const state = {
			env: {
				ORIGIN: 'https://lair.example',
				SUBSCRIBE_HMAC_KEY: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='
			} as Record<string, string>,
			locale: 'zh-cn'
		};
		const requestSubscriptionMock = vi.fn();
		const sendMailMock = vi.fn();
		const rateLimitMock = vi.fn(async () => ({ allowed: true, count: 1 }));
		const discardMock = vi.fn(async () => {});
		const restoreMock = vi.fn(async () => {});
		return {
			state,
			requestSubscriptionMock,
			sendMailMock,
			rateLimitMock,
			discardMock,
			restoreMock
		};
	});

vi.mock('$env/dynamic/private', () => ({ env: state.env }));
vi.mock('$lib/paraglide/runtime', () => ({ getLocale: () => state.locale }));
vi.mock('$lib/paraglide/messages', () => ({
	m: {
		subscribe_err_email: () => 'err-email',
		subscribe_err_rate: () => 'err-rate',
		subscribe_err_mail: () => 'err-mail'
	}
}));
vi.mock('$lib/server/cache', () => ({ getCache: () => ({}) }));
vi.mock('$lib/server/cache/store', () => ({ rateLimit: rateLimitMock }));
vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/db/system', () => ({ subscriptions: {}, emailSuppressions: {} }));
vi.mock('$lib/server/services/subscriptions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/services/subscriptions')>();
	return {
		...actual,
		requestSubscription: requestSubscriptionMock,
		discardPendingToken: discardMock,
		restoreSubscription: restoreMock
	};
});
vi.mock('$lib/server/mail/transport', () => ({ sendMailOrDevLog: sendMailMock }));

import { actions } from './+page.server';

function event(fields: Record<string, string>, ip = '203.0.113.7') {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) body.set(key, value);
	return {
		request: new Request('http://localhost/zh-cn/subscribe', { method: 'POST', body }),
		getClientAddress: () => ip,
		url: new URL('http://localhost/zh-cn/subscribe')
	} as unknown as Parameters<typeof actions.default>[0];
}

beforeEach(() => {
	requestSubscriptionMock.mockReset();
	discardMock.mockReset();
	restoreMock.mockReset();
	sendMailMock.mockReset();
	sendMailMock.mockResolvedValue(undefined);
	rateLimitMock.mockReset();
	rateLimitMock.mockResolvedValue({ allowed: true, count: 1 });
});

describe('subscribe action', () => {
	it('silently accepts the honeypot without touching the service', async () => {
		const result = await actions.default(event({ email: 'a@b.co', website: 'bot' }));
		expect(result).toEqual({ success: true });
		expect(requestSubscriptionMock).not.toHaveBeenCalled();
		expect(sendMailMock).not.toHaveBeenCalled();
	});

	it('rejects an invalid address before any service call', async () => {
		const result = (await actions.default(event({ email: 'nope' }))) as {
			status: number;
			data: { message: string };
		};
		expect(result.status).toBe(400);
		expect(result.data.message).toBe('err-email');
		expect(requestSubscriptionMock).not.toHaveBeenCalled();
	});

	it('returns 429 when the per-address bucket is exhausted', async () => {
		rateLimitMock.mockResolvedValueOnce({ allowed: false, count: 11 });
		const result = (await actions.default(event({ email: 'a@b.co' }))) as {
			status: number;
			data: { message: string };
		};
		expect(result.status).toBe(429);
		expect(result.data.message).toBe('err-rate');
		expect(rateLimitMock).toHaveBeenCalledWith(
			expect.anything(),
			'limits:subscribe:203.0.113.7',
			10,
			3600
		);
		expect(requestSubscriptionMock).not.toHaveBeenCalled();
	});

	it('caps one address at 5 / 24 h without mailing, writing or changing the answer', async () => {
		rateLimitMock.mockResolvedValueOnce({ allowed: true, count: 1 });
		rateLimitMock.mockResolvedValueOnce({ allowed: false, count: 6 });
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		const result = await actions.default(event({ email: 'reader@example.com' }));

		expect(result).toEqual({ success: true });
		expect(rateLimitMock).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.stringMatching(/^limits:subscribe:addr:[0-9a-f]{64}$/),
			5,
			86_400
		);
		expect(requestSubscriptionMock).not.toHaveBeenCalled();
		expect(sendMailMock).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('address cap'));
		warn.mockRestore();
	});

	it('degrades to the IP bucket when SUBSCRIBE_HMAC_KEY is missing', async () => {
		const key = state.env.SUBSCRIBE_HMAC_KEY;
		delete state.env.SUBSCRIBE_HMAC_KEY;
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		requestSubscriptionMock.mockResolvedValueOnce({
			kind: 'pending',
			token: 'tok_1',
			send: false
		});

		await actions.default(event({ email: 'reader@example.com' }));

		expect(rateLimitMock).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('SUBSCRIBE_HMAC_KEY'));
		state.env.SUBSCRIBE_HMAC_KEY = key;
		warn.mockRestore();
	});

	it('sends the confirmation link with the reader locale and reports success', async () => {
		requestSubscriptionMock.mockResolvedValueOnce({ kind: 'pending', token: 'tok_1' });
		const result = await actions.default(event({ email: ' Reader@Example.com ' }));
		expect(result).toEqual({ success: true });
		expect(requestSubscriptionMock).toHaveBeenCalledWith({
			email: 'reader@example.com',
			lang: 'zh-cn',
			source: 'subscribe-page'
		});
		expect(sendMailMock).toHaveBeenCalledTimes(1);
		expect(sendMailMock).toHaveBeenCalledWith(
			expect.objectContaining({
				to: 'reader@example.com',
				subject: '确认订阅',
				text: expect.stringContaining('https://lair.example/zh-cn/subscribe/confirm?token=tok_1')
			})
		);
		expect(sendMailMock.mock.calls[0]![0].text).toContain(
			'https://lair.example/zh-cn/unsubscribe?token=tok_1'
		);

		expect(discardMock).not.toHaveBeenCalled();
	});

	it('mails the stable opt-out token when the service issues one (F-05)', async () => {
		requestSubscriptionMock.mockResolvedValueOnce({
			kind: 'pending',
			token: 'tok_confirm',
			unsubscribeToken: 'tok_optout',
			send: true
		});
		await actions.default(event({ email: 'reader@example.com' }));
		const text = sendMailMock.mock.calls[0]![0].text as string;
		expect(text).toContain('https://lair.example/zh-cn/subscribe/confirm?token=tok_confirm');
		expect(text).toContain('https://lair.example/zh-cn/unsubscribe?token=tok_optout');
	});

	it('falls back to English for a locale outside the supported set', async () => {
		state.locale = 'de';
		requestSubscriptionMock.mockResolvedValueOnce({ kind: 'pending', token: 'tok_2' });
		await actions.default(event({ email: 'a@b.co' }));
		expect(requestSubscriptionMock).toHaveBeenCalledWith(expect.objectContaining({ lang: 'en' }));
		state.locale = 'zh-cn';
	});

	it('does not re-send while a pending link is still inside its cooldown', async () => {
		requestSubscriptionMock.mockResolvedValueOnce({
			kind: 'pending',
			token: 'tok_1',
			send: false
		});
		const result = await actions.default(event({ email: 'a@b.co' }));
		expect(result).toEqual({ success: true });
		expect(sendMailMock).not.toHaveBeenCalled();
	});

	it('does not send a mail for an already-subscribed address but keeps the same answer', async () => {
		requestSubscriptionMock.mockResolvedValueOnce({ kind: 'already-subscribed' });
		const result = await actions.default(event({ email: 'a@b.co' }));
		expect(result).toEqual({ success: true });
		expect(sendMailMock).not.toHaveBeenCalled();
	});

	it('restores a previously unsubscribed row when the mail fails', async () => {
		requestSubscriptionMock.mockResolvedValue({
			kind: 'pending',
			token: 'tok_new',
			send: true,
			previous: {
				status: 'unsubscribed',
				token: 'tok_old',
				tokenHash: null,
				lang: 'zh-cn',
				source: 'subscribe-page',
				consentVersion: '2026-10-v1',
				verifiedAt: new Date('2026-01-01T00:00:00Z'),
				unsubscribedAt: new Date('2026-02-01T00:00:00Z'),
				updatedAt: new Date('2026-02-01T00:00:00Z')
			}
		});
		sendMailMock.mockRejectedValue(new Error('SMTP down'));

		const result = await actions.default(event({ email: 'reader@example.com' }));
		if (!result || !('status' in result)) throw new Error('expected a failure result');
		expect(result.status).toBe(503);
		expect(restoreMock).toHaveBeenCalledWith(
			'tok_new',
			expect.objectContaining({ status: 'unsubscribed' })
		);
		expect(discardMock).not.toHaveBeenCalled();
	});

	it('surfaces a 503 when the confirmation mail cannot be sent', async () => {
		requestSubscriptionMock.mockResolvedValueOnce({ kind: 'pending', token: 'tok_1' });
		sendMailMock.mockRejectedValueOnce(new Error('smtp refused'));
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const result = (await actions.default(event({ email: 'a@b.co' }))) as {
			status: number;
			data: { message: string };
		};
		expect(result.status).toBe(503);
		expect(result.data.message).toBe('err-mail');
		expect(discardMock).toHaveBeenCalledWith('tok_1');
		spy.mockRestore();
	});

	it('keeps the pending row when the server accepted the mail before throwing', async () => {
		requestSubscriptionMock.mockResolvedValueOnce({ kind: 'pending', token: 'tok_2' });
		sendMailMock.mockRejectedValueOnce(
			Object.assign(new Error('connection reset after DATA'), { responseCode: 250 })
		);
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const result = (await actions.default(event({ email: 'a@b.co' }))) as { status: number };
		expect(result.status).toBe(503);
		// A 2xx responseCode means the MTA accepted the message; rolling the row
		// back would kill the link the reader is about to receive.
		expect(discardMock).not.toHaveBeenCalled();
		expect(restoreMock).not.toHaveBeenCalled();
		spy.mockRestore();
	});

	it('rolls the row back when the MTA rejects with a non-2xx responseCode', async () => {
		requestSubscriptionMock.mockResolvedValueOnce({ kind: 'pending', token: 'tok_3' });
		sendMailMock.mockRejectedValueOnce(
			Object.assign(new Error('550 mailbox unavailable'), { responseCode: 550 })
		);
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const result = (await actions.default(event({ email: 'a@b.co' }))) as { status: number };
		expect(result.status).toBe(503);
		expect(discardMock).toHaveBeenCalledWith('tok_3');
		spy.mockRestore();
	});
});

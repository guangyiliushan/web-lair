import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribePresenceStream } from './presence-channel';

/**
 * Hub contract: the stream is per content id, not per subscriber. The rail
 * and ContentPresence joining the same page must share one EventSource; the
 * connection closes only when the last subscriber leaves.
 */

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	readyState = 0;
	readonly url: string;
	#listeners = new Map<string, ((event: Event) => void)[]>();

	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}

	addEventListener(type: string, listener: (event: Event) => void) {
		const list = this.#listeners.get(type) ?? [];
		list.push(listener);
		this.#listeners.set(type, list);
	}

	close() {
		this.readyState = 2;
	}

	emit(type: string, data?: string) {
		const event = data === undefined ? new Event(type) : new MessageEvent(type, { data });
		for (const listener of this.#listeners.get(type) ?? []) listener(event);
	}
}

const SNAPSHOT = { content: { count: 2, hist: new Array<number>(20).fill(0) } };

describe('presence stream hub', () => {
	beforeEach(() => {
		FakeEventSource.instances = [];
		vi.stubGlobal('EventSource', FakeEventSource);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('opens one stream per content id and fans snapshots out to every subscriber', () => {
		const first: unknown[] = [];
		const second: unknown[] = [];
		const stopFirst = subscribePresenceStream('content-1', (payload) => first.push(payload));
		const stopSecond = subscribePresenceStream('content-1', (payload) => second.push(payload));

		expect(FakeEventSource.instances).toHaveLength(1);
		const source = FakeEventSource.instances[0];
		expect(source.url).toBe('/api/presence/stream?c=content-1');
		source.emit('snapshot', JSON.stringify(SNAPSHOT));
		expect(first).toEqual([SNAPSHOT]);
		expect(second).toEqual([SNAPSHOT]);

		stopFirst();
		stopSecond();
	});

	it('keeps the stream open until the last subscriber leaves', () => {
		const stopFirst = subscribePresenceStream('content-1', () => {});
		const stopSecond = subscribePresenceStream('content-1', () => {});
		const source = FakeEventSource.instances[0];

		stopFirst();
		expect(source.readyState).toBe(0);
		stopSecond();
		expect(source.readyState).toBe(2);
	});

	it('opens a fresh stream after everyone has left', () => {
		const stop = subscribePresenceStream('content-1', () => {});
		stop();
		expect(FakeEventSource.instances).toHaveLength(1);

		const stopAgain = subscribePresenceStream('content-1', () => {});
		expect(FakeEventSource.instances).toHaveLength(2);
		expect(FakeEventSource.instances[1].readyState).toBe(0);
		stopAgain();
	});

	it('keeps different content ids on separate streams', () => {
		const stopOne = subscribePresenceStream('content-1', () => {});
		const stopTwo = subscribePresenceStream('content-2', () => {});
		expect(FakeEventSource.instances.map((source) => source.url)).toEqual([
			'/api/presence/stream?c=content-1',
			'/api/presence/stream?c=content-2'
		]);
		stopOne();
		stopTwo();
	});
});

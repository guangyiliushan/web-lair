import { openPresenceStream } from './presence-client';

/**
 * Shared presence stream: one EventSource per content id per tab, fanned out
 * to every widget that needs the snapshot. ContentPresence and
 * ReaderProgressRail both subscribe here, so adding the rail never doubles
 * the connection count (HTTP/1.1 six-connection budget).
 *
 * The hub owns only the fan-out; visibility, retry/backoff and the watchdog
 * stay in `openPresenceStream`.
 */

export type PresenceListener = (payload: unknown) => void;

interface Channel {
	listeners: Set<PresenceListener>;
	stop: () => void;
}

const channels = new Map<string, Channel>();

/** Subscribe to a content's snapshot stream; returns the unsubscribe handle. */
export function subscribePresenceStream(contentId: string, listener: PresenceListener): () => void {
	let channel = channels.get(contentId);
	if (!channel) {
		const listeners = new Set<PresenceListener>();
		const stop = openPresenceStream({
			url: `/api/presence/stream?c=${encodeURIComponent(contentId)}`,
			onSnapshot: (payload) => {
				for (const current of listeners) current(payload);
			}
		});
		channel = { listeners, stop };
		channels.set(contentId, channel);
	}
	channel.listeners.add(listener);

	return () => {
		const current = channels.get(contentId);
		if (!current) return;
		current.listeners.delete(listener);
		if (current.listeners.size === 0) {
			current.stop();
			channels.delete(contentId);
		}
	};
}

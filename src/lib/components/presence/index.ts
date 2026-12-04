/**
 * Presence components: `PresenceHeartbeat`
 * mounts once in the (site) layout and renders nothing; `ContentPresence` is
 * the reader widget on posts/notes detail pages (badge + density strip).
 * `ReaderProgressRail` is intentionally not re-exported here: the article
 * pages import it lazily so mobile never downloads the rail.
 */
export { default as ContentPresence } from './content-presence.svelte';
export { default as PresenceHeartbeat } from './presence-heartbeat.svelte';
export { openPresenceStream } from './presence-client';
export { subscribePresenceStream } from './presence-channel';

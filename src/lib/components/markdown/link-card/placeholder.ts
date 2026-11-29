/**
 * Shared class names for the auto-promoted link card (bare URL on its own line).
 *
 * `LINK_CARD_PLACEHOLDER_CLASS` is what the markdown pipeline emits on the
 * anchor; `LINK_CARD_MOUNT_CLASS` is put on the host element that replaces it
 * once the client mounts the card component. The enhancers (link magnet,
 * content lightbox) exclude the mount class so card internals never pick up
 * inline-link treatment.
 */
export const LINK_CARD_PLACEHOLDER_CLASS = 'md-link-card';

export const LINK_CARD_MOUNT_CLASS = 'link-card-mount';

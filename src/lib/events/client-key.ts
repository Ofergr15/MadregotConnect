import { createHash } from 'node:crypto';

/**
 * A retry-safe event create without a new column (staff bug 28): the app's own key, together with who is creating,
 * becomes the event's UUID primary key. A second POST with the same key hits the primary key and is refused by the
 * database itself, so a timeout + retry, or a double tap, is one event and one push.
 *
 * The creator is part of the hash: nobody can land on, or read back, another person's event by guessing a key.
 */
export function isClientKey(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(v);
}

export function eventIdForClientKey(creatorId: string, key: string): string {
  const h = createHash('sha256').update(`madregot:event:${creatorId}:${key}`).digest('hex');
  // Version 8 (custom) and the RFC variant bits, so it is a well-formed UUID wherever one is checked.
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

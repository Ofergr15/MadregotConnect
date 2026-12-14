import { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { noteSwallowed } from '@/lib/errors/swallowed';

/**
 * No double push (d0112, notifications module): one (kind, object, recipient) is sent once per window.
 *
 * The key is written on the recipient's inbox row (`scheduled_notifications.dedup_key`, migration 400) by
 * the same insert that records the notification, so the evidence and the notification can't disagree.
 * Before sending, lib/notifications/send.ts reads which of its keys already have a row newer than the
 * window and drops those recipients.
 *
 * Only a send that names its object (`objectId`) is deduplicated — every existing sender passes none and
 * behaves exactly as before. A push-only send writes no row, so it has nothing to dedup against; the
 * sender says so in its result (`dedupUnrecorded`).
 */

/** The default window: a retried request, a double tap, a cron overlap. */
export const DEFAULT_DEDUP_WINDOW_MS = 15 * 60 * 1000;

/** Per-kind windows where a longer one is the rule (a share is announced once a day per recipient). */
export const DEDUP_WINDOW_BY_KIND: Readonly<Record<string, number>> = {
  workout_share: 24 * 60 * 60 * 1000,
  workout_share_response: 24 * 60 * 60 * 1000,
};

export function dedupWindowFor(kind: string, override?: number): number {
  if (typeof override === 'number' && override > 0) return override;
  return DEDUP_WINDOW_BY_KIND[kind] ?? DEFAULT_DEDUP_WINDOW_MS;
}

/** `${kind}:${objectId}:${recipient}`; null when there is no object to key on. */
export function dedupKey(kind: string, objectId: string | null | undefined, recipientId: string): string | null {
  const o = typeof objectId === 'string' ? objectId.trim() : '';
  if (!o || !kind || !recipientId) return null;
  return `${kind}:${o}:${recipientId}`;
}

/**
 * The keys (of `keys`) that already have a row created at or after `sinceIso`. Fails OPEN — a missing
 * column (400 not applied) or any read error answers "none sent", because a duplicate push is a far
 * smaller harm than a lost one.
 */
export async function alreadySentKeys(keys: string[], sinceIso: string): Promise<Set<string>> {
  const out = new Set<string>();
  const list = [...new Set(keys.filter(Boolean))];
  if (list.length === 0) return out;
  try {
    const { data, error } = await createServerClient()
      .from('scheduled_notifications')
      .select('dedup_key')
      .in('dedup_key', list)
      .gte('created_at', sinceIso);
    if (error) {
      if (!isMissingColumn(error)) noteSwallowed('notifications.dedup', error);
      return out;
    }
    for (const r of (data || []) as Array<{ dedup_key: string | null }>) if (r.dedup_key) out.add(r.dedup_key);
  } catch (err) {
    noteSwallowed('notifications.dedup', err);
  }
  return out;
}

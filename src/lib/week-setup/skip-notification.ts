import { apiHeaders } from '@/lib/api';

/**
 * "Not this week" for a repeating notification. True only when the answer says `skipped: true`: a server that does not
 * know `skip_week` answers 200 to this body too, and the notification still goes out.
 */
export async function skipNotificationWeek(id: string | undefined, week: string): Promise<boolean> {
  const res = await fetch('/api/notifications', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ id, skip_week: week }) }).catch(() => null);
  const out = (await res?.json().catch(() => null)) as { skipped?: unknown } | null | undefined;
  return !!res?.ok && out?.skipped === true;
}

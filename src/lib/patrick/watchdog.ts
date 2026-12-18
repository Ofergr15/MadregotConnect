import { createServerClient } from '@/lib/supabase/server';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';

// The Mac worker can't report its own death, so the server watches it: cron/tick asks
// how old the newest Patrick snapshot is. Past OFFLINE_MS the owner gets ONE push for the
// outage ("פטריק לא מחובר מ-HH:MM"), and one more when snapshots come back. The outage
// is remembered in app_settings so a 5-minute tick never repeats it.

export const OFFLINE_MS = 5 * 60_000;
export const ALERT_KEY = 'patrick_worker_alert';

export type AlertState = { down: string | null }; // ISO of the last snapshot before the outage
export type Decision = { send: 'down' | 'up' | null; next: AlertState };

/** Pure: what to do on this tick. No snapshot ever = nothing to watch yet. */
export function decide(lastTs: string | null, state: AlertState, nowMs: number): Decision {
  if (!lastTs) return { send: null, next: state };
  const age = nowMs - Date.parse(lastTs);
  if (age > OFFLINE_MS) return state.down ? { send: null, next: state } : { send: 'down', next: { down: lastTs } };
  return state.down ? { send: 'up', next: { down: null } } : { send: null, next: state };
}

export const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });

export function alertText(send: 'down' | 'up', since: string, locale: string) {
  if (send === 'down') return locale === 'en' ? `Patrick offline since ${hhmm(since)}` : `פטריק לא מחובר מ-${hhmm(since)}`;
  return locale === 'en' ? 'Patrick is back' : 'פטריק חזר לפעול';
}

type Db = ReturnType<typeof createServerClient>;

export async function runPatrickWatchdog(db: Db, now: Date): Promise<'down' | 'up' | null> {
  const { data: snap, error } = await db.from('patrick_snapshots').select('ts').order('ts', { ascending: false }).limit(1).maybeSingle();
  if (error) return null; // table missing (450 unpasted) or unreadable: stay quiet, never guess an outage
  const { data: row } = await db.from('app_settings').select('value').eq('key', ALERT_KEY).maybeSingle();
  let state: AlertState = { down: null };
  try { if (row?.value) state = { down: (JSON.parse(String(row.value)) as AlertState).down ?? null }; } catch {}
  const d = decide((snap as { ts?: string } | null)?.ts ?? null, state, now.getTime());
  if (!d.send) return null;
  // Write the state first: a failed push must not turn into a push every 5 minutes.
  const { error: wErr } = await db.from('app_settings').upsert({ key: ALERT_KEY, value: JSON.stringify(d.next) }, { onConflict: 'key' });
  if (wErr) return null;
  await pushOwnerText(db, d.send, d.send === 'down' ? d.next.down! : state.down!);
  return d.send;
}

/** Owner only (the super-user athlete's own devices). Fixed text, no queue content. Never throws. */
async function pushOwnerText(db: Db, send: 'down' | 'up', since: string) {
  await pushToOwner(db, 'patrick.watchdog', (locale: string) => ({
    kind: 'patrick', title: locale === 'en' ? 'Patrick' : 'פטריק', body: alertText(send, since, locale),
    url: '/patrick', tag: `patrick-worker-${send}`,
  }));
}

/**
 * The one way the server pushes to the OWNER alone (the super-user athlete's own devices) —
 * the Patrick watchdog and the Sentry alert hook (Q-108). Nobody else can be targeted through
 * it: the recipient is resolved here from SUPER_USER_EMAIL, never passed in. Never throws.
 *
 * `native-first`: one phone can hold both the native app and the PWA, and each shows its own
 * copy. Only the native devices are sent to; the web subscriptions get it when there are none,
 * or when no native device took it (a deleted app must not silence the owner).
 */
export async function pushToOwner(
  db: Db,
  where: string,
  push: (locale: string) => { kind: string; title: string; body: string; url: string; tag: string },
  quietHours: 'respect' | 'exempt' = 'respect',
  platforms: 'all' | 'native-first' = 'all',
): Promise<boolean> {
  try {
    const { data } = await db.from('athletes').select('id').eq('email', SUPER_USER_EMAIL).maybeSingle();
    const ownerId = (data as { id?: string } | null)?.id;
    if (!ownerId) return false;
    const { subscriptionsForAthletes } = await import('@/lib/push');
    const { sendNotification } = await import('@/lib/notifications/send');
    const devices = await subscriptionsForAthletes([ownerId]);
    const sendTo = (list: typeof devices) =>
      sendNotification('patrick', { devices: list }, { push, skipEmptyPush: true, quietHours });
    const native = platforms === 'native-first' ? devices.filter((d) => d.apns_token) : [];
    if (native.length === 0) await sendTo(devices);
    else if ((await sendTo(native)).sent === 0) await sendTo(devices.filter((d) => !d.apns_token));
    return true;
  } catch (err) {
    noteSwallowed(where, err);
    return false;
  }
}

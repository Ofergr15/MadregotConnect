import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { CLUB_ACCOUNT_ROLE } from '@/lib/notifications/prefs';
import { notifyAthlete } from '@/lib/push';
import { addDaysToDateStr, getPlanWeekStart, israelToday } from '@/lib/utils';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { appleCandidates } from './index';
import { missingForAthletes, type MissingReason } from './missing';

// The one evening reminder (mockup watch-send-next, A2): at 20:00 — the hour tomorrow's
// session card appears on the feed — every runner whose session for TOMORROW was sent to
// their watch and is not on it, for a reason they can fix (Garmin disconnected / the link
// expired), gets one push. One per runner per night, however many sessions are missing.
// It replaces the immediate "your watch is disconnected" push the planner and the one-day
// send used to fire on every failed delivery. The tick (api/cron/tick) owns the once-a-night
// ledger; this only decides who and sends. A read that failed throws before the first push, so the
// tick logs it and tries again in five minutes, and nobody is told twice.
// Somebody who never had Garmin has nothing to reconnect: they would hear "Garmin is not connected" before every session.

export const EVENING_KIND = 'watch_evening';

export function eveningCopy(locale: NotificationLocale, reason: MissingReason): { title: string; body: string } {
  if (locale === 'en') {
    return {
      title: "Tomorrow's session isn't on your watch yet",
      body: reason === 'disconnected'
        ? 'Garmin is not connected. Tap to connect, and the session goes to your watch by itself.'
        : 'Your Garmin link expired. Tap to reconnect, and the session goes to your watch by itself.',
    };
  }
  return {
    title: 'האימון של מחר עוד לא בשעון שלך',
    body: reason === 'disconnected'
      ? 'גרמין לא מחובר. נגיעה כדי להתחבר, והאימון יגיע לשעון לבד.'
      : 'החיבור לגרמין פג. נגיעה כדי להתחבר, והאימון יגיע לשעון לבד.',
  };
}

/**
 * Of these runners, all without Garmin now: who had it once. Either stamp of a connection (a disconnect keeps both), or a
 * workout that reached their Garmin. Throws when not read.
 */
async function hadGarmin(db: ReturnType<typeof createServerClient>, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const had = new Set<string>();
  for (let i = 0; i < ids.length; i += 50) { // the ids go into the address of the read
    const { data, error } = await db.from('athletes').select('id, garmin_authed_at, garmin_connected_at').in('id', ids.slice(i, i + 50));
    if (error) throw new Error('who had Garmin could not be read');
    for (const a of (data || []) as Array<{ id: string; garmin_authed_at?: string | null; garmin_connected_at?: string | null }>) {
      if (a.garmin_authed_at || a.garmin_connected_at) had.add(a.id);
    }
  }
  const rest = ids.filter((id) => !had.has(id));
  for (let i = 0; i < rest.length; i += 10) {
    await Promise.all(rest.slice(i, i + 10).map(async (id) => {
      const { data: row, error: rowError } = await db.from('workout_deliveries').select('id')
        .eq('athlete_id', id).eq('status', 'success').not('garmin_workout_id', 'is', null).limit(1);
      if (rowError) throw new Error('who had Garmin could not be read');
      if (row?.length) had.add(id);
    }));
  }
  return had;
}

export async function sendEveningWatchReminders(
  supabase: ReturnType<typeof createServerClient>,
  now: Date = new Date(),
  /** Asked once, after every read and right before the first push. false = another run has this evening, or it could not be saved: nobody is told. */
  claim?: () => Promise<boolean>,
): Promise<number | null> {
  const tomorrow = addDaysToDateStr(israelToday(now), 1);
  const weekStart = getPlanWeekStart(new Date(`${tomorrow}T12:00:00`));
  const { data, error } = await supabase.from('athletes').select('id, name, garmin_auth:has_garmin, is_academy, group_id')
    .eq('coach_id', COACH_ID).eq('status', 'active')
    .or(`role.is.null,role.neq.${CLUB_ACCOUNT_ROLE}`);
  if (error) throw new Error('the runners could not be read');
  const athletes = (data || []) as Array<{ id: string; name: string; garmin_auth?: unknown; is_academy?: boolean | null; group_id?: string | null }>;
  // Apple has its own queue on the phone; only Garmin runners are judged here.
  const apple = await appleCandidates(supabase, athletes as never, { orThrow: true });
  const garminSide = athletes.filter((a) => !apple.has(a.id));
  // "Tomorrow" is judged as of tomorrow: a session already run today is not missing.
  const missing = await missingForAthletes(garminSide, weekStart, tomorrow, supabase, { orThrow: true });
  const due = garminSide.flatMap((a) => {
    const m = missing.get(a.id);
    return m?.fixable && m.reason && m.missing.includes(tomorrow) ? [{ id: a.id, reason: m.reason }] : [];
  });
  const had = await hadGarmin(supabase, due.filter((a) => a.reason === 'disconnected').map((a) => a.id));
  if (claim && !(await claim())) return null;
  let sent = 0;
  for (const { id, reason } of due) {
    if (reason === 'disconnected' && !had.has(id)) continue;
    try {
      await notifyAthlete({
        athleteId: id,
        kind: EVENING_KIND,
        copy: (locale) => eveningCopy(locale, reason),
        url: '/dashboard/profile?tab=datasource',
        tag: `${EVENING_KIND}-${id}-${tomorrow}`,
        category: 'workouts',
      });
      sent++;
    } catch {
      // one runner's push never stops the others
    }
  }
  return sent;
}

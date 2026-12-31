import { isRunType } from '@/lib/activities/sport';
import { monitorCron } from '@/lib/sentry/cron';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { subscriptionsForAthletes } from '@/lib/push';
import { withSendName } from '@/lib/notifications/send-approval';
import { legacyPush } from '@/lib/notifications/legacy-transport';
import { sendNotification } from '@/lib/notifications/send';
import { unifiedSendersOn } from '@/lib/notifications/unified-flag';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { workoutDetectedCopy } from '@/lib/notifications/copy';
import { israelNow, israelToday, getPlanWeekStart } from '@/lib/utils';
import { feedItemOfRun, postWorkoutPromptUrl } from '@/lib/post-workout';
import { cronPaused } from '@/lib/cron-pause';
import { cronAuthDenied } from '@/lib/cron/auth';
import { tickLedger, WORKOUT_WATCH_ROWS } from '@/lib/cron/tick-ledger';
import { startCronRun } from '@/lib/observability/cron-run';
import { requestIdOf } from '@/lib/observability/request-id';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Early-morning workout detection. On team-workout days, from ~06:30 Israel
// through the morning, watch for NEW activities (fetched by /api/cron/sync every
// 5 minutes) and, the moment one lands, push the athlete a teaser: "new workout detected — analyzing, more
// info soon." Fires AT MOST ONCE per activity via the scheduled_notifications
// ledger. Safe to ping every ~5-15 min (idempotent + window-gated).
//
// Secured with CRON_SECRET like the other crons.

// Hebrew label per run sub-type, so the "new workout detected" teaser can name
// the actual activity instead of a generic "workout". Anything outside this map
// (shouldn't happen — isRunType already filters upstream) falls back to 'ריצה'.
// Morning window (Israel): start at 06:30, keep watching until 12:00 so late
// risers / long runs are still caught. Outside it, do nothing.
const START_HOUR = 6;
const START_MIN = 30;
const END_HOUR = 12;

async function run(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const denied = cronAuthDenied(request);
  if (denied) return denied;

  const supabase = createServerClient();
  const now = new Date();
  const { weekday, hour, minute } = israelNow(now);

  // Non-production dry-run hook: ?dry=1 opens the gates and sends to NO devices,
  // so the detection + ledger path can be verified without pushing real athletes.
  const url = new URL(request.url);
  const dryRun = url.searchParams.get('dry') === '1' && process.env.NODE_ENV !== 'production';

  // Gate 1: team-workout day? (reminder_config.teamDays, 0=Sun..6=Sat)
  const { data: cfgRow } = await supabase.from('app_settings').select('value').eq('key', 'reminder_config').maybeSingle();
  let teamDays: number[] = [2, 5];
  try { const cfg = JSON.parse(cfgRow?.value || ''); if (Array.isArray(cfg?.teamDays)) teamDays = cfg.teamDays; } catch { /* default */ }
  if (!dryRun && !teamDays.includes(weekday)) {
    return NextResponse.json({ ok: true, skipped: 'not a team day', israel: { weekday, hour, minute } });
  }

  // Gate 2: inside the morning window?
  const beforeStart = hour < START_HOUR || (hour === START_HOUR && minute < START_MIN);
  if (!dryRun && (beforeStart || hour >= END_HOUR)) {
    return NextResponse.json({ ok: true, skipped: 'outside morning window', israel: { weekday, hour, minute } });
  }

  // 1) Pull fresh Garmin activities now (suppress the sync's own feedback nudge —
  //    we send the morning teaser instead). Reuse the existing sync handler.
  //    Skipped in dry-run so a test never triggers a live Garmin fetch.
  //    Per provider (lib/watch/pull.ts): Garmin is pulled here; Apple runs are
  //    uploaded by the athlete's phone and are already in the table below.
  //
  // NOT pulled here any more. The full Garmin sync for every athlete takes longer
  // than this route's 60 s, so on a team day every run timed out before step 2
  // (22 of 32 on 2026-10-13, 504 every quarter hour from 06:00) and the morning
  // "new workout detected" push never went out. It was here because "the daily
  // sync runs at ~06:00" — no longer true: /api/cron/sync walks every athlete
  // every 5 minutes from 05:00 (300 s budget), so a run lands in the table within
  // minutes and this route only has to notice it.
  const synced: unknown = dryRun ? null : 'cron/sync';

  // 2) At most once per activity: the tick's ledger, under this route's own kind (lib/cron/tick-ledger.ts).
  const cron = startCronRun('workout-watch', requestIdOf(request));
  const { already, markFired, sendOnce } = tickLedger(supabase, cron.fail, WORKOUT_WATCH_ROWS);

  // 3) Find TODAY's run activities (Israel local date) that haven't been teased.
  //    start_time is a TIMESTAMPTZ storing Garmin's local wall-clock; scope to a
  //    generous UTC window around today, then confirm the local date.
  const weekStart = getPlanWeekStart(now); // for context only
  // `israelToday`, not `toISOString()`: the comment above promises the Israel local
  // date and the filter below compares against `start_time`, which holds the watch's
  // local wall clock. A UTC date is the same thing only between 00:00 UTC and
  // midnight local — so any run in the first two or three hours of an Israeli day
  // was tested against YESTERDAY's date, matched nothing, and never got its teaser,
  // while the previous local day's runs were re-teased.
  const todayStr = israelToday(now);
  const lowerUTC = new Date(now.getTime() - 18 * 3600_000).toISOString(); // ~today morning back-margin
  const { data: acts } = await supabase
    .from('athlete_activities')
    .select('id, garmin_activity_id, athlete_id, activity_type, start_time, activity_name, distance')
    .gte('start_time', lowerUTC)
    .order('start_time', { ascending: false });

  const todaysRuns = ((acts || []) as Array<{ id: string; garmin_activity_id: number; athlete_id: string; activity_type: string | null; start_time: string; activity_name: string | null; distance: number | null }>)
    .filter(a => isRunType(a.activity_type) && (a.start_time || '').split('T')[0] === todayStr);

  // A quality day can land as several separate Garmin activities (warmup,
  // the actual interval/tempo set, cooldown) — teasing every one of them
  // separately would nag the athlete 2-3x for what's really one session. Only
  // the longest-by-distance activity per athlete per day gets the teaser;
  // the rest are silently skipped (not marked in the ledger — harmless to
  // re-check next tick, and lets a still-longer segment recorded later today
  // take over as "main" before anything's actually fired).
  const mainActivityIdByAthlete = new Map<string, number>();
  const mainDistanceByAthlete = new Map<string, number>();
  for (const a of todaysRuns) {
    const bestSoFar = mainDistanceByAthlete.get(a.athlete_id) ?? -1;
    if ((a.distance ?? 0) > bestSoFar) {
      mainActivityIdByAthlete.set(a.athlete_id, a.garmin_activity_id);
      mainDistanceByAthlete.set(a.athlete_id, a.distance ?? 0);
    }
  }

  const fired: string[] = [];
  for (const a of todaysRuns) {
    if (mainActivityIdByAthlete.get(a.athlete_id) !== a.garmin_activity_id) continue;
    const tag = `newActivity:${a.garmin_activity_id}`;
    // Each run on its own: one that fails waits for the next pass and stops nobody else's.
    try {
      if ((await already(tag)) !== false) continue;

      // Not read is not "no phone": unmarked, the next pass asks again.
      const subs = dryRun ? [] : await subscriptionsForAthletes([a.athlete_id], { orThrow: true });
      let sent: number | null = 0;
      if (subs.length > 0) {
        // Concrete detail already in scope: the detected sub-type + local start
        // time (start_time stores Garmin's own wall-clock, same read as todayStr
        // above — no timezone math needed).
        const timeStr = (a.start_time || '').split('T')[1]?.slice(0, 5) || '';
        // The run itself. This push asks nothing, so not the feedback link: apps before 24.12.2026 ignore its `run=`
        // and open the week, while this one has opened the run in every app since 22.11.2026 (as activity_synced does).
        // A run that link can't open (out of the feed, no distance, a failed read) keeps the feedback link.
        const url = (await feedItemOfRun(supabase, a))
          ? `/feed?activity=${encodeURIComponent(a.id)}`
          : postWorkoutPromptUrl(a.garmin_activity_id, a.id);
        const push = (locale: NotificationLocale) => ({
          ...workoutDetectedCopy(locale, { activityType: a.activity_type, timeStr }),
          url,
          tag: `workout-detected-${a.garmin_activity_id}`,
          category: 'workouts' as const,
          // Judged by quiet hours as the runner's own post-run prompt (breaks through, see
          // lib/notifications/quiet-hours); without it the 06:30-07:00 ticks dropped it.
          quietKind: 'workout_detected',
        });
        // notif_unified_senders (d0112). The dry run never gets here (no devices), as before.
        const unified = await unifiedSendersOn();
        sent = await sendOnce(tag, async (started) => (unified
          ? await sendNotification('workout_detected', { devices: subs }, { push, onStart: started })
          : await withSendName('workout_detected', () => legacyPush.localized(subs, push, started))).sent);
        if (sent === null) continue; // another pass has it, or it could not be saved
      } else if (!dryRun) {
        // Marked even when there were no subscriptions, so we never re-scan it.
        // In dry-run, don't write the ledger (keep the test repeatable / non-mutating).
        await markFired(tag, 0);
      }
      fired.push(`${a.garmin_activity_id} → ${sent}${dryRun ? ' (dry)' : ''}`);
    } catch (err) {
      cron.fail(`workout detected: ${a.garmin_activity_id}`, err);
    }
  }

  return NextResponse.json({ ok: true, israel: { weekday, hour, minute }, weekStart, synced, fired, errors: cron.finish({ fired: fired.length }) });
}

export const GET = monitorCron('/api/cron/workout-watch', run);
export const POST = monitorCron('/api/cron/workout-watch', run);

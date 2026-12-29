import type { SupabaseClient } from '@supabase/supabase-js';
import { createTranslator } from 'next-intl';
import he from '../../../messages/he.json';
import en from '../../../messages/en.json';
import { COACH_ID, isStaffRole } from '@/lib/constants';
import { activityLocalDateStr, activityLocalMinutes, israelNow, israelToday, planWeekStartOf } from '@/lib/utils';
import { isKindMuted } from '@/lib/notifications/prefs';
import { localeFromPrefs, type NotificationLocale } from '@/lib/notifications/locale';
import { notifyAthlete, subscriptionsForAthletes } from '@/lib/push';
import { fetchNight } from '@/lib/wellness/sweep';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { TRAINEE_V2_FOR_ALL } from '@/lib/trainee/flag';
import { splitGivenPlans, weeksNotRead } from '@/lib/plans/given-plan';
import { isManualPlan } from '@/lib/plans/scope-server';
import { noClubWeekFor } from '@/lib/plans/club-week';
import { planOutsideFrom } from '@/lib/watch/monitor-only';
import { readPackHistory } from '@/lib/groups/pack-history';
import { youthAthleteIds } from '@/lib/youth/world';
import { loadShownPacks } from './book-server';
import { dayCards, watchDates, watchKeys, type SentRow } from './day-cards';
import { secondWorkouts } from './same-day';
import { isRunType, shiftDate } from './load';
import { hasActivityLoadsTable, loadDailyRows, loadTestsFor, readAll } from './load-server';
import { normalRange, rhrVerdict, sleepVerdict, RANGE_DAYS, type WellnessNight } from './normal-range';
import { academyBoardUrl } from './deep-links';
import { todayForm } from './trainee-today';
import {
  decideMorningReminder, isDue, isolateLtr, isolateNumbers, readReminderPref, reminderCopy, reminderLedgerUrl, targetDateFor,
  type ReminderBody, type ReminderForm, type ReminderLines, type SkipReason,
} from './morning-reminder';
import { clubOlderSentOf } from '@/lib/watch/older-version';
import { notPackSend } from '@/lib/watch/pack-row';
import { mayBeOf } from '@/lib/watch/session-day';
import { errorCode } from '@/lib/errors/swallowed';
import { withTimeout } from '@/lib/with-timeout';
import { tickLedger } from '@/lib/cron/tick-ledger';

/** All the time there is, for everyone together, to read what of the club's week was edited after it was sent. */
const OLDER_READ_MS = 5_000;

type Db = SupabaseClient<any, any, any>;

/**
 * The morning reminder, sent (trainee-experience-v2 screen 9). The rules are all in
 * `./morning-reminder`; this is the reads and writes around them, called from the 5-minute
 * cron tick next to the test reminders, in the same posture: **every error is swallowed and
 * logged** — a reminder that does not go out is a quiet morning, a tick that throws costs
 * every other job on it.
 *
 * Most ticks nobody is due, and they cost one read (the academy's prefs). For the few who
 * are, one parallel round reads what the decision needs: their own plan rows (`pickPlan`,
 * never another trainee's), what is on the watch, the ledger, today's runs, the nights and
 * the loads. A night the 05:40 UTC wellness sweep has not reached yet is fetched from Garmin
 * for that trainee only — at most MAX_NIGHT_FETCHES a tick, 3 s each — and on any failure
 * the third line is simply left out.
 */

export const LEDGER_KIND = 'academy_morning_ledger';
export const MAX_NIGHT_FETCHES = 10;
export const NIGHT_TIMEOUT_MS = 3000;

const ATHLETE_COLS = 'id, name, role, group_id, notification_prefs';

export interface MorningReminderResult {
  due: number;
  sent: number;
  skipped: Partial<Record<SkipReason, number>>;
}

const MESSAGES: Record<NotificationLocale, unknown> = { he, en };

/** The push copy in one language: next-intl's ICU, `<m>` as a Unicode isolate. */
export function renderReminder(lines: ReminderLines, locale: NotificationLocale): { title: string; body: string } {
  const t = createTranslator({ locale, messages: MESSAGES[locale] as any });
  return reminderCopy(lines, (key, params) => t.markup(key as any, {
    ...params,
    ...(typeof params.title === 'string' ? { title: isolateNumbers(params.title) } : {}),
    ...(typeof params.second === 'string' ? { second: isolateNumbers(params.second) } : {}),
    m: (c: string) => isolateLtr(c),
  } as any));
}

/** The advice names this morning's pulse or last night's sleep (morning-reminder.ts adviceLine). */
export const saysBody = (lines: ReminderLines) => /\.advice\.(rhr|sleep)/.test(lines.advice?.key ?? '');
/** The same reminder for a locked phone, behind push_neutral_text: that there is a note, not what it is. */
export const withoutBody = (lines: ReminderLines): ReminderLines => ({ ...lines, advice: { key: 'trainee.reminder.advice.inNotifications', params: {} } });

/** A coach's plan push this recent is "today's": the reminder folds into it. */
export const PLAN_PUSH_MERGE_MS = 24 * 3600 * 1000;

/**
 * The reminder's notification tag (spec §3.7: "deduplicated against the existing day-send
 * push … the reminder merges into it"). When the coach's own "sent to your watch" push for
 * this workout went out in the last day, the reminder takes ITS tag (push-week.ts:
 * `plan-push-<planId | week>`), so the phone replaces that notification with this one —
 * which says the same and more — instead of showing two. Otherwise its own per-day tag.
 */
export function reminderTag(input: {
  athleteId: string;
  workoutDate: string;
  coachPushed: boolean;
  delivery: { plan_id?: string | null } | null;
}): string {
  if (input.coachPushed && input.delivery) {
    return `plan-push-${input.delivery.plan_id || planWeekStartOf(input.workoutDate)}`;
  }
  return `academy-day-${input.athleteId}-${input.workoutDate}`;
}

/**
 * Did a run start on `today` at or before `nowMin` (Israel minutes)? Compared in the
 * wall-clock frame: start_time is the watch's local time stored as if it were UTC, so its
 * UTC parts ARE the Israel clock — set against the real instant, a 05:30 run would read as
 * 08:30 and a 06:00 reminder would still tell the trainee what to run.
 */
export function ranBefore(startTime: string, today: string, nowMin: number): boolean {
  return activityLocalDateStr(startTime) === today && activityLocalMinutes(startTime) <= nowMin;
}

export async function dispatchMorningReminders(db: Db, nowIso: string = new Date().toISOString()): Promise<MorningReminderResult> {
  const result: MorningReminderResult = { due: 0, sent: 0, skipped: {} };
  const skip = (reason: SkipReason) => { result.skipped[reason] = (result.skipped[reason] ?? 0) + 1; };
  try {
    const now = new Date(nowIso);
    const today = israelToday(now);
    const { hour, minute } = israelNow(now);
    const nowMin = hour * 60 + minute;

    const { data: people, error } = await db
      .from('athletes')
      .select(ATHLETE_COLS)
      .eq('is_academy', true)
      .eq('status', 'active');
    if (error) {
      console.error('[morning-reminder] academy read failed:', errorCode(error));
      return result;
    }

    // ── Who is due this tick (no reads beyond the one above) ──
    let due: Array<{ id: string; groupId: string | null; prefs: unknown; target: string }> = [];
    for (const p of (people || []) as any[]) {
      const pref = readReminderPref(p.notification_prefs, TRAINEE_V2_FOR_ALL);
      if (!pref.enabled) { skip('disabled'); continue; }
      if (!isDue(nowMin, pref.time)) continue;
      if (isKindMuted('academy_morning', p.notification_prefs, isStaffRole(p.role), p.role)) { skip('muted'); continue; }
      due.push({ id: String(p.id), groupId: p.group_id ?? null, prefs: p.notification_prefs, target: targetDateFor(pref.time, today) });
    }
    result.due = due.length;
    if (!due.length) return result;

    // The ledger first: in the later ticks of the window most have had theirs, and nothing more is read for them.
    const ledgerRes = await db.from('scheduled_notifications').select('url').eq('kind', LEDGER_KIND).in('url', due.map(d => reminderLedgerUrl(d.id, d.target)));
    const notSent = (error: { message: string }) => {
      console.error('[morning-reminder] nothing sent, the ledger, the deliveries or the personal weeks were not read:', errorCode(error));
      result.skipped.unread = due.length;
      return result;
    };
    if (ledgerRes.error) return notSent(ledgerRes.error);
    const sentAlready = new Set((ledgerRes.data || []).map((r: { url: unknown }) => String(r.url)));
    due = due.filter((d) => {
      const left = !sentAlready.has(reminderLedgerUrl(d.id, d.target));
      if (!left) skip('sent');
      return left;
    });
    if (!due.length) return result;

    const ids = due.map(d => d.id);
    const targets = [...new Set(due.map(d => d.target))];
    const weekStarts = [...new Set(targets.map(d => planWeekStartOf(d)))].sort();

    const [groupPlans, ownPlans, packs, deliveriesRes, planPushRes, actsRes, nightsRes, testsBy, loads] = await Promise.all([
      db.from('weekly_plans').select('id, week_start_date, parsed_workouts, status, athlete_id, created_at')
        .eq('coach_id', COACH_ID).is('athlete_id', null).in('week_start_date', weekStarts),
      db.from('weekly_plans').select('id, week_start_date, parsed_workouts, status, athlete_id, created_at')
        .eq('coach_id', COACH_ID).in('athlete_id', ids).in('week_start_date', weekStarts),
      // Not clear or not read: a club day is still announced, without a pace.
      loadShownPacks(db as never),
      // Of the whole week, as on their home, for the workout of that day may have been moved to another one (day-cards.ts
      // plannedDate); but only what may be of that day, and what arrived: each row holds a whole workout. Paged.
      readAll<SentRow & { athlete_id: string }>((from, to) => db.from('workout_deliveries').select('athlete_id, workout_date, status, plan_id, workout_key, workout_data').in('athlete_id', ids)
        .eq('status', 'success').or(mayBeOf(targets)).gte('workout_date', weekStarts[0]).lte('workout_date', shiftDate(weekStarts[weekStarts.length - 1], 6)).order('id').range(from, to)),
      // The coach's own "sent to your watch" push (push-week.ts, kind plan_pushed) of the
      // last day: the reminder then takes its tag, so the phone shows ONE notification.
      db.from('scheduled_notifications').select('audience_id, last_sent_at').eq('kind', 'plan_pushed').in('audience_id', ids)
        .gte('last_sent_at', new Date(now.getTime() - PLAN_PUSH_MERGE_MS).toISOString()),
      db.from('athlete_activities').select('athlete_id, start_time, activity_type')
        .in('athlete_id', ids).gte('start_time', `${shiftDate(today, -1)}T00:00:00Z`),
      // Paged: 30 nights of everybody due at one time pass PostgREST's 1,000 rows at 33 people.
      readAll<any>((from, to) => db.from('athlete_wellness').select('athlete_id, date, sleep_seconds, resting_hr')
        .in('athlete_id', ids).gte('date', shiftDate(today, -RANGE_DAYS)).lte('date', today)
        .order('date', { ascending: true }).order('athlete_id', { ascending: true }).range(from, to)),
      loadTestsFor(db, ids),
      // Form only adds the optional "רעננות טובה" line: read from the stored loads, never
      // the in-memory pricing (100 days of laps for everyone due at 06:00 is not a tick's job).
      hasActivityLoadsTable(db).then(ok => (ok ? loadDailyRows(db, ids, shiftDate(today, -400), { today }) : { rows: [], stored: false })),
    ]);

    // Without the ledger (above) a reminder already sent would go again, without the deliveries it would say "not on the watch"
    // to someone who has it, and without the personal weeks it would announce the club's workout: nobody is sent to, and
    // the next tick of the 30-minute window tries again. A database without `athlete_id` has no personal weeks. An
    // unread club week needs no guard: it is "no plan", which writes nothing, so the next tick tries that again too.
    const unread = (deliveriesRes.error as { message: string } | null) ?? (isMissingColumn(ownPlans.error, 'athlete_id') ? null : ownPlans.error);
    if (unread) return notSent(unread);
    if (actsRes.error) console.error("[morning-reminder] today's runs not read:", errorCode(actsRes.error));

    // S30: a plan nobody was given is never announced (given-plan.ts), by the morning reminder or the evening preview.
    // A race written by hand is left out first, as dayCards does: it must not answer for the week their coach planned.
    const split = await splitGivenPlans(db as never,
      ([...((groupPlans.error ? [] : groupPlans.data) || []), ...((ownPlans.error ? [] : ownPlans.data) || [])] as any[]).filter(r => !isManualPlan(r)));
    const droppedIds = new Set(split.dropped.map(r => String(r.id)));
    // Whose plan is written outside the system: also what is said of the watch, below. Not read = nobody, as before.
    const outsideP = planOutsideFrom(db as never, ids);
    // Whose week the club's is not: a youth, and a trainee with no pack when it started (club-week.ts, as the home).
    // One read for everyone due, only when there is a club week. null = not read.
    const notTheirs = split.given.some(r => !r.athlete_id) || split.unread.some(r => !r.athlete_id)
      ? await Promise.all([readPackHistory(db as never, ids, { orThrow: true }), youthAthleteIds(db), outsideP])
        .then(([history, youth, outside]) => noClubWeekFor(due.map(d => ({ id: d.id, is_academy: true, group_id: d.groupId })), history, youth, { everyWeek: true, outside }))
        .catch((err: unknown) => { console.error("[morning-reminder] whose week the club's is was not read:", errorCode(err)); return null; })
      : () => false;
    // A workout of a week that was taken back says nothing about the one announced now.
    const deliveries = deliveriesRes.data.filter(d => notPackSend(d) && (!d.plan_id || !droppedIds.has(String(d.plan_id))));
    const planPushedTo = new Set(((planPushRes.error ? [] : planPushRes.data) || []).map((r: any) => String(r.audience_id)));
    const acts = (actsRes.error ? [] : actsRes.data || []) as any[];
    const nights = (nightsRes.error ? [] : nightsRes.data || []) as any[];
    let nightFetches = 0;
    // Who has a device (Sentry WEB-6): one read for everyone due, on the first send, instead
    // of one per person sent to. A failed read counts as "has one", as the per-person check did.
    let withDevice: Promise<Set<string> | null> | null = null;
    const hasDevice = async (id: string) => {
      withDevice ??= subscriptionsForAthletes(ids)
        .then((subs) => new Set(subs.map((s) => s.athlete_id)), () => null);
      const set = await withDevice;
      return set ? set.has(id) : true;
    };

    const outside = await outsideP;

    const ofPlan = (d: { plan_id?: string | null }) => !!d.plan_id && split.given.some(r => String(r.id) === String(d.plan_id));
    const planOf = (person: { id: string; groupId: string | null }, week: string) => {
      const noClub = !person.groupId || !!notTheirs?.(person.id, week);
      const sentToWatch = deliveries.filter(d => d.athlete_id === person.id && d.status === 'success');
      const planRows = split.given.filter(r => (r.athlete_id ? r.athlete_id === person.id : !(noClub && String(r.week_start_date).slice(0, 10) === week)));
      return { noClub, sentToWatch, asked: { athleteId: person.id, planRows, deliveries: sentToWatch.filter(ofPlan), today } };
    };
    // What of the club's week was edited after it was sent, for everyone due at once. Not read = the words are by the send alone.
    // A read that hangs must not hold the reminder: after OLDER_READ_MS everyone gets the words by the send alone.
    const older = await withTimeout(clubOlderSentOf(db as never, due.map(d => planOf(d, planWeekStartOf(d.target)).asked), { today, dates: targets }), OLDER_READ_MS, 'edited club week')
      .catch((err): Awaited<ReturnType<typeof clubOlderSentOf>> => { console.error('[morning-reminder] the edited club week was not read', errorCode(err)); return new Map(); });

    for (const person of due) {
      try {
        // Today's workout may already be done, and that is not known.
        if (actsRes.error && person.target === today) { skip('unread'); continue; }
        // The same as their own screens: their own draft gives way to the club's week, but not for someone with no club group,
        // now or when the week started; and a week that could not be read is "try again", never the club's workout instead.
        const week = planWeekStartOf(person.target);
        const own = (r: { athlete_id?: string | null; week_start_date?: string }) => r.athlete_id === person.id && String(r.week_start_date).slice(0, 10) === week;
        if (!notTheirs && !split.given.some(own)) { skip('unread'); continue; }
        const { noClub, sentToWatch, asked } = planOf(person, week);
        if (weeksNotRead(split, person.id, () => !noClub).has(week)) { skip('unread'); continue; }
        // A row of no plan that was read here says only that something was sent for its date, as before.
        const loose = sentToWatch.filter(d => !ofPlan(d) && String(d.workout_date).slice(0, 10) === person.target);
        // What is on the watch, by the one rule of their home and the coach's board: corrected after it was sent is not there, and
        // one that was moved to another day counts for its own day. Only the words change, never whether it is sent.
        const onWatch = watchDates({ ...asked, older: older.get(person.id), dates: [person.target], weekStartOf: planWeekStartOf });
        if (loose.length) onWatch.add(person.target);
        const keysOnWatch = new Set([...watchKeys({ ...asked, older: older.get(person.id) }), ...loose.map(d => `${person.target}|${d.workout_key}`)]
          .filter(k => k.startsWith(`${person.target}|`)).map(k => k.slice(person.target.length + 1)));
        const ranToday = acts.some(a => a.athlete_id === person.id && isRunType(a.activity_type) && ranBefore(a.start_time, today, nowMin));
        const tests = testsBy[person.id] || [];
        const { cards, planWeeks } = dayCards({
          dates: [person.target],
          athleteId: person.id,
          groupId: person.groupId,
          planRows: asked.planRows,
          packs,
          tests,
          onWatch,
          doneOn: () => false,
          // Nobody who ran is reminded, so there are no runs to tell apart: only which workouts the day has.
          second: (weekStart, plan) => secondWorkouts(plan.workouts, weekStart, { own: plan.own, runs: [] }),
          keyOnWatch: (_date, key) => !!key && keysOnWatch.has(key),
          keys: new Set([...keysOnWatch].map(k => `${person.target}|${k}`)),
        });
        const found = cards[person.target] ?? null;
        // With two workouts the first is on the watch by its own send, not by the other's; the club's week is told so by dayCards.
        const otherKeys = new Set(found?.sameDay?.map(w => w.workoutKey));
        const asSent = found?.sameDay && split.given.some(own) ? { ...found, onWatch: [...keysOnWatch].some(k => !otherKeys.has(k)) } : found;
        const card = asSent && outside.has(person.id) ? { ...asSent, monitorOnly: true as const } : asSent;
        const hasPlan = !!planWeeks[week];
        const url = reminderLedgerUrl(person.id, person.target);

        // The body and the form only matter for a day that will be sent.
        let body: ReminderBody | null = null;
        let form: ReminderForm | null = null;
        if (card && hasPlan && !sentAlready.has(url) && !(person.target === today && ranToday)) {
          const mine: WellnessNight[] = nights
            .filter(n => n.athlete_id === person.id)
            .map(n => ({ date: String(n.date).slice(0, 10), sleep_seconds: n.sleep_seconds ?? null, resting_hr: n.resting_hr ?? null }));
          // Only a morning reminder speaks for this morning's body; an evening preview does not.
          if (person.target === today) {
            let night = mine.find(n => n.date === today && (n.sleep_seconds || n.resting_hr)) ?? null;
            if (!night && nightFetches < MAX_NIGHT_FETCHES) {
              nightFetches += 1;
              const fetched = await fetchNight(db, person.id, today, { timeoutMs: NIGHT_TIMEOUT_MS });
              if (fetched) night = { date: today, ...fetched };
            }
            if (night) {
              body = {
                sleep: sleepVerdict(night.sleep_seconds, normalRange(mine, today, 'sleep_seconds')),
                rhr: rhrVerdict(night.resting_hr, normalRange(mine, today, 'resting_hr')),
              };
            }
          }
          // The form of the day announced: an evening preview speaks for tomorrow (today's run in).
          const f = loads.stored && todayForm({ rows: loads.rows.filter(r => r.athleteId === person.id), tests, today, day: card.kind, asOf: person.target });
          if (f && f.status === 'ok') form = { form: f.value, band: f.band };
        }

        const decision = decideMorningReminder({
          pref: readReminderPref(person.prefs, TRAINEE_V2_FOR_ALL),
          nowMin,
          today,
          muted: false,
          hasPlan,
          card,
          alreadySent: sentAlready.has(url),
          ranBeforeSend: ranToday,
          body,
          form,
        });
        if (!decision.send) { skip(decision.reason); continue; }
        // No device can receive it: an inbox-only "reminder" is not a reminder, and must
        // not be counted as sent (the tick used to report a send that reached nobody).
        if (!(await hasDevice(person.id))) { skip('noSubscription'); continue; }

        // Written BEFORE the send, by an id made of the trainee and the day: of two ticks at once one sends, and a tick cut
        // while it sends is not followed by a second push. Not written = not sent now; the next tick of the window tries again.
        const tag = url.slice('#ledger:'.length);
        const ledger = tickLedger(db as never, (step, err) => console.error(`[morning-reminder] ${step}`, errorCode(err)), { kind: LEDGER_KIND, title_he: 'ledger', audience_type: 'athlete', audience_id: person.id });
        const claimed = await ledger.claim(tag);
        if (claimed !== 'mine') { skip(claimed === 'taken' ? 'sent' : 'unread'); continue; }
        const delivery = await ledger.sendClaimed(tag, (started) => notifyAthlete({
          onStart: started,
          athleteId: person.id,
          kind: 'academy_morning',
          category: 'workouts',
          tag: reminderTag({
            athleteId: person.id,
            workoutDate: decision.workoutDate,
            coachPushed: planPushedTo.has(person.id),
            delivery: deliveries.find(d => d.athlete_id === person.id && d.status === 'success'
              && String(d.workout_date).slice(0, 10) === decision.workoutDate) ?? null,
          }),
          url: academyBoardUrl({ open: decision.workoutDate }),
          copy: locale => renderReminder(decision.lines, locale),
          pushCopy: saysBody(decision.lines) ? locale => renderReminder(withoutBody(decision.lines), locale) : undefined,
          // The language from the row read above, not one more read per person (notifyAthlete's).
          locale: localeFromPrefs(person.prefs as Record<string, unknown> | null),
        }), () => 1);
        sentAlready.add(url);
        if (delivery.delivered === 0) skip('notDelivered');
        else result.sent += 1;
      } catch (err) {
        console.error('[morning-reminder] failed for', person.id, errorCode(err));
      }
    }
  } catch (err) {
    console.error('[morning-reminder] dispatch failed:', errorCode(err));
  }
  return result;
}

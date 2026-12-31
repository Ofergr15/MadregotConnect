import { errorCode } from '@/lib/errors/swallowed';
import * as Sentry from '@sentry/nextjs';
import { monitorCron } from '@/lib/sentry/cron';
import { reportClubCounts } from '@/lib/monitor/club-counts';
import { LATE_PUBLISH_HOURS, TICK_SEND_BUDGET_SEC } from '@/lib/plan-builder/constants';
import { startCronRun } from '@/lib/observability/cron-run';
import { requestIdOf } from '@/lib/observability/request-id';
import { invalidateShared, SHARED_TAGS } from '@/lib/cache/shared';
import { hiddenEventIds } from '@/lib/events/server';
import { cancelledEvents } from '@/lib/events/cancelled';
import { after, NextResponse } from 'next/server';
import { sendEveningWatchReminders } from '@/lib/watch/evening-reminder';
import { sendMeetupReminders } from '@/lib/runs/meetups-server';
import { publishBirthdayPosts } from '@/lib/feed/birthday-publish';
import { runAnnualStoryPushes, runBirthdayStoryPushes } from '@/lib/stories/runners';
import { createServerClient } from '@/lib/supabase/server';
import { resolveAudience, subscriptionsForAthletes, allAthleteIds, localesForAthletes, notifyAthlete, notifyAthletes } from '@/lib/push';
import { legacyPush } from '@/lib/notifications/legacy-transport';
import { sendNotification } from '@/lib/notifications/send';
import { unifiedSendersOn } from '@/lib/notifications/unified-flag';
import {
  trainingDayBeforeCopy, trainingEveningBeforeCopy, RSVP_ACTION_LABELS, newWeekProgramCopy,
  eventTomorrowCopy, eventClosingCopy, weeklyRecapCopy, syncStalledCopy,
  setupSnapshotCopy, snapshotRowCopy, approvalRequestCopy, pushNotSentCopy,
} from '@/lib/notifications/copy';
import { notifyStaff } from '@/lib/notifications/staff';
import { reconcileResolvedReports } from '@/lib/feedback-notify';
import { runSessionPhotoFolders } from '@/lib/quality-session/photos-server';
import { closeDayFolders } from '@/lib/quality-session/folder-close';
import { pool } from '@/lib/photos/pool';
import { NOTIFY_FANOUT_CONCURRENCY } from '@/lib/push';
import { computeSetupState } from '@/lib/onboarding/setup-tasks';
import {
  SNAPSHOT_DELAY_MINUTES, SNAPSHOT_LATEST_MINUTES, snapshotChannel, snapshotDue,
  snapshotLedgerTag, snapshotRows, snapshotWorthSending, type SnapshotChannel,
} from '@/lib/onboarding/setup-snapshot';
import { KIT_SIZE_COLUMNS_100, kitSizeSetupInput } from '@/lib/kit-sizes';
import { realEmail } from '@/lib/admin/entry-queue';
import { notifySetupSnapshot } from '@/lib/email';
import { recipientsForKind } from '@/lib/notifications/routing';
import { CLUB_ACCOUNT_ROLE } from '@/lib/notifications/prefs';
import { DEFAULT_NOTIFICATION_LOCALE, type NotificationLocale } from '@/lib/notifications/locale';
import type { PushCopy } from '@/lib/notifications/copy';
import { championsPendingCopy, eventTimeLabel } from '@/lib/notifications/catalog';
import { claimJoinedPolls } from '@/lib/surveys';
import { runPainFollowups } from '@/lib/feedback/followups-server';
import { runOpenPainAlerts } from '@/lib/feedback/pain-alert-job';
import { israelNow, israelToday, getPlanWeekStart, addDaysToDateStr, shiftWeekStart } from '@/lib/utils';
import { readStorySettings, storyGateMany } from '@/lib/stories/gate';
import { effectiveFor, readInstances } from '@/lib/stories/instances';
import {
  buildLast7Report, formatReportPace, reportIsEmpty,
  type Last7Report, type ReportActivity,
} from '@/lib/reports/last-7-days';
import { APPROVER_EMAILS, SUPER_USER_EMAIL } from '@/lib/constants';
import { runJoinReminders } from '@/lib/onboarding/join-reminder';
import { JOIN_PUSH_HOURS, runPackJoinPushes } from '@/lib/packs/welcome-server';
import { NO_SOURCE_NUDGE_HOUR, runNoSourceNudge } from '@/lib/data-sources/no-source-nudge';
import { runAcademyOnboardingReminders } from '@/lib/academy/onboarding-reminders';
import { runPendingReminders } from '@/lib/onboarding/pending-reminder';
import { runDeclinedMails } from '@/lib/onboarding/declined-mail';
import { dispatchDueTestReminders } from '@/lib/academy/testReminders-server';
import { dispatchMorningReminders } from '@/lib/academy/morning-reminder-server';
import { dispatchScheduledMoments } from '@/lib/academy/week-moments-server';
import { afterPackMove } from '@/lib/groups/pack-move';
import { activeClubIds, syncClubFollows } from '@/lib/follows/club-sync';
import { cronStages, withoutText } from '@/lib/cron/stages';
import { leftOpenCopy, selfDeletionsLeftOpen } from '@/lib/account/left-open';
import { readTickLedger, reportUnfinished, SYNC_CHECK_ROWS, tickLedger } from '@/lib/cron/tick-ledger';
import { answeredByEvent, athletesWithPush, firedTags, registeredByEvent } from '@/lib/cron/tick-batch';
import { qualityPush, qualityPushReady } from '@/lib/quality-session/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { clubWeekReady } from '@/lib/plans/club-week-ready';
import { clubWeek } from '@/lib/week-story/server';
import { SUNDAY_POST_HOURS, refreshClubPost } from '@/lib/week-story/club-post';
import { CLUB_WEEK_KIND, clubWeekBody, storyPushCopy, type WeekNumbers } from '@/lib/week-story/model';
import { publishClubPost } from '@/lib/publish/server';
import { BUCKET_LABEL, parseRecordUrl } from '@/lib/publish/model';
import { askWaitingRuns } from '@/lib/feedback/quality-hour-tick';
import { PUSH_AT } from '@/lib/quality-session/model';
import { runQualityMorningSummary } from '@/lib/quality-session/morning-summary';
import { qualitySessionRecipientIds } from '@/lib/quality-session/access';
import { cronPaused } from '@/lib/cron-pause';
import { cronAuthDenied } from '@/lib/cron/auth';
import { ASK_HOUR, REMIND_HOUR, gateState, isAskDay, stageDue, addDays, type ApprovalStore, type GateState } from '@/lib/notifications/approval';
import { loadApprovals, qualityOf } from '@/lib/notifications/approval-server';
import { overrideFor, withOverrideCopy, type OverrideStore } from '@/lib/week-setup/model';
import { loadOverrides } from '@/lib/week-setup/server';
import { isNoPractice } from '@/lib/practice/club-day';
import { whoOfTheseSees } from '@/lib/day-session/who-sees';
import { askTimed, asksAhead, sendApprovalOn } from '@/lib/notifications/send-approval';
import { israelWallToUtc } from '@/lib/plan-builder/schedule';
import { sendDuePolls } from '@/lib/week-setup/planned-polls-server';
import { isEveningMapTick, makeEveningMaps } from '@/lib/evening-map/server';
import { isSummaryTick, writePackWeekSummaries } from '@/lib/packs/week-summary-server';
import { isSendDay as isWeekSummarySendDay, runWeekSummaryPushes, type WeekSummaryRun } from '@/lib/week-summary/sender';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * The "has anything synced?" health check — 09:00 Israel, looking back a full
 * day. 09:00 rather than a small hour so the alert arrives when somebody can
 * act on it, and after the morning's runs have had every chance to land: the
 * club trains early, so a quiet 09:00 is genuinely quiet rather than merely
 * early. The window is a day, not an hour, because a Saturday with no runs at
 * all is normal and must not page anyone.
 */
const SYNC_CHECK_HOUR = 9;
const SYNC_STALE_HOURS = 24;

/** The Saturday recap's kind on the phone: its category until S21, which is what installed apps know and route by. */
const RECAP_PHONE_KIND = 'achievements';

// External scheduler tick (Vercel Cron hits this every 5 min — see vercel.json;
// that interval is also the delivery-precision ceiling for scheduled/recurring
// notifications, since it's the only thing scanning for due ones). All timing
// logic lives here in Israel local time; the scheduler stays a dumb pinger.
// Secured with CRON_SECRET like the other crons.
//
// Reminder stages (config in app_settings.reminder_config, admin-editable):
//  - dayBefore (default Mon/Thu 08:00): push ALL athletes about tomorrow's team workout.
//  - eveningBefore (default Mon/Thu 18:00): push only RSVP NON-responders.
//  The weekly pace-group poll that rode beside these is gone (Ofer, 2026-10-20): it asked
//  what "מגיעים מחר?" already asks. A club poll published in the hours before the
//  dayBefore push rides inside it (lib/surveys claimJoinedPolls).
// Team days default Tue(2)/Fri(5); "day before" = teamDay-1. Idempotent per
// (kind, day, week) via a scheduled_notifications ledger row.
// Also: Saturday 20:00 plan-rollover push, and Sunday 19:00 personalized weekly
// recap push (per-runner km + runs for the week that just ended).
async function run(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const denied = cronAuthDenied(request);
  if (denied) return denied;

  const supabase = createServerClient();
  // For the reads that make the run wait when they fail: one that hangs costs 8 s of the 60 and not 30. Not for
  // `reminder_config` (its defaults ask the staff), `inLedger` (the push-down alarm goes out when it is not read) and the
  // stages' own reads.
  const reads = createServerClient({ shortReads: true });
  const now = new Date();
  const startedAt = now.getTime();
  // One error summary for the whole run (lib/observability/cron-run.ts).
  const cron = startCronRun('tick', requestIdOf(request));
  // The reminder stages below, each on its own: one that throws is reported and the rest still run (lib/cron/stages.ts).
  const { stage, stopped } = cronStages(cron.fail);

  // Atomic overlap guard (migration 074) — Vercel Cron doesn't guarantee
  // mutual exclusion between invocations, so if one tick runs long (more
  // likely as the athlete count grows), the next one could start before it
  // finishes and double-fire every stage below. A single INSERT with a
  // UNIQUE constraint is race-safe even if two invocations start in the same
  // instant, unlike a separate read-then-write check. Rounds to the 5-minute
  // grid Vercel actually schedules on (vercel.json: */5 * * * *).
  const tickAt = new Date(Math.floor(now.getTime() / 300_000) * 300_000).toISOString();
  const { error: lockError } = await supabase.from('cron_tick_locks').insert({ tick_at: tickAt });
  if (lockError && lockError.code === '23505') {
    return NextResponse.json({ ok: true, skipped: 'duplicate tick', tickAt });
  }
  // Any other lock error (e.g. table not migrated yet) — don't block the
  // tick over a missing safety net, just proceed without it.
  // Best-effort cleanup of old lock rows — never blocks the actual tick.
  supabase.from('cron_tick_locks').delete().lt('tick_at', new Date(now.getTime() - 2 * 86_400_000).toISOString()).then(() => {}, () => {});

  const { weekday, hour, minute } = israelNow(now);
  const weekStart = getPlanWeekStart(now);

  // Load config (fall back to defaults if missing). Not read is not "missing": a push turned off here would go out.
  const { data: cfgRow, error: cfgError } = await supabase.from('app_settings').select('value').eq('key', 'reminder_config').maybeSingle();
  let cfg: { teamDays: number[]; dayBefore: { enabled: boolean; hour: number }; eveningBefore: { enabled: boolean; hour: number } };
  try {
    cfg = JSON.parse(cfgRow?.value || '') || {};
  } catch { cfg = {} as any; }
  const teamDays = cfg.teamDays || [2, 5];
  const dayBefore = cfg.dayBefore || { enabled: true, hour: 8 };
  const eveningBefore = cfg.eveningBefore || { enabled: true, hour: 18 };

  const fired: string[] = [];
  // Item 142 (switch send_approval_gate, off = this one read): what goes to a group at a known hour is put before the owner an hour ahead.
  const gated = await asksAhead();
  const slotOf = (h: number) => { const dueAt = Date.parse(israelWallToUtc(israelToday(now), h)); return { dueAt, until: dueAt + 3_600_000 }; };

  // Pace-group changes a member asked for from their profile, due today (#96,
  // migration 125). Every tick rather than at one hour, so a missed tick only
  // delays the move by five minutes. Before 125 the select fails and this is a
  // no-op.
  try {
    const today = israelToday(now);
    const { data: due } = await reads
      .from('athletes')
      .select('id, group_id, pending_group_id, pending_group_from')
      .not('pending_group_id', 'is', null)
      .lte('pending_group_from', today);
    let clubIds: string[] | null = null; // the roster, read once for every move
    for (const a of due || []) {
      const { error } = await supabase
        .from('athletes')
        .update({ group_id: a.pending_group_id, pending_group_id: null, pending_group_from: null })
        .eq('id', a.id);
      if (error) continue;
      fired.push(`groupChange:${a.id}`);
      // From the Saturday it was asked for, even if this tick is late; the member
      // asked for it, so no push (lib/groups/pack-move.ts).
      try {
        await afterPackMove(supabase, {
          athleteId: a.id,
          fromGroupId: a.group_id,
          toGroupId: a.pending_group_id,
          fromDate: a.pending_group_from || today,
          by: 'self',
        });
      } catch { /* best-effort */ }
      try {
        clubIds ??= await activeClubIds(supabase);
        await syncClubFollows(supabase, a.id, clubIds);
      } catch { /* best-effort */ }
    }
  } catch { /* never fail the tick over it */ }

  // Has this stage already fired for this (day, week)? The row is written before the send (lib/cron/tick-ledger.ts).
  const { already, claimFired, releaseFired, markFired, sendOnce } = tickLedger(reads, cron.fail);
  await reportUnfinished(reads, now, cron.fail);

  /** notifyStaff, for sendOnce: a staff list that could not be read told nobody, so it is a throw and not a "0 sent". */
  const tellStaff = async (opts: Parameters<typeof notifyStaff>[0]): Promise<number> => {
    const r = await notifyStaff(opts);
    if (r.failed && !r.recipients) throw new Error('the staff were not told');
    return r.sent;
  };

  // Admin approval before the pre-workout pushes (lib/notifications/approval.ts).
  // A read that fails is remembered: a push that is due waits for the next run (`mayRun` below).
  let approvalsError: unknown = null;
  let approvals: ApprovalStore | null = null;
  try { approvals = await loadApprovals(reads); } catch (err) { approvals = null; approvalsError = err; }
  const firstHour = Math.min(...[dayBefore.enabled ? dayBefore.hour : 99, eveningBefore.enabled ? eveningBefore.hour : 99]);

  // This week's changes to the automatic pushes (lib/week-setup), read once. A failed read
  // is remembered too: the change it hides may be "off", or one pack only.
  let overridesError: unknown = null;
  let weekOverrides: OverrideStore = {};
  try { weekOverrides = await loadOverrides(reads); } catch (err) { weekOverrides = {}; overridesError = err; }

  /** `already` without a report of its own: null = could not be read. */
  const inLedger = (tag: string) => readTickLedger(supabase, tag);
  /**
   * A ledger row that says: in THIS hour a run could not read what was chosen for this push, or who gets it. The hour is
   * in the tag: a later run that can read, and finds that the push was due in that hour, sends it then (`caughtUp`). Written
   * again when the ledger can't be read.
   */
  const unreadTag = (tag: string, h: number) => `unread:${tag}:${h}`;
  const noteOwed = (tag: string) => markFired(unreadTag(tag, hour), 0);
  const noteUnread = async (tag: string) => {
    if ((await inLedger(unreadTag(tag, hour))) !== true) await noteOwed(tag);
  };
  /**
   * And one that says: this hour is settled, a run READ that the push was not to go out in it ("don't send", turned off,
   * another hour). The note about the same hour counts no more, whatever is changed or can't be read later in the day.
   */
  const settledTag = (tag: string, h: number) => `read:${tag}:${h}`;
  const settle = async (tag: string, h: number, always: boolean) => {
    if (!always && (await inLedger(unreadTag(tag, h))) !== true) return;
    if ((await inLedger(settledTag(tag, h))) === false) await markFired(settledTag(tag, h), 0);
  };
  const isOpen = async (tag: string, h: number) => (await inLedger(unreadTag(tag, h))) === true && (await inLedger(settledTag(tag, h))) === false;
  /** The push was due in an hour whose choice was not read, and its window is still open (`windowEnd` as in stageDue). */
  const caughtUp = async (tag: string, stageHour: number, windowEnd: number): Promise<boolean> =>
    hour > stageHour && hour < windowEnd && (await isOpen(tag, stageHour));
  /** Its window closed and it went to nobody, because the choice was not read: the staff hear it, once. */
  const tellNotSent = async (tag: string, stageHour: number, day: number | null, url: string) => {
    if (!(await isOpen(tag, stageHour))) return;
    const told = `notSent:${tag}`;
    if ((await inLedger(tag)) !== false || (await inLedger(told)) !== false) return;
    // Taken before it leaves: a ledger that is read and can't be written would send it again on every run.
    const sent = await sendOnce(told, (started) => tellStaff({
      kind: 'push_approval', url, tag: `push-not-sent-${tag}`, category: 'management', copy: (locale) => pushNotSentCopy(locale, { day, stage: tag.startsWith('eveningBefore:') ? 'eveningBefore' : 'dayBefore' }), onStart: started,
    })).catch((err) => { cron.fail(`not sent, and the staff were not told: ${tag}`, err); return null; });
    if (sent !== null) fired.push(`${told} → ${sent}`);
  };

  /**
   * May this due push (day before, evening before, the Saturday story) run now: it did not go out yet, and what was
   * chosen for it is known. `unread` = the error that hid the choice. It then waits, however long that takes: the choice
   * may be "off", "one pack" or "don't send". A ledger that cannot be read waits too: the push may have gone out already.
   */
  let unreadReported = false;
  const mayRun = async (tag: string, unread: unknown): Promise<boolean> => {
    const sent = await inLedger(tag);
    if (sent === true) return false;
    if (sent === false && !unread) return true;
    unreadReported = true;
    cron.fail(`choice not read: ${tag}`, unread ?? new Error('the ledger could not be read'));
    await noteUnread(tag);
    fired.push(`${tag} → waits, not read`);
    return false;
  };

  /**
   * The devices of one event's people, out of the ones already read. null = this event waits for the next run, unmarked:
   * they could not be read (none found is asked again, for these people alone), or the ledger could not say that it did
   * not go out yet. `firedTags` answers "none" for a ledger that was not read, so it is asked here once more.
   */
  const ownDevices = async (tag: string, ids: Set<string>, all: Awaited<ReturnType<typeof subscriptionsForAthletes>>) => {
    try {
      const own = all.filter((s) => ids.has(s.athlete_id));
      const subs = own.length ? own : await subscriptionsForAthletes([...ids], { orThrow: true });
      const went = await inLedger(tag);
      if (went === null) throw new Error('the ledger could not be read');
      return went ? null : subs;
    } catch (err) {
      cron.fail(`not read: ${tag}`, err);
      fired.push(`${tag} → waits, not read`);
      return null;
    }
  };

  // For each team day, check if "the day before" is today at the configured hour.
  // One team day is one stage, both of its pushes in it: when they are due in the same hour the evening one comes after the
  // morning one, so while that one has not gone out the evening one waits with it. Another team day does not wait.
  for (const teamDay of teamDays) {
    let part = 'day before';
    await stage(() => `${part}: team day ${teamDay}`, async () => {
      const dayBeforeWeekday = (teamDay + 6) % 7; // day before the team day

      // The admin's say over the pushes before a quality session (lib/notifications/approval,
      // mockup ~/.cache/madregot/quality-schedule): asked at 20:00 TWO days before (Sunday for a
      // Tuesday), reminded once at 22:00, and — untouched — the regular pushes still go out.
      if (approvals && approvals.mode !== 'off' && firstHour < 99 && isAskDay(weekday, teamDay) && (hour === ASK_HOUR || hour === REMIND_HOUR)) {
        const askDate = addDays(israelToday(now), 2);
        try {
          const quality = approvals.mode === 'quality' ? await qualityOf(supabase, askDate) : null;
          if (gateState(approvals, askDate, approvals.mode === 'team' || !!quality) === 'pending') {
            const reminder = hour === REMIND_HOUR;
            const tag = `${reminder ? 'approvalReminder' : 'approvalRequest'}:${askDate}`;
            // Nothing to approve when the club does not practise that day. Not marked: put back before 22:00, it is asked.
            if ((await already(tag)) === false && !(await isNoPractice(supabase, askDate))) {
              const sent = await sendOnce(tag, (started) => tellStaff({
                onStart: started,
                kind: 'push_approval',
                url: `/dashboard/notifications/approve?date=${askDate}`,
                tag: `push-approval-${askDate}`,
                category: 'management',
                copy: (locale) => approvalRequestCopy(locale, { day: teamDay, hour: firstHour, workoutName: quality?.name, reminder }),
              }));
              if (sent !== null) fired.push(`${tag} → ${sent}`);
            }
          }
        } catch (err) { cron.fail('approval request', err); /* asking is a courtesy; the pushes go out either way */ }
      }
      // On the day before: has someone said "don't send" (or approved late, which releases
      // what is left of the window). Only worked out that day, so the other six cost nothing.
      let gate: GateState = 'not_needed';
      const unread = cfgError ?? approvalsError ?? overridesError;
      if (approvals && approvals.mode !== 'off' && weekday === dayBeforeWeekday && firstHour < 99) {
        const teamDate = addDays(israelToday(now), 1);
        try {
          const quality = approvals.mode === 'quality' ? await qualityOf(supabase, teamDate) : null;
          gate = gateState(approvals, teamDate, approvals.mode === 'team' || !!quality);
        } catch {
          // Only whether it is a quality day is not known. Somebody who said "don't send" has answered; undecided sends either way.
          gate = approvals.days[teamDate]?.status === 'skipped' ? 'skipped' : 'not_needed';
        }
      }
      // A stage's own hour, or (approved late) the rest of its window: the morning
      // stages until the evening hour, the evening ones until 21:00.
      // The team day's OWN plan-week, not "today"'s — matters whenever the team
      // day is a Sunday: the day-before (today, Saturday) is still in last
      // week's plan-week, but the team day itself starts the next one. Using a
      // single weekStart shared across every teamDay (as this used to) embedded
      // the wrong week in the RSVP action/url for that case, so a tap wrote
      // workout_attendance under a week_start_date the app never shows as answered.
      const teamDayDate = new Date(now);
      teamDayDate.setDate(teamDayDate.getDate() + 1);
      const teamDayWeekStart = getPlanWeekStart(teamDayDate);
      // This week's changes to these two pushes, made on "תחילת שבוע" (lib/week-setup):
      // off, another text, another hour. Absent = the defaults, exactly as before.
      const ovMorning = overrideFor(weekOverrides, teamDayWeekStart, 'dayBefore', teamDay);
      const ovEvening = overrideFor(weekOverrides, teamDayWeekStart, 'eveningBefore', teamDay);
      const morningHour = ovMorning?.hour ?? dayBefore.hour;
      const eveningHour = ovEvening?.hour ?? eveningBefore.hour;
      const morningEnd = eveningBefore.enabled ? Math.max(eveningHour, morningHour + 1) : 21;
      const eveningEnd = Math.max(21, eveningHour + 1);
      const morningTag = `dayBefore:${teamDayWeekStart}:${teamDay}`;
      const eveningTag = `eveningBefore:${teamDayWeekStart}:${teamDay}`;
      let morningDue = stageDue(gate, hour, morningHour, morningEnd);
      let eveningDue = stageDue(gate, hour, eveningHour, eveningEnd);

      // A choice that was not read in the hour it was needed: every hour of the day is noted, for the push may have been
      // moved to it. A run that can read sends what was due then; when the window closed first, the staff are told.
      if (weekday === dayBeforeWeekday) {
        const stages = [
          { on: dayBefore.enabled, due: morningDue, tag: morningTag, usual: dayBefore.hour, at: morningHour, end: morningEnd, off: !!ovMorning?.off },
          { on: eveningBefore.enabled, due: eveningDue, tag: eveningTag, usual: eveningBefore.hour, at: eveningHour, end: eveningEnd, off: !!ovEvening?.off },
        ];
        const url = `/dashboard/notifications/approve?date=${addDays(israelToday(now), 1)}`;
        for (const s of stages) {
          if (unread) {
            if (!s.on) continue;
            await noteUnread(s.tag);
            // `at` is the usual hour here, so one moved to 22:00 is told too early: rare. Not when the settings themselves
            // were not read: the push may be off for good.
            if (hour >= 21 && !cfgError) await tellNotSent(s.tag, s.at, teamDay, url);
            continue;
          }
          const stopped = !s.on || gate === 'skipped';
          if (!stopped && !s.off && hour >= s.end) await tellNotSent(s.tag, s.at, teamDay, url);
          else if (!stopped && (await caughtUp(s.tag, s.at, s.end))) { if (s.tag === morningTag) morningDue = true; else eveningDue = true; }
          // Not to go out now. (Nothing noted: only its own hour leaves a row, and none for a push that is off for good.)
          // Its chosen hour is settled only when it is stopped: else it was due in it, and may still be owed (`caughtUp` also
          // says no when the ledger was not read). Stopped or moved, and taken back within the same hour with nothing
          // readable after that: it is missed without a word. Rare, and silence is the safer side.
          else if (stopped || !s.due) {
            for (const h of new Set([hour, s.usual, s.at])) if (h <= hour && (stopped || h !== s.at)) await settle(s.tag, h, s.on && h === hour && (h === s.usual || h === s.at));
          }
        }
      }

      // A practice that was cancelled or moved is not announced (lib/practice/club-day). Each stage asks at its own hour
      // and is then marked, so a practice put back during the day is still announced in the evening, to everybody who
      // did not answer. A poll waiting to ride in the push is not claimed: it goes by itself after its hour.
      let practiceOff: Promise<boolean> | null = null;
      const noPractice = () => (practiceOff ??= isNoPractice(supabase, addDays(israelToday(now), 1)));

      // The evening push, when it is due in the same hour as a day-before push that did not go through, is not looked at in
      // this run: it is owed too. Only a note: every later run asks again whether it went out before it sends.
      const oweEvening = async () => { if (eveningBefore.enabled && eveningDue) await noteOwed(eveningTag); };

      // Stage 1 — day before, at dayBefore.hour, to ALL.
      const morningSoon = gated && !unread && gate !== 'skipped' && hour === morningHour - 1;
      if (dayBefore.enabled && weekday === dayBeforeWeekday && (morningDue || morningSoon)) {
        const tag = morningTag;
        const go = await mayRun(tag, unread);
        if (go && !morningDue && (ovMorning?.off || (await noPractice()))) {
          // Nothing to ask about.
        } else if (go && ovMorning?.off) {
          await markFired(tag, 0);
          fired.push(`${tag} → off this week`);
        } else if (go && (await noPractice())) {
          await markFired(tag, 0);
          fired.push(`${tag} → no practice`);
        } else if (go) {
          const url = `/dashboard?rsvp=${teamDayWeekStart}:${teamDay}`;
          // Not read is not "nobody": unmarked, the next run sends it. Before the polls below are claimed for this push.
          let subs: Awaited<ReturnType<typeof resolveAudience>>;
          let someLeftOut = false;
          try {
            subs = await resolveAudience(ovMorning?.audience ? 'group' : 'all', ovMorning?.audience ?? null, { shortReads: true });
            // R2-09: the same "coming / not coming" question as in the evening, so the same people: who has the practice.
            const has = new Set(await whoOfTheseSees(supabase, [...new Set(subs.map((s) => s.athlete_id))], addDays(israelToday(now), 1), { practice: true }));
            someLeftOut = subs.some((s) => !has.has(s.athlete_id));
            subs = subs.filter((s) => has.has(s.athlete_id));
          } catch (err) {
            cron.fail(`people not read: ${tag}`, err);
            fired.push(`${tag} → waits, not read`);
            // Not read in its last run of the hour either: it is still owed, inside its window, or the staff are told. Every later
            // run asks again what was chosen and what went out (`caughtUp`, `mayRun`, `sendOnce`). Only written: a second note is
            // refused by its key, one that fails is logged, and the database may be stalled right now.
            if (morningDue) { await noteOwed(tag); await oweEvening(); }
            return;
          }
          const unified = await unifiedSendersOn();
          // A club poll published in the hours before this push rides inside it, so the
          // club gets one push today, not two (lib/surveys dayBeforePushSoon, mockup
          // polls-proposal). Claimed first, so its own fallback push never goes as well — and only by the run that has this push.
          let joined: Awaited<ReturnType<typeof claimJoinedPolls>> = [];
          const withPolls = (c: PushCopy): PushCopy => (joined.length ? { ...c, body: `${c.body}\n📊 ${joined.map((j) => j.question).join(' · ')}` } : c);
          const build = (locale: NotificationLocale) => withPolls(withOverrideCopy(trainingDayBeforeCopy(locale, { day: teamDay }), ovMorning));
          const push = (locale: NotificationLocale) => ({
            ...build(locale), url, tag,
            category: 'workouts' as const,
            quietKind: 'training_before',
            actions: [
              { action: 'rsvp_yes', title: RSVP_ACTION_LABELS[locale].yes },
              { action: 'rsvp_no', title: RSVP_ACTION_LABELS[locale].no },
            ],
            rsvp: { weekStart: teamDayWeekStart, day: teamDay },
          });
          // Persist a real per-athlete row (not just the #ledger: idempotency
          // marker) so this reminder actually shows up in the in-app inbox with
          // a parseable url — GET /api/notifications/inbox excludes #ledger:
          // rows, so without this the inbox's RsvpInlineButtons could never
          // reach a real training_before item no matter how many reminders fired.
          // Localized per recipient for the same reason the push is: these rows
          // ARE the in-app inbox, so a Hebrew row would undo the setting the
          // moment the athlete opened the app.
          const inboxRows = async () => {
            // One row per person: `subs` is one per DEVICE, and four devices were four identical rows.
            const reached = [...new Set(subs.map((s) => s.athlete_id))];
            const rowLocales = await localesForAthletes(reached);
            return reached.map((athleteId) => ({
              athleteId,
              kind: 'training_before',
              ...build(rowLocales.get(athleteId) ?? DEFAULT_NOTIFICATION_LOCALE),
              url,
            }));
          };
          let say: Awaited<ReturnType<typeof askTimed>>;
          try {
            say = await askTimed(supabase, {
              group: tag, kind: 'training_before', ...slotOf(morningHour), rule: [ovMorning?.audience ?? 'all', 'has the practice'],
              texts: [{ ...build('he'), titleEn: build('en').title, bodyEn: build('en').body, ids: [...new Set(subs.map((s) => s.athlete_id))] }],
            }, now.getTime());
          } catch (err) {
            cron.fail(`approval not read: ${tag}`, err);
            fired.push(`${tag} → waits, not read`);
            if (morningDue) { await noteOwed(tag); await oweEvening(); }
            return;
          }
          if (say === 'wait') { fired.push(`${tag} → waits for approval`); return; }
          if (say === 'drop') { await markFired(tag, 0); fired.push(`${tag} → not approved`); return; }
          const approved = say;
          // notif_unified_senders (d0112): the same push, then the same rows with the same per-athlete counts.
          const send = async (started: () => void) => {
            // A club poll is for everybody: with somebody left out of this push it goes by itself after its hour, so they hear of it too.
            joined = someLeftOut || approved ? [] : await claimJoinedPolls(supabase, now).catch(() => []);
            let left = false;
            const onStart = () => { left = true; started(); };
            try {
              if (unified) return (await sendNotification('training_before', { devices: subs }, { push, inbox: { rows: inboxRows }, onStart })).sent;
              const { sent, byAthlete } = await legacyPush.localized(subs, push, onStart);
              await legacyPush.persist(await inboxRows(), byAthlete);
              return sent;
            } catch (err) {
              // Nobody got the push: its polls go back too, or neither the next run nor their own push would have them.
              if (joined.length && !left) await supabase.from('scheduled_notifications').update({ status: 'scheduled', last_sent_at: null }).in('id', joined.map((j) => j.id));
              throw err;
            }
          };
          const sent = await sendOnce(tag, async (started) => (approved ? (await approved(() => send(started), (n) => n)) ?? 0 : send(started)))
            .catch(async (err) => { await noteOwed(tag); await oweEvening(); throw err; });
          // Not written, or another run has it. Both are owed then; one that went out is in the ledger, and is not sent again.
          if (sent === null) { await noteOwed(tag); await oweEvening(); return; }
          if (joined.length) await supabase.from('scheduled_notifications').update({ sent_count: sent }).in('id', joined.map((j) => j.id));
          fired.push(`${tag} → ${sent}${joined.length ? ` (+${joined.length} poll)` : ''}`);
        }
      }

      // Stage 2 — evening before, at eveningBefore.hour, to RSVP NON-responders.
      const eveningSoon = gated && !unread && gate !== 'skipped' && hour === eveningHour - 1;
      if (eveningBefore.enabled && weekday === dayBeforeWeekday && (eveningDue || eveningSoon)) {
        part = 'evening before';
        const tag = eveningTag;
        const go = await mayRun(tag, unread);
        if (go && !eveningDue && (ovEvening?.off || (await noPractice()))) {
          // Nothing to ask about.
        } else if (go && ovEvening?.off) {
          await markFired(tag, 0);
          fired.push(`${tag} → off this week`);
        } else if (go && (await noPractice())) {
          await markFired(tag, 0);
          fired.push(`${tag} → no practice`);
        } else if (go) {
          // Who already answered for that team day this week? (also grab `attending`
          // so the nudge can tell non-responders how many teammates already confirmed —
          // same query, one extra already-tracked column, no new plumbing.)
          const { data: answered, error: answeredError } = await supabase
            .from('workout_attendance')
            .select('athlete_id, attending')
            .eq('week_start_date', teamDayWeekStart)
            .eq('day_of_week', teamDay);
          // Who answered, or who is in the club or the group, was not read: the next run asks again. Sent now, it would
          // reach those who answered already, or be marked as sent to nobody.
          // It is noted as owed, as the day-before push is: who answered in the meantime is asked again before it goes.
          const waits = async (what: string, err: unknown) => { cron.fail(`${what}: ${tag}`, err); fired.push(`${tag} → waits, not read`); if (eveningDue) await noteOwed(tag); };
          if (answeredError) { await waits('answers not read', answeredError); return; }
          const answeredRows = answered || [];
          const answeredIds = new Set(answeredRows.map((r: { athlete_id: string }) => r.athlete_id));
          const goingCount = answeredRows.filter((r: { attending: boolean }) => r.attending).length;
          let all: string[];
          try { all = await allAthleteIds(); } catch (err) { await waits('members not read', err); return; }
          let nonResponders = all.filter(id => !answeredIds.has(id));
          // One pace group only, when the approval screen narrowed it (NotifOverride.audience).
          if (ovEvening?.audience) {
            const { data: inGroup, error: groupError } = await supabase.from('athletes').select('id').eq('group_id', ovEvening.audience);
            if (groupError) { await waits('group not read', groupError); return; }
            const ids = new Set((inGroup || []).map((r: { id: string }) => r.id));
            nonResponders = nonResponders.filter((id) => ids.has(id));
          }
          // R2-09: only who has the club's practice is asked about it, whatever their own week holds. Not read = nobody is asked now.
          try { nonResponders = await whoOfTheseSees(supabase, nonResponders, addDays(israelToday(now), 1), { practice: true }); } catch (err) { await waits('who has the practice not read', err); return; }
          let subs: Awaited<ReturnType<typeof subscriptionsForAthletes>>;
          try { subs = await subscriptionsForAthletes(nonResponders, { orThrow: true }); } catch (err) { await waits('devices not read', err); return; }
          const unified = await unifiedSendersOn();
          const url = `/dashboard?rsvp=${teamDayWeekStart}:${teamDay}`;
          // Item 142: how many are coming changes until the hour, so an approved message goes without the number: word for word what was approved.
          let plain = false;
          const build = (locale: NotificationLocale) => withOverrideCopy(trainingEveningBeforeCopy(locale, { day: teamDay, goingCount: plain ? 0 : goingCount }), ovEvening);
          const push = (locale: NotificationLocale) => ({
            ...build(locale), url, tag,
            category: 'workouts' as const,
            quietKind: 'training_before',
            actions: [
              { action: 'rsvp_yes', title: RSVP_ACTION_LABELS[locale].yes },
              { action: 'rsvp_no', title: RSVP_ACTION_LABELS[locale].no },
            ],
            rsvp: { weekStart: teamDayWeekStart, day: teamDay },
          });
          // Non-responders without a subscription still get an inbox row, so their
          // language is looked up from the id list rather than from `subs`.
          const inboxRows = async () => {
            const rowLocales = await localesForAthletes(nonResponders);
            return nonResponders.map((athleteId) => ({
              athleteId,
              kind: 'training_before',
              ...build(rowLocales.get(athleteId) ?? DEFAULT_NOTIFICATION_LOCALE),
              url,
            }));
          };
          let say: Awaited<ReturnType<typeof askTimed>>;
          try {
            plain = await sendApprovalOn();
            say = await askTimed(supabase, {
              group: tag, kind: 'training_before', anyText: true, ...slotOf(eveningHour), rule: [ovEvening?.audience ?? 'all', 'has the practice', 'did not answer'],
              texts: [{
                ...build('he'), titleEn: build('en').title, bodyEn: build('en').body, ids: nonResponders,
              }],
            }, now.getTime());
          } catch (err) {
            cron.fail(`approval not read: ${tag}`, err);
            fired.push(`${tag} → waits, not read`);
            if (eveningDue) { await noteOwed(tag); }
            return;
          }
          if (say === 'wait') { fired.push(`${tag} → waits for approval`); return; }
          if (say === 'drop') { await markFired(tag, 0); fired.push(`${tag} → not approved`); return; }
          const approved = say;
          const send = async (started: () => void) => {
            if (unified) return (await sendNotification('training_before', { devices: subs }, { push, inbox: { rows: inboxRows }, onStart: started })).sent;
            const { sent, byAthlete } = await legacyPush.localized(subs, push, started);
            await legacyPush.persist(await inboxRows(), byAthlete);
            return sent;
          };
          const sent = await sendOnce(tag, async (started) => (approved ? (await approved(() => send(started), (n) => n)) ?? 0 : send(started)))
            .catch(async (err) => { await noteOwed(tag); throw err; });
          if (sent === null) await noteOwed(tag);
          else fired.push(`${tag} → ${sent}`);
        }
      }
    });
  }

  // Nothing was due, but what was not read may have moved a push to this very hour: the run says so.
  const changesError = cfgError ?? overridesError;
  if (changesError && !unreadReported && (dayBefore.enabled || eveningBefore.enabled) && teamDays.some((d) => (d + 6) % 7 === weekday)) {
    cron.fail("this week's push changes not read", changesError);
  }

  // The Saturday story push that never knew whether it was turned off this week.
  if (weekday === 6 && hour >= 20) {
    const to = israelToday(now);
    const from = addDaysToDateStr(to, -6);
    const off = !overridesError && !!overrideFor(weekOverrides, from, 'weekStory')?.off;
    if (!off) await stage('weekly story not sent', () => tellNotSent(`report7:${to}`, 19, null, `/dashboard/week?week=${from}`));
  }

  // Saturday 20:00 IL weekly rollover: archive past program weeks + push coaches
  // to upload the upcoming week's plans, showing which are missing.
  if (weekday === 6 && hour === 20) await stage('rollover', async () => {
    // Upcoming week = the Sunday right after this Saturday.
    const upcomingSunday = new Date(now);
    upcomingSunday.setDate(upcomingSunday.getDate() + 1);
    const upcomingWeek = getPlanWeekStart(upcomingSunday); // Sunday YYYY-MM-DD
    const tag = `rollover:${upcomingWeek}`;
    if ((await already(tag)) === false) {
      // Archive everything before the upcoming week (reversible flag; nothing deleted).
      await supabase.from('program_weeks').update({ archived: true }).lt('week_start_date', upcomingWeek);
      invalidateShared(SHARED_TAGS.programWeeks);

      // Which plans exist for the upcoming week?
      const { data: pw, error: pwError } = await supabase
        .from('program_weeks')
        .select('training_pdf_url, nutrition_pdf_url')
        .eq('week_start_date', upcomingWeek)
        .maybeSingle();
      const hasNutrition = !!pw?.nutrition_pdf_url;
      let hasTraining = !!pw?.training_pdf_url;
      let unread: unknown = pwError;
      // R132-01: a week built in the app has no PDF, and its workouts are there all the same.
      if (!unread && !hasTraining) {
        try { hasTraining = await clubWeekReady(supabase, upcomingWeek); } catch (err) { unread = err ?? new Error('club week not read'); }
      }

      // "No plan this week" was said (switch coach_plan_deadline): nobody is asked for the workouts. The nutrition file is asked for as ever.
      const noPlan = !unread && !hasTraining && await (await import('@/lib/plan-builder/deadline-server')).noPlanSaid(supabase, upcomingWeek);

      if (unread) {
        // Not read is not "both are missing": the coaches would be asked for plans that are there. The next run looks again.
        cron.fail(`program week not read: ${tag}`, unread);
        fired.push(`${tag} → waits, not read`);
      } else if (noPlan && hasNutrition) {
        await markFired(tag, 0);
        fired.push(`${tag} → no plan this week`);
      } else if (!hasTraining || !hasNutrition) {
        // Build a "what's missing" body: training ✅/❌ · nutrition ✅/❌.
        const parts = [
          ...(noPlan ? [] : [`אימונים ${hasTraining ? '✅' : '❌'}`]),
          `תזונה ${hasNutrition ? '✅' : '❌'}`,
        ];
        // Upcoming week's date (DD.MM), so the nag names the actual week instead
        // of a generic "new week" — upcomingWeek is already computed above.
        const [, upMM, upDD] = upcomingWeek.split('-');
        const upcomingDateLabel = `${upDD}.${upMM}`;
        // Who gets nagged is configured in Control Room → התראות (routing table,
        // migration 099) — this was the last recipient list in the app resolved by
        // EMAIL ADDRESS, which mails every account a person holds rather than the
        // one they run the club from: the owner's personal address is on
        // APPROVER_EMAILS, so the nag landed on his runner phone as well as the
        // admin account. That list is still the fallback until 099 is applied.
        const routed = await recipientsForKind('program_week_missing');
        let subs: Awaited<ReturnType<typeof subscriptionsForAthletes>> | null = null;
        try {
          let coachIds = routed ?? [];
          if (routed === null) {
            const { data: coaches, error: coachesError } = await supabase.from('athletes').select('id').in('email', APPROVER_EMAILS);
            if (coachesError) throw coachesError;
            coachIds = (coaches || []).map((c: { id: string }) => c.id);
          }
          subs = await subscriptionsForAthletes(coachIds, { orThrow: true });
        } catch (err) { cron.fail(`coaches not read: ${tag}`, err); }
        const push = (locale: NotificationLocale) => ({
          ...newWeekProgramCopy(locale, { dateLabel: upcomingDateLabel, parts }),
          url: `/dashboard/week?week=${upcomingWeek}`,
          tag,
          category: 'program' as const,
          // Without it APNs carries the category as the kind and the app can't tell this from a runner's push.
          kind: 'program_week_missing',
        });
        // notif_unified_senders (d0112): the routed coaches above stay the recipients (devices, not
        // `{ routed }` — the APPROVER_EMAILS fallback is this sender's own, notifyStaff doesn't have it).
        if (!subs) fired.push(`${tag} → waits, not read`);
        else {
          const devices = subs;
          const unified = await unifiedSendersOn();
          const sent = await sendOnce(tag, async (started) => (unified
            ? await sendNotification('program_week_missing', { devices }, { push, onStart: started })
            : await legacyPush.localized(devices, push, started)).sent);
          if (sent !== null) fired.push(`${tag} → ${sent} (training:${hasTraining} nutrition:${hasNutrition})`);
        }
      } else {
        // Both present — just record the rollover ran (no nag).
        await markFired(tag, 0);
        fired.push(`${tag} → both plans present`);
      }
    }
  });

  // R6-07: no reminder about an event that was cancelled. Not read: nobody is reminded and nothing is marked, the next run does it.
  const eventsHour = hour === 9 || (gated && hour === 8);
  const cancelled = !eventsHour ? null : await cancelledEvents(supabase)
    .catch((err: unknown) => { cron.fail('event reminders: cancelled events not read', err); return null; });

  // Daily 09:00 IL: remind athletes REGISTERED for an event happening
  // tomorrow (races, camps, lectures, social events, etc. from the Calendar —
  // migration 055). One push per event per athlete, idempotent per
  // (event, date) via the same ledger. Cancelled registrations are excluded.
  /** A reminder about an event: with the owner's approval on, asked at 08:00 and sent at 09:00. */
  const sendEvent = async (tag: string, kind: string, rule: string, push: (l: NotificationLocale) => { title: string; body: string }, ids: string[], send: (started: () => void) => Promise<number>) => {
    const say = await askTimed(supabase, {
      group: tag, kind, ...slotOf(9), rule, texts: [{ title: push('he').title, body: push('he').body, titleEn: push('en').title, bodyEn: push('en').body, ids }],
    }, now.getTime());
    if (say === 'wait') { fired.push(`${tag} → waits for approval`); return; }
    if (say === 'drop') { await markFired(tag, 0); fired.push(`${tag} → not approved`); return; }
    if (hour !== 9) return;
    const sent = await sendOnce(tag, async (started) => (say ? (await say(() => send(started), (n) => n)) ?? 0 : send(started)));
    if (sent !== null) fired.push(`${tag} → ${sent}`);
  };
  if (eventsHour) await stage('event reminders', async () => {
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowDate = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
    const { data: upcomingEvents } = await supabase
      .from('events')
      .select('id, name, kind, location, start_time')
      .eq('date', tomorrowDate);

    const hiddenTomorrow = await hiddenEventIds(supabase, now);
    const tagOf = (ev: { id: string }) => `eventReminder:${ev.id}:${tomorrowDate}`;
    const visible = ((cancelled && upcomingEvents || []) as any[]).filter((ev) => !hiddenTomorrow.has(ev.id) && !cancelled!.has(ev.id));
    const done = await firedTags(supabase, visible.map(tagOf));
    const pending = visible.filter((ev) => !done.has(tagOf(ev)));
    // Not read, here or below: nothing is marked, so the next run of this hour tells them.
    const registered = await registeredByEvent(supabase, pending.map((ev) => ev.id))
      .catch((err: unknown) => { cron.fail('event reminder: registrations not read', err); return null; });
    // Everyone's devices in one read; each event then takes its own runners' out of it.
    const devices = registered && await subscriptionsForAthletes([...new Set([...registered.values()].flat())], { orThrow: true })
      .catch((err: unknown) => { cron.fail('event reminder: devices not read', err); return null; });
    for (const ev of registered && devices ? pending : []) await stage(`event reminder: ${ev.id}`, async () => {
      const tag = tagOf(ev);
      const athleteIds = new Set(registered!.get(ev.id) ?? []);
      if (athleteIds.size === 0) { if (hour === 9) await markFired(tag, 0); return; }

      const subs = await ownDevices(tag, athleteIds, devices!);
      if (!subs) return;
      const push = (locale: NotificationLocale) => ({
        ...eventTomorrowCopy(locale, { name: ev.name, timeLabel: eventTimeLabel(locale, ev.start_time), location: ev.location }),
        url: `/dashboard/calendar/${ev.id}`,
        tag,
        category: 'events' as const,
      });
      const unified = await unifiedSendersOn();
      await sendEvent(tag, 'event_tomorrow', 'registered', push, [...athleteIds], async (started) => (unified
        ? await sendNotification('event_tomorrow', { devices: subs }, { push, onStart: started })
        : await legacyPush.localized(subs, push, started)).sent);
    });
  });

  // Daily 09:00 IL: remind athletes NOT YET registered that an event's
  // registration_deadline is tomorrow — the opposite audience of the
  // event-tomorrow reminder above (that one's for people already signed up;
  // this one's a last call for people who aren't). Optional field — most
  // events have no separate deadline from the event date itself, so this
  // is a no-op for them.
  if (eventsHour) await stage('registration deadlines', async () => {
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowDate = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
    const { data: closingEvents } = await supabase
      .from('events')
      .select('id, name')
      .eq('registration_deadline', tomorrowDate);

    const hiddenClosing = await hiddenEventIds(supabase, now);
    const tagOf = (ev: { id: string }) => `regDeadline:${ev.id}:${tomorrowDate}`;
    const visible = ((cancelled && closingEvents || []) as any[]).filter((ev) => !hiddenClosing.has(ev.id) && !cancelled!.has(ev.id));
    const done = await firedTags(supabase, visible.map(tagOf));
    const pending = visible.filter((ev) => !done.has(tagOf(ev)));
    // Whoever said "not coming" has answered: no last call for them.
    const registered = await answeredByEvent(supabase, pending.map((ev) => ev.id))
      .catch((err: unknown) => { cron.fail('registration deadline: registrations not read', err); return null; });
    // Not read: nothing is marked, so the next run of this hour tells them.
    const allIds = pending.length ? await allAthleteIds().catch((err: unknown) => { cron.fail('registration deadline: members not read', err); return null; }) : [];
    const audiences = !allIds || !registered ? [] : pending.map((ev) => {
      const registeredIds = new Set(registered.get(ev.id) ?? []);
      return { ev, notRegisteredIds: new Set(allIds.filter((id) => !registeredIds.has(id))) };
    });
    const devices = await subscriptionsForAthletes((allIds ?? []).filter((id) => audiences.some((a) => a.notRegisteredIds.has(id))), { orThrow: true })
      .catch((err: unknown) => { cron.fail('registration deadline: devices not read', err); return null; });
    for (const { ev, notRegisteredIds } of devices ? audiences : []) await stage(`registration deadline: ${ev.id}`, async () => {
      const tag = tagOf(ev);
      if (notRegisteredIds.size === 0) { if (hour === 9) await markFired(tag, 0); return; }

      const subs = await ownDevices(tag, notRegisteredIds, devices!);
      if (!subs) return;
      const push = (locale: NotificationLocale) => ({
        ...eventClosingCopy(locale, { name: ev.name }),
        url: `/dashboard/calendar/${ev.id}`,
        tag,
        category: 'events' as const,
      });
      const unified = await unifiedSendersOn();
      await sendEvent(tag, 'event_registration_closing', 'did not answer', push, [...notRegisteredIds], async (started) => (unified
        ? await sendNotification('event_registration_closing', { devices: subs }, { push, onStart: started })
        : await legacyPush.localized(subs, push, started)).sent);
    });
  });

  // Saturday 18:00 IL weekly report: the personalised "your last 7 days" push to
  // every athlete who ran in the window — km, runs, average pace — pointing at the
  // report card on their profile. Idempotent per Saturday via one ledger tag; all
  // per-athlete content is folded from one activities query.
  //
  // It used to be Sunday 19:00 over the Mon–Sun activity week. Moved on his call
  // ("make all 18:00") to Saturday evening, which forces the window to ROLL: the
  // activity week ends on Sunday, so a calendar-week report sent on Saturday would
  // be missing the last day of the week it claims to sum up. `buildLast7Report`
  // takes a trailing seven days ending today instead, which is complete whenever it
  // is sent — and is the same computation the profile card renders, so the push and
  // the screen it links to can never print two different numbers.
  //
  // One consequence, on purpose: this window and the leaderboard's "this week" are
  // no longer the same seven days. A run on Sunday evening lands in next Saturday's
  // report rather than falling out of both.
  //
  // Since 2026-10-19 it is "השבוע שלך" (lib/week-story): Saturday from 12:00, after the
  // long run, opening the week story in the feed instead of the profile card (Ofer:
  // "שבת מ12:00 עד ראשון ב20:00"). On Saturday the trailing seven days ARE Sunday to
  // Saturday, so the push and the story count the same days. Who did not run gets
  // nothing. The club's week goes on the feed as one post at the same time.
  if (weekday === 6 && hour >= 12 && hour < 20) {
    const reportTo = israelToday(now);              // today, the last day of the week
    const weekStart = addDaysToDateStr(reportTo, -6);
    await stage('weekly recap', async () => {
      // The weekly settings, for the club-wide push switch and each person's choices (below).
      // Its time is NOT applied: the week story is Saturday 12:00 to Sunday 20:00 by design.
      const weeklySettings = await readStorySettings('weekly');
      // Two weeks back, for "more than last week"; one day past the end for late runs.
      const readFrom = addDaysToDateStr(reportTo, -13);
      const readUntil = addDaysToDateStr(reportTo, 1);
      const tag = `report7:${reportTo}`;
      // Its "off" could not be read: it waits. Still not read at 20:00, the staff are told (below).
      const go = await mayRun(tag, overridesError);
      if (go && overrideFor(weekOverrides, weekStart, 'weekStory')?.off) {
        await markFired(tag, 0);
        fired.push(`${tag} → off this week`);
      } else if (go) {
        const { data: athletes, error: athletesError } = await supabase.from('athletes').select('id').eq('status', 'active');
        const ids = (athletes || []).map((a: { id: string }) => a.id);
        let totalSent: number | null = null; // null: nothing was sent by this run
        let claimed = false;
        let peopleError: unknown = athletesError;
        if (athletesError) cron.fail(`members not read: ${tag}`, athletesError);
        else if (ids.length > 0) {
          const acts = await fetchAllRows<ReportActivity & { athlete_id: string; id: string }>((a, b) => supabase
            .from('athlete_activities')
            .select('id, athlete_id, activity_type, start_time, distance, duration')
            .in('athlete_id', ids)
            .gte('start_time', readFrom)
            .lt('start_time', readUntil)
            .order('start_time').order('id').range(a, b));
          const byAthlete = new Map<string, ReportActivity[]>();
          for (const r of acts) {
            const arr = byAthlete.get(r.athlete_id) || [];
            arr.push(r);
            byAthlete.set(r.athlete_id, arr);
          }
          // This week's records, by runner (the record alerts, as the story reads them).
          const { data: recRows } = await supabase.from('scheduled_notifications').select('audience_id, url')
            .eq('kind', 'record').gte('last_sent_at', `${weekStart}T00:00:00`);
          const records = new Map<string, string[]>();
          for (const r of (recRows || []) as Array<{ audience_id: string | null; url: string | null }>) {
            const rec = parseRecordUrl(r.url);
            if (!r.audience_id || !rec) continue;
            records.set(r.audience_id, [...(records.get(r.audience_id) || []), BUCKET_LABEL[rec.bucket] ?? rec.bucket]);
          }
          const per = new Map<string, { report: Last7Report; numbers: WeekNumbers }>();
          for (const [athleteId, list] of byAthlete) {
            const report = buildLast7Report(list, reportTo);
            if (reportIsEmpty(report)) continue;
            const before = buildLast7Report(list, addDaysToDateStr(reportTo, -7));
            per.set(athleteId, {
              report,
              numbers: {
                km: Math.round(report.km * 10) / 10, runs: report.runs, seconds: report.seconds,
                dayKm: [], lastWeekKm: reportIsEmpty(before) ? null : before.km,
                // The plan share needs each runner's plan: the story shows it, the push does not.
                planShare: null, sessionsDone: null, sessionsPlanned: null,
                records: (records.get(athleteId) || []).map((label) => ({ label, seconds: 0, previous: null })),
                packRank: null,
              },
            });
          }
          // THE STORIES GATE (migration 156): only athletes the weekly feature is open
          // to get the push — testers while it is in testing, nobody while it is off,
          // paused, or the settings can't be read. Fails closed.
          const gated = await storyGateMany('weekly', Array.from(per.keys()));
          // Per person (story_instances, period = this Saturday): skipped, off, or no push — and the club-wide push switch.
          const { map: weeklyInst } = await readInstances(supabase, 'weekly', [reportTo]).catch(() => ({ map: new Map() }));
          const runnerIds = Array.from(per.keys()).filter((id) => {
            if (!gated.has(id)) return false;
            if (!weeklySettings) return true;
            const e = effectiveFor(weeklySettings, reportTo, weeklyInst.get(`${id}:${reportTo}`) ?? null);
            return e.on && e.sendPush;
          });
          const allSubs = await subscriptionsForAthletes(runnerIds, { orThrow: true }).catch((err: unknown) => {
            cron.fail(`devices not read: ${tag}`, err);
            peopleError = err;
            return [];
          });
          const unified = await unifiedSendersOn();
          const subsByAthlete = new Map<string, typeof allSubs>();
          for (const s of allSubs) {
            const arr = subsByAthlete.get(s.athlete_id) || [];
            arr.push(s);
            subsByAthlete.set(s.athlete_id, arr);
          }
          // Up to NOTIFY_FANOUT_CONCURRENCY runners at a time (the notifyAthletes cap), not every
          // runner at once: each send repeats its locale, maintenance, category and quiet reads.
          // pool() tries every runner even after one throws and rethrows the first, as Promise.all did.
          const sendAll = async (started: () => void) => (await pool(
            runnerIds, NOTIFY_FANOUT_CONCURRENCY, async (athleteId) => {
              const { report, numbers } = per.get(athleteId)!;
              const subs = subsByAthlete.get(athleteId) || [];
              if (subs.length === 0) return 0;
              const paceStr = report.paceSeconds ? formatReportPace(report.paceSeconds) : null;
              const push = (locale: NotificationLocale) => ({
                ...(locale === 'he' ? storyPushCopy(numbers) : weeklyRecapCopy(locale, { km: numbers.km, runs: report.runs, pace: paceStr })),
                url: '/feed?weekStory=1',
                tag,
                // S21: the recap's own switch. The phone still gets the kind it always got (lib/apns.ts falls back to the category).
                kind: RECAP_PHONE_KIND,
                category: 'week_summary' as const,
              });
              // notif_unified_senders (d0112): one personal push per runner, to that runner's devices.
              const { sent } = unified
                ? await sendNotification('weekly_report', { devices: subs }, { push, onStart: started })
                : await legacyPush.localized(subs, push, started);
              return sent;
            },
          )).reduce((a, b) => a + b, 0);
          if (!peopleError) { claimed = true; totalSent = await sendOnce(tag, sendAll); }
        }
        // Not read is not "no members": left unmarked, the next run sends it.
        if (!peopleError && !claimed) await markFired(tag, 0); // nobody to tell
        if (peopleError || !claimed || totalSent !== null) fired.push(peopleError ? `${tag} → waits, not read` : `${tag} → ${totalSent ?? 0}`);
      }
    });
    const postTag = `clubweek:${reportTo}`;
    if ((await already(postTag)) === false) {
      try {
        const w = { weekStart, weekEnd: reportTo };
        const c = await clubWeek(supabase, w);
        const { data: dup, error: dupError } = await supabase.from('feed_items').select('id')
          .eq('payload->>kind', CLUB_WEEK_KIND).eq('payload->>weekEnd', reportTo).limit(1);
        if (dupError) throw dupError; // it would be posted twice
        // A post that throws gives the row back: `dup` above stops a second one, had it been written after all.
        const done = await sendOnce(postTag, async () => {
          if (c.runners > 1 && !(dup && dup.length)) {
            await publishClubPost(supabase, { body: clubWeekBody(c), payload: { kind: CLUB_WEEK_KIND, ...w, ...c } });
          }
          return 0;
        });
        if (done !== null) fired.push(`${postTag} → ${c.runners > 1 ? 'posted' : 'quiet'}`);
      } catch (err) {
        cron.fail('club week post', err);
      }
    }
  }

  // Question 68 (switch club_week_post_sunday, off = one read): the same post once more on Sunday morning, with the whole week.
  if (weekday === 0 && hour >= SUNDAY_POST_HOURS[0] && hour < SUNDAY_POST_HOURS[1]) {
    const weekEnd = addDaysToDateStr(israelToday(now), -1);
    const tag = `clubweek-sunday:${weekEnd}`;
    try {
      if ((await already(tag)) === false) {
        const done = await refreshClubPost(supabase, weekEnd);
        if (done !== 'off') {
          await markFired(tag, 0);
          fired.push(`${tag} → ${done}`);
        }
      }
    } catch (err) {
      cron.fail('club week post, Sunday', err);
    }
  }

  // ── Health check: has ANYTHING synced? ───────────────────────────────────
  // Not "is Garmin up" — nobody can answer that from here — but the observable
  // consequence, which is the same signal the Control Room shows: zero rows in
  // athlete_activities for a whole day. That state has happened before and was
  // only ever noticed by a person wondering why the feed looked stale, which for
  // a club whose entire input is other systems is far too late.
  //
  // Once daily at 09:00 Israel, gated by its own ledger tag so a re-run of the
  // same hour can't send twice. Deliberately not hourly: a stalled sync is still
  // stalled an hour later and the alert would say the same thing 24 times.
  if (hour === SYNC_CHECK_HOUR) {
    const tag = `sync-stalled-${israelToday(now)}`;
    const check = tickLedger(reads, cron.fail, SYNC_CHECK_ROWS);
    try {
      if ((await check.already(tag)) === false) {
        const since = new Date(Date.now() - SYNC_STALE_HOURS * 3_600_000).toISOString();
        const { count: recent, error: recentError } = await supabase
          .from('athlete_activities')
          .select('id', { count: 'exact', head: true })
          .gte('created_at', since);
        // Only an actual zero alarms. A query error is unknown, not empty, and
        // "we couldn't check" must never be reported as "nothing arrived" — nor as
        // "checked": the next tick of this hour checks again.
        if (recentError) throw recentError;
        if ((recent ?? 0) === 0) {
          const sent = await check.sendOnce(tag, (started) => tellStaff({
            kind: 'sync_stalled',
            url: '/dashboard',
            tag,
            category: 'management',
            pushOnly: true,
            copy: (locale) => syncStalledCopy(locale, { hours: SYNC_STALE_HOURS }),
            onStart: started,
          }));
          if (sent !== null) fired.push(tag);
        } else {
          // The row records that the CHECK ran today, which is what keeps a healthy
          // day from re-checking on every subsequent tick within the hour.
          await check.markFired(tag, 0);
        }
      }
    } catch (err) {
      cron.fail('sync check', err);
    }

    // Own deletions that were cut off and nobody was told (lib/account/left-open.ts; `deletion_left_open_notice`, off).
    // In the same hour, so once a day while there are any, and outside the usual quiet hours. Not read = no notice.
    try {
      const open = await selfDeletionsLeftOpen(reads, now);
      const openTag = `deletionLeftOpen:${israelToday(now)}`;
      if (open && (await already(openTag)) === false) {
        const sent = await sendOnce(openTag, (started) => tellStaff({
          kind: 'account_delete_request', url: '/dashboard/settings', tag: 'account-deletions-left-open', category: 'management',
          copy: (locale) => leftOpenCopy(locale, open), onStart: started,
        }));
        if (sent !== null) fired.push(openTag);
      }
    } catch (err) {
      cron.fail('own deletions left open', withoutText(err));
    }
  }

  // ── "Your report was fixed", driven by the state and not by the click ────
  // Runs on every tick, and in steady state that is one indexed query that finds
  // nothing. See lib/feedback-notify.ts: the notification has existed for weeks
  // and had fired twice, because reports get closed by pasted SQL rather than
  // through PATCH /api/feedback. This is what makes the closing itself the
  // trigger, whoever does it and however (9a818a94).
  // The quality session's photo folder: made the evening before, published from
  // once photos are in (lib/quality-session/photos-server.ts). Never fails the tick.
  try {
    fired.push(...(await runSessionPhotoFolders(supabase, now)));
  } catch (err) {
    cron.fail('session photo folders', err);
  }
  // …and after its last look at a day, 15:00 the next, the folder's link is for viewing only (`photo_folder_closes`, off).
  try {
    fired.push(...(await closeDayFolders(supabase, now)));
  } catch (err) {
    cron.fail('session photo folders closing', err);
  }

  // How many members, sign-ups and versions, for the owner's monitoring screen (lib/monitor/club-counts): numbers only.
  after(() => reportClubCounts(supabase));

  // "מדרגות במספרים" kept warm (lib/club-numbers/access): recomputed when 10+ minutes old, after the
  // reply, so the admin's home never waits on the year's runs. Never fails the tick.
  after(async () => {
    try {
      const { ageGroupsSwitch, readSnapshot, snapshotKey, writeSnapshot } = await import('@/lib/club-numbers/access');
      const runsOnce = await (await import('@/lib/club/runs-once')).runsOnceOn(supabase);
      const key = snapshotKey(null, runsOnce);
      const snap = await readSnapshot(supabase, key);
      if (!snap || Date.now() - snap.at > 10 * 60_000) {
        const { loadClubNumbers } = await import('@/lib/club-numbers/server');
        await writeSnapshot(supabase, await loadClubNumbers(supabase, undefined, undefined, (await ageGroupsSwitch(supabase)) === 'on', runsOnce), key);
      }
    } catch (err) { cron.fail('club numbers refresh', err); } // after the reply: logged, not in the summary
  });

  // null in the answer: the stage stopped (named in `errors`).
  let resolvedReports: Awaited<ReturnType<typeof reconcileResolvedReports>> | null = null;
  await stage('resolved reports', async () => {
    const r = resolvedReports = await reconcileResolvedReports(supabase, now);
    if (r.sent) fired.push(`reviewResolved → ${r.sent}`);
  });

  // ── The 15-minute setup snapshot ─────────────────────────────────────────
  // Runs on every tick (the window is minutes wide, not hours), and is OFF until
  // somebody turns it on — see runSetupSnapshots.
  let setupSnapshot: Awaited<ReturnType<typeof runSetupSnapshots>> | null = null;
  await stage('setup snapshot', async () => {
    const r = setupSnapshot = await runSetupSnapshots(supabase, now);
    if (r.sent) fired.push(`setupSnapshot → ${r.sent}`);
  });

  // ── Patrick worker watchdog: one push to the owner per outage, one on recovery ──
  try {
    const { runPatrickWatchdog } = await import('@/lib/patrick/watchdog');
    const w = await runPatrickWatchdog(supabase, now);
    if (w) fired.push(`patrickWorker → ${w}`);
  } catch (err) {
    cron.fail('patrick watchdog', err);
  }

  // ── הזמנת פודיום (lib/podium/notify): "open", "closes tomorrow", "closed" — each once ──
  try {
    const { runPodiumPushes } = await import('@/lib/podium/notify');
    fired.push(...(await runPodiumPushes(supabase, now)));
  } catch (err) {
    cron.fail('podium pushes', err);
  }

  // ── The week's planned polls (lib/week-setup/planned-polls) ─────────────────
  // Written on the Saturday screen with the moment they go out; sent here when it comes —
  // "with the day-before notification" is half an hour before it, so a club poll rides
  // inside "מגיעים מחר?" (Stage 1 claims it). Steady state: one read that finds nothing due.
  try {
    const polls = await sendDuePolls(supabase, now);
    if (polls) fired.push(`plannedPolls → ${polls}`);
  } catch (err) {
    cron.fail('planned polls', err);
  }

  // ── Race day: official chip times from the organizer (lib/race-live/official-results*.ts) ──
  // OFF unless the `race_official_results` feature has a club row on; then only inside the results
  // window (race_start_at + 2:45 → + 7:45), at most one request per bib per round, ≤ ~20 s of this tick.
  // Staff get one push per finisher; members get nothing from here. Never fails the tick.
  try {
    const { runOfficialResults } = await import('@/lib/race-live/official-results-server');
    const official = await runOfficialResults(supabase, { nowMs: now.getTime() });
    for (const ev of official.events) {
      if (ev.ran || ev.error) fired.push(`raceOfficial:${ev.eventId} → asked ${ev.asked}, written ${ev.written.length}${ev.error ? `, stopped: ${ev.error}` : ''}`);
    }
  } catch (err) {
    cron.fail('race official results', err);
  }

  // ── "לא טופל" (T120, lib/academy/ask-coach-unhandled*): an ask-coach message unanswered for
  // ASK_COACH_LEADER_REMINDER_HOURS reminds the trainee's coaches, and a day later the leader of their pack: one push each an evening, once per question (ledger).
  // OFF unless `ask_coach_unhandled` has a club row on. Never fails the tick.
  try {
    const { runAskCoachLeaderReminders } = await import('@/lib/academy/ask-coach-unhandled-server');
    const n = await runAskCoachLeaderReminders(supabase, now, { already, claimFired, releaseFired, markFired });
    if (n) fired.push(`askCoachUnhandled → ${n}`);
  } catch (err) {
    cron.fail('ask-coach unhandled', err);
  }

  // ── Planned runs missed in a row (lib/academy/missed-streak*): at 10:00, one message a day to the trainee's own academy
  // coaches. OFF: it needs the academy's setting `missedStreak.on` and `academy_missed_streak`. Never fails the tick.
  if (hour === 10) {
    try {
      const { runMissedStreakPush } = await import('@/lib/academy/missed-streak-server');
      const n = await runMissedStreakPush(supabase, now, { already, claimFired, releaseFired, markFired });
      if (n) fired.push(`missedStreak → ${n}`);
    } catch (err) {
      cron.fail('missed streak', err);
    }
    // The same to the leader of a pack, a count of their own pack. OFF: `missed_streak_leaders`, on top of the setting.
    try {
      const { runMissedStreakLeadersPush } = await import('@/lib/academy/missed-streak-leaders-server');
      const n = await runMissedStreakLeadersPush(supabase, now, { already, claimFired, releaseFired, markFired });
      if (n) fired.push(`missedStreakLeaders → ${n}`);
    } catch (err) {
      cron.fail('missed streak leaders', err);
    }
  }

  // ── A trainee's Garmin link broke (lib/academy/link-broken-server.ts): once an hour by day, to their own academy coaches,
  // once for each break. OFF: `coach_garmin_link_broken`.
  if (minute < 5) {
    try {
      const { runLinkBrokenPush } = await import('@/lib/academy/link-broken-server');
      const n = await runLinkBrokenPush(supabase, now, { claimFired, releaseFired, markFired });
      if (n) fired.push(`linkBroken → ${n}`);
    } catch (err) {
      cron.fail('garmin link broken', err);
    }
  }

  // ── The academy's test reminders ─────────────────────────────────────────
  // The two rows a confirmed test invitation arms (migration 112). Beside the
  // broadcast scanner below rather than inside it, because the follow-up — "we
  // have no result for your test" — must be re-checked against the invitation in
  // the instant before it goes out, and a scheduled row cannot carry a condition.
  // Steady state is one indexed query that finds nothing.
  // ── The approved applicant who never came in (lib/onboarding/join-reminder) ──
  // Through the 10:00 hour (the ledger keeps it to one per person), 48 hours after approval.
  // ── Still waiting for approval after a day (lib/onboarding/pending-reminder) ──
  // Every morning at 09:00 while anyone has waited over 24 hours; one push per day.

  // ── Pain alerts a failed request left open (lib/feedback/pain-alert-job; off behind notif_pain_alert_job) ──
  try {
    const open = await runOpenPainAlerts(supabase, now);
    if (open.sent || open.missed) fired.push(`painAlerts → ${open.sent} sent, ${open.missed} still open`);
  } catch (err) {
    cron.fail('open pain alerts', err);
  }

  // ── Pain-report follow-ups (lib/feedback/followups-server, migration 191) ──
  // 09:00 Israel: "how is it today?" on the cadence in lib/feedback/pain.ts; after
  // 14 days the runner's coaches are told once instead. A pre-191 DB finds nothing.
  if (hour === 9) {
    try {
      const pain = await runPainFollowups(supabase, now);
      if (pain.asked || pain.escalated) fired.push(`painFollowup → ${pain.asked} asked, ${pain.escalated} escalated`);
    } catch (err) {
      cron.fail('pain follow-ups', err);
    }
  }

  if (hour === 9) {
    try {
      const waiting = await runPendingReminders(supabase, now, { already, markFired, sendOnce });
      if (waiting) fired.push(`pendingReminder → ${waiting}`);
    } catch (err) {
      cron.fail('pending reminders', err);
    }
  }

  // …and at 19:00 again, escalated (email too), for anyone waiting past two days.
  if (hour === 19) {
    try {
      const waiting = await runPendingReminders(supabase, now, { already, markFired, sendOnce }, 'evening');
      if (waiting) fired.push(`pendingReminder:evening → ${waiting}`);
    } catch (err) {
      cron.fail('evening pending reminders', err);
    }
  }

  // The mail after a "no", once it can no longer be taken back (lib/onboarding/declined-mail; flag signup_rejection_mail, off).
  try {
    const told = await runDeclinedMails(supabase, now);
    if (told) fired.push(`declinedMail → ${told}`);
  } catch (err) {
    cron.fail('declined mails', err);
  }

  // Somebody joined a pack: to its leader, who asked to be told (lib/packs/welcome-server; flag pack_leader_welcome, off).
  if (hour >= JOIN_PUSH_HOURS.from && hour <= JOIN_PUSH_HOURS.to) {
    try {
      const told = await runPackJoinPushes(supabase, now);
      if (told) fired.push(`packJoin → ${told}`);
    } catch (err) {
      cron.fail('pack join', err);
    }
  }

  // Somebody joined a pack: one line in its chat (lib/group-chat/joined-line; flag pack_chat_joined_line, off).
  try {
    const { runJoinedLines } = await import('@/lib/group-chat/joined-line');
    const lines = await runJoinedLines(supabase as never, now);
    if (lines) fired.push(`packJoinedLine → ${lines}`);
  } catch (err) {
    cron.fail('pack joined line', err);
  }

  // The rooms of the pack chat hold the people of the pack (lib/group-chat/keep-right; flag pack_chat_hourly_right, off, and only while native_pack_chat is on for somebody). Once an hour.
  if (now.getUTCMinutes() < 5) {
    try {
      const { keepPackChatsRight } = await import('@/lib/group-chat/keep-right');
      const right = await keepPackChatsRight(supabase as never, now);
      if (right) fired.push(`packChatRooms → ${right}`);
    } catch (err) {
      cron.fail('pack chat rooms', err);
    }
  }

  // Approved yesterday or earlier and no runs can reach us: one reminder, ever (flag no_source_nudge, off).
  if (hour === NO_SOURCE_NUDGE_HOUR) {
    try {
      const nudged = await runNoSourceNudge(supabase, now);
      if (nudged) fired.push(`noSourceNudge → ${nudged}`);
    } catch (err) {
      cron.fail('no-source nudge', err);
    }
  }

  if (hour === 10) {
    try {
      const reminded = await runJoinReminders(supabase, now, { already, sendOnce });
      if (reminded) fired.push(`joinReminder → ${reminded}`);
    } catch (err) {
      cron.fail('join reminders', err);
    }
    // The academy's two on the way in: the details form, the install (lib/academy/onboarding-reminders).
    try {
      const academy = await runAcademyOnboardingReminders(supabase, now, { already, sendOnce });
      if (academy.form || academy.install) fired.push(`academyReminders → form ${academy.form}, install ${academy.install}`);
    } catch (err) {
      cron.fail('academy reminders', err);
    }
  }

  // The quality session (lib/quality-session): at 7:30 on a morning the PLAN calls
  // intervals / tempo / fartlek — not the team days above — one push saying the
  // morning's runs are there to pick from and share. Once per day by the ledger,
  // and no follow-ups: the screen keeps itself current. To everyone the screen
  // opens for — super users (the admin account too) and the "אינסטגרם" switch (qualitySessionRecipientIds). Any tick from 7:30 on sends it, so a missed one only
  // delays it five minutes. Since 10-23 it waits until most of the morning's runners are done
  // (by 10:00 at the latest), and the feed row stays all day.
  if (hour * 60 + minute >= PUSH_AT && hour < 14) {
    const today = israelToday(now);
    const tag = `qualitySession:${today}`;
    try {
      // Not before most of those coming are done (model.ts pushReady, by 10:00 at the latest).
      if ((await already(tag)) === false && (await qualityPushReady(supabase, today, hour * 60 + minute))) {
        const push = await qualityPush(supabase, today);
        if (push) {
          const ids = await qualitySessionRecipientIds(supabase, SUPER_USER_EMAIL);
          // The same push per recipient, through the fan-out (lib/push notifyAthletes): their
          // languages in one read, up to 10 in flight, instead of one recipient after another.
          const told = await sendOnce(tag, async (started) => {
            const sent = await notifyAthletes(ids.map((athleteId) => ({
              athleteId,
              kind: 'quality_session',
              url: `/dashboard/quality-session?date=${today}`,
              tag,
              ...push,
            })));
            // A send that throws fails the stage. When nobody was told the next run tries again; when somebody was, it does not.
            if (sent.some((r) => r.status === 'fulfilled')) started();
            const failedSend = sent.find((r) => r.status === 'rejected');
            if (failedSend) throw failedSend.reason;
            return ids.length;
          });
          if (told !== null) fired.push(`${tag} → ${told}`);
        }
        // Not a quality day: nothing is written, so a plan uploaded at 8:00 still gets its push.
      }
    } catch (err) {
      cron.fail('quality session push', err);
    }
  }

  // Item 159: the runs that arrived before 07:30, or could not be read when they did. Nobody
  // waits unless `feedback_quality_hour` is on for them.
  try {
    const asked = await askWaitingRuns(supabase, now);
    if (asked) fired.push(`qualityQuestion → ${asked}`);
  } catch (err) {
    cron.fail('quality questions', err);
  }

  // Items 159-161: 08:00, the numbers of yesterday's marked workout, to the coaches and managers. Behind `quality_morning_summary`.
  try {
    const told = await runQualityMorningSummary(supabase, now);
    if (told) fired.push(`qualitySummary → ${told}`);
  } catch (err) {
    cron.fail('quality morning summary', err);
  }

  // Pushes that did not SHOW (lib/push-deliveries, migration 171; Ofer 10-23: "we cannot
  // allow it to not arrive and fall on the way"). Three rules, each told once:
  //  1. an important staff push that one of its people did not confirm within 10 minutes;
  //  2. at 09:00, who has had every push go unshown for two days (a dead phone);
  //  3. nothing shown at all in the last 30 minutes of 20+ — by mail too, since a push won't come.
  // To the club owner (SUPER_USER_EMAIL), never about these alerts themselves.
  try {
    const { readDeliveries, groupByPush, silentPeople, tally, SELF_KIND, stateOf, pushHealthSince, importantToConfirm, lastHalfHour } = await import('@/lib/push-deliveries');
    // Two days back only when rule 2 runs (09:00); rules 1 and 3 look at under an hour (pushHealthSince).
    const rows = await readDeliveries(supabase, pushHealthSince(now, hour));
    const { data: ownerRow } = rows ? await supabase.from('athletes').select('id').eq('email', SUPER_USER_EMAIL).maybeSingle() : { data: null };
    const owner = (ownerRow as { id?: string } | null)?.id;
    if (rows && owner) {
      const judged = rows.filter((r) => r.kind !== SELF_KIND);
      const nameOf = async (ids: string[]) => {
        const { data } = ids.length ? await supabase.from('athletes').select('id, name').in('id', ids) : { data: [] };
        return new Map(((data || []) as { id: string; name: string | null }[]).map((a) => [a.id, (a.name || '').split(' ')[0] || '—']));
      };
      // 1 — important pushes, 10 to 60 minutes old, with someone who did not see them.
      const nowMs = now.getTime();
      const fresh = importantToConfirm(judged, nowMs);
      const unseen = groupByPush(fresh).filter((g) => g.tally.notShown);
      const told = await firedTags(supabase, unseen.map((g) => `pushHealth:${g.nid}`));
      const toTell = unseen.filter((g) => !told.has(`pushHealth:${g.nid}`)).map((g) => ({
        g,
        missed: [...new Set(fresh.filter((r) => r.nid === g.nid && stateOf(r, nowMs) === 'not_shown').map((r) => r.athlete_id).filter(Boolean))] as string[],
      }));
      const names = await nameOf([...new Set(toTell.flatMap((t) => t.missed))]);
      for (const { g, missed } of toTell) {
        const tag = `pushHealth:${g.nid}`;
        if ((await already(tag)) !== false) continue; // `firedTags` answers "none" when it was not read
        const said = await sendOnce(tag, async (started) => {
          started();
          await notifyAthlete({ athleteId: owner, kind: SELF_KIND, url: `/dashboard/push-health?nid=${g.nid}`, tag,
            title: '⚠️ התראה לא הוצגה',
            body: `"${g.title}" הוצגה אצל ${g.tally.shown} מתוך ${g.tally.shown + g.tally.notShown}. לא אישרו: ${missed.map((id) => names.get(id)).join(', ')}.` });
          return 1;
        });
        if (said !== null) fired.push(`${tag} → owner`);
      }
      // 2 — at 09:00, the people whose phones show nothing.
      if (hour === 9) {
        const tag = `pushHealthSilent:${israelToday(now)}`;
        const silent = silentPeople(judged, 3, nowMs);
        if (silent.length && (await already(tag)) === false) {
          const names = await nameOf(silent.map((x) => x.athleteId));
          const said = await sendOnce(tag, async (started) => {
            started();
            await notifyAthlete({ athleteId: owner, kind: SELF_KIND, url: '/dashboard/push-health', tag,
              title: `⚠️ ${silent.length === 1 ? 'טלפון אחד לא מציג' : `${silent.length} טלפונים לא מציגים`} התראות`,
              body: `${silent.map((x) => `${names.get(x.athleteId)} (${x.unshown})`).join(', ')} — אפל מקבלת, הטלפון לא מראה. פתיחה אחת של האפליקציה בדרך כלל מתקנת.` });
            return silent.length;
          });
          if (said !== null) fired.push(`${tag} → ${silent.length}`);
        }
      }
      // 3 — nothing shown at all.
      const half = lastHalfHour(judged, nowMs);
      const t = tally(half, nowMs);
      if (t.accepted >= 20 && t.shown === 0) {
        const { runPushDownAlarm } = await import('@/lib/push-down-alarm');
        const told = await runPushDownAlarm({
          day: israelToday(now), to: SUPER_USER_EMAIL, inLedger,
          // Written after the mail or the push went, so the row is a finished one from the start.
          claimFired: async (t) => { if (!(await claimFired(t))) return false; await markFired(t, 1); return true; },
          counts: { sent: t.sent, accepted: t.accepted, shown: t.shown, minutes: 30 },
          push: (tag, mailed) => notifyAthlete({ athleteId: owner, kind: SELF_KIND, url: '/dashboard/push-health', tag,
            title: '⚠️ התראות לא מוצגות', body: `0 מתוך ${t.accepted} הוצגו בחצי השעה האחרונה.${mailed ? ' נשלח גם מייל.' : ''}` }),
          fail: (err) => cron.fail('push down alarm', err),
        });
        if (told) fired.push(told);
      }
    }
  } catch (err) {
    cron.fail('push health', err);
  }

  // אלופי המדרגות: every result goes through an admin (Ofer 10-20). Once a day at 20:00,
  // when a race-day run from the last two days waits for approval, staff get one push.
  if (hour === 20) {
    const tag = `championsPending:${israelToday(now)}`;
    try {
      if ((await already(tag)) === false) {
        const { readSuggestions } = await import('@/lib/champions/server');
        const { data: used, error: usedErr } = await supabase.from('race_results').select('activity_id').not('activity_id', 'is', null);
        if (usedErr) throw usedErr; // not read is not "nothing waits": the next run of this hour asks again
        const waiting = await readSuggestions(supabase, new Set(((used || []) as { activity_id: string }[]).map((r) => r.activity_id)));
        const fresh = waiting.filter((w) => w.raceDate >= addDays(israelToday(now), -2));
        let sent: number | null = 0;
        if (fresh.length) {
          sent = await sendOnce(tag, (started) => tellStaff({
            kind: 'champions_pending', url: '/dashboard/records', tag: 'champions-pending', category: 'management',
            copy: (locale) => championsPendingCopy(locale, { count: waiting.length }),
            onStart: started,
          }));
        } else await markFired(tag, 0);
        if (sent) fired.push(`${tag} → ${sent}`);
      }
    } catch (err) {
      cron.fail('champions pending push', err);
    }
  }

  // A result that has waited three days for an admin (club_result_approval, off): one reminder per result, at 10:00.
  if (hour === 10) await stage('result approvals', async () => {
    const tag = `resultApprovals:${israelToday(now)}`;
    if ((await already(tag)) !== false) return;
    const { remindAdmins } = await import('@/lib/result-approval/notify');
    let count = 0;
    const sent = await sendOnce(tag, async (started) => {
      let told = 0;
      count = await remindAdmins(supabase, now, async (opts) => (told = await tellStaff({ ...opts, onStart: () => { started(); opts.onStart?.(); } })));
      return told;
    });
    if (sent) fired.push(`${tag} → ${count}`);
  });

  // From 06:00, on every tick: a club post on the feed for each member whose birthday it is
  // (lib/feed/birthday.ts) — likes and comments reach them like on their own post. Every
  // tick, not once a day: a person's time can be moved later by hand (story_instances), and
  // publishBirthdayPosts posts each one once (an existing row, even a deleted one, stops it).
  if (hour >= 6) {
    try {
      const n = await publishBirthdayPosts(supabase, israelToday(now), now);
      if (n) fired.push(`birthdayPosts:${israelToday(now)} → ${n}`);
    } catch (err) {
      cron.fail('birthday posts', err);
    }
  }

  // The birthday and annual stories (lib/stories/runners.ts), on EVERY tick: each person's
  // publish time can differ (an override: 07:30, "דחה למחר"), so there is no once-a-day
  // tag here. THE STORIES GATE decides who; the story_instances claim (pushed_at) makes a
  // tick that runs twice send once. Both are closed while their feature is 'off'.
  if (hour >= 6) {
    try {
      const n = await runBirthdayStoryPushes(supabase, now, { already, sendOnce });
      if (n) fired.push(`story:birthday → ${n}`);
    } catch (err) {
      cron.fail('birthday story push', err);
    }
  }
  try {
    const n = await runAnnualStoryPushes(supabase, now, { already, sendOnce });
    if (n) fired.push(`story:annual → ${n}`);
  } catch (err) {
    cron.fail('annual story push', err);
  }

  // 20:00, once a night: runners whose session for tomorrow was sent and is not on their
  // watch, for a reason they can fix, hear about it once (lib/watch/evening-reminder.ts).
  if (hour === 20) {
    const tag = `watchEvening:${israelToday(now)}`;
    try {
      if ((await already(tag)) === false) {
        const n = await sendEveningWatchReminders(supabase, now, () => claimFired(tag));
        if (n !== null) { await markFired(tag, n); fired.push(`${tag} → ${n}`); }
      }
    } catch (err) {
      cron.fail('evening watch reminder', err);
    }
  }

  // 20:00: tomorrow's "לרוץ ביחד" runs — everyone going hears when and where (2026-10-19).
  if (hour === 20) {
    const tag = `meetupEvening:${israelToday(now)}`;
    try {
      if ((await already(tag)) === false) {
        const n = await sendMeetupReminders(supabase, addDaysToDateStr(israelToday(now), 1), () => claimFired(tag));
        if (n !== null) { await markFired(tag, n); fired.push(`${tag} → ${n}`); }
      }
    } catch (err) {
      cron.fail('meetup reminders', err);
    }
  }

  {
    // Run together v3 (migration 190): T−60 push and group-run links.
    // Every tick; each job is idempotent. Pre-190 the column reads fail and are swallowed.
    // No automatic chat purge: no retention policy was approved, so no scheduled job may
    // hard-delete run_meetup_messages. purgeExpiredChats stays in together-cron.ts but is
    // NOT called from here (pinned by cronTickNoChatPurge.test.ts).
    try {
      const { sendSoonReminders, linkGroupRuns } = await import('@/lib/runs/together-cron');
      const nowIl = { date: israelToday(now), minute: hour * 60 + minute };
      const soon = await sendSoonReminders(supabase, nowIl);
      if (soon) fired.push(`meetupSoon → ${soon}`);
      if (minute < 5) {
        const linked = await linkGroupRuns(supabase, nowIl.date);
        if (linked) fired.push(`groupRuns → ${linked}`);
      }
    } catch (err) {
      cron.fail('run-together jobs', err);
    }
    // A cancelled run somebody was not told of. OFF: `cancelled_run_tell_rest`.
    try {
      const { tellRestOfCancelled } = await import('@/lib/runs/cancel-rest');
      const n = await tellRestOfCancelled(supabase, { date: israelToday(now), minute: hour * 60 + minute }, { claimFired, releaseFired, markFired });
      if (n) fired.push(`cancelRest → ${n}`);
    } catch (err) {
      cron.fail('cancelled run, the rest', err);
    }
  }

  // Never throws (lib/academy/testReminders-server.ts).
  const testReminders = await dispatchDueTestReminders(supabase, now.toISOString());
  if (testReminders.sent) fired.push(`academyTestReminders → ${testReminders.sent}`);
  if (testReminders.withheld) fired.push(`academyTestRemindersWithheld → ${testReminders.withheld}`);

  // The academy's morning reminder (screen 9): its own ledger, so a tick that runs twice
  // sends it once. Never throws (lib/academy/morning-reminder-server.ts).
  const morningReminders = await dispatchMorningReminders(supabase, now.toISOString());
  if (morningReminders.sent) fired.push(`academyMorningReminders → ${morningReminders.sent}`);

  // Weekly moments a coach SCHEDULED ("send at") whose time has come. Only scheduled ones: nothing is sent
  // on its own (academy doc p.1). Never throws (lib/academy/week-moments-server.ts).
  const weekMoments = await dispatchScheduledMoments(supabase, now.toISOString());
  if (weekMoments.sent) fired.push(`academyWeekMoments → ${weekMoments.sent}`);

  // b23: Sunday 07:00 Israel — the digest of each pack's chat for the plan week that closed last
  // night (Sunday-anchored: weekStart above is TODAY's Sunday, so the closed week is a week back).
  // Deterministic, no model call; skips packs already written, so the hour's ticks write once.
  // Never throws (lib/packs/week-summary-server.ts).
  if (isSummaryTick(weekday, hour)) {
    const packSummaries = await writePackWeekSummaries(supabase, shiftWeekStart(weekStart, -1));
    if (packSummaries.written) fired.push(`packWeekSummaries → ${packSummaries.written}`);
  }

  // The packs' evening maps (lib/evening-map, switch native_pack_evening_map, off), once an evening. Nothing is sent. Never throws.
  if (isEveningMapTick(hour, minute)) {
    const maps = await makeEveningMaps(supabase);
    if (maps.made) fired.push(`eveningMaps → ${maps.made}`);
    if (maps.failed) cron.fail('evening maps', new Error(`${maps.failed} not made`));
  }

  // T94b: the weekly summary push, per runner on THEIR range's last day at THEIR time
  // (lib/week-summary/sender.ts). Behind native_week_summary per runner, and a DRY RUN until
  // app_settings week_summary_push = 'on' — the outcomes ride in the response either way.
  let weekSummary: WeekSummaryRun | null = null;
  if (isWeekSummarySendDay(weekday)) {
    try {
      weekSummary = await runWeekSummaryPushes(supabase, now);
      if (weekSummary.sent) fired.push(`weekSummary → ${weekSummary.sent}`);
    } catch (err) {
      cron.fail('week summary', err);
    }
  }

  // ── Plan builder: scheduled publishes + Garmin backoff retries (lib/plan-builder) ──
  // Last: a long list may take all that is left of the run, and the other stages must not wait for it.
  try {
    const { runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
    fired.push(...(await runScheduledPlanPublishes(supabase, now, async (v) => {
      // Too late to send by itself: reported once per version and time, never published here.
      const tag = `planPublishLate:${v.id}:${v.publish_at}`;
      if ((await already(tag)) !== false || !(await claimFired(tag))) return;
      await markFired(tag, 0);
      cron.fail('plan publish late', new Error(`Scheduled plan for week ${v.week_start} is over ${LATE_PUBLISH_HOURS} h late and was not published`));
      Sentry.captureMessage('A scheduled plan is late and was not published', {
        level: 'warning', fingerprint: ['plan-publish-late', v.id], extra: { week: v.week_start, publishAt: v.publish_at, trainee: !!v.athlete_id },
      });
      fired.push(`planPublishLate ${v.week_start}`);
    }, startedAt + TICK_SEND_BUDGET_SEC * 1000)));
  } catch (err) {
    cron.fail('plan publishes', err);
  }
  // Item 153 (switch saturday_plan_push, off = one read): a week published with no choice at its round hour, and Saturday
  // 18:00. After the timed publishes, which tell their own.
  try {
    const { runPlanTelling } = await import('@/lib/plan-builder/week-told-clock');
    fired.push(...(await runPlanTelling(supabase, now, { until: startedAt + TICK_SEND_BUDGET_SEC * 1000, onFail: (what, err) => cron.fail(what, err) })));
  } catch (err) {
    cron.fail('plan telling', err);
  }

  // Item 145 (switch coach_plan_deadline, off = one read, on Friday 12:00-12:59 only): the coaches who still owe the coming week.
  try {
    const { runPlanDeadlinePush } = await import('@/lib/plan-builder/deadline-server');
    fired.push(...(await runPlanDeadlinePush(supabase, now, { already, sendOnce, markFired }, (what, err) => cron.fail(what, err))));
  } catch (err) {
    cron.fail('plan deadline', err);
  }

  // Admin scheduled/recurring notifications are NOT sent from here any more: their own
  // cron (/api/cron/notifications) runs every minute, and the two used to collide.

  // How close this tick ran to the 60s ceiling. Nothing measured this before, so
  // the timeout risk the weekly-recap comment above worries about was pure
  // speculation — and it matters, because a tick that dies at 60s in
  // the middle of a send leaves it unfinished: the claim stays, and who was not reached is not told. Vercel's
  // own request duration would cover the whole invocation, but only this number
  // is greppable next to `fired`, which is what says whether a slow tick was slow
  // because it actually sent something or slow for no reason.
  //
  // Almost every tick fires nothing and should be milliseconds; the expensive
  // ones are the Mon/Thu reminder hours and the Sunday recap. Logged always,
  // escalated past 60% so a trend shows up while there is still headroom to act,
  // rather than only once ticks start timing out.
  const durationMs = Date.now() - startedAt;
  const line = { durationMs, israel: { weekday, hour }, fired: fired.length };
  if (durationMs > 0.6 * 60_000) console.warn('[cron/tick] approaching maxDuration', line);
  else console.log('[cron/tick] done', line);

  // Also onto the lock row (migration 085), because the log line above turned out
  // to be unreadable: `vercel logs` only tails live, so there is no history to
  // fetch and the number was correct but invisible. This is the same value stored
  // where it can be queried — and the trend is the point, since a single sample
  // says nothing about whether the Sunday recap is creeping toward the ceiling.
  //
  // Awaited, not fire-and-forget. A serverless function is frozen once it returns
  // a response, so a floating promise here would be killed before the round trip
  // finished and the column would stay NULL on every healthy tick — which is the
  // one value that has to mean "did not finish". One PK-matched UPDATE against a
  // 60s budget is a rounding error; silently losing the metric is not. Swallowed
  // rather than thrown, because a metric must not turn a tick that already sent
  // its notifications into a cron Vercel reports as failed.
  // The error is *returned*, not thrown, so it has to be read — otherwise a
  // database that hasn't had 085 applied yet fails this silently forever.
  const { error: timingError } = await supabase
    .from('cron_tick_locks')
    .update({ duration_ms: durationMs, fired_count: fired.length })
    .eq('tick_at', tickAt);
  if (timingError) console.warn('[cron/tick] could not record timing:', errorCode(timingError));

  const errors = cron.finish({ fired: fired.length });
  const answer = { israel: { weekday, hour }, fired, resolvedReports, setupSnapshot, testReminders, morningReminders, weekSummary, durationMs, errors };
  // A stage that stopped still makes the run a failed one, as when it ended the whole run (lib/sentry/cron.ts, capture-5xx.ts).
  if (stopped.length) return NextResponse.json({ ok: false, error: `Stages stopped: ${stopped.join(', ')}`, ...answer }, { status: 500 });
  return NextResponse.json({ ok: true, ...answer });
}

// ═════════════════════════════════════════════════════════════════════════════
// THE 15-MINUTE SETUP SNAPSHOT
//
// A quarter of an hour after the app first opened for somebody, send them one
// message listing what is set up and what is not, each item marked. It is how the
// club SAMPLES whether a new member finished the process, without anybody having
// to sit and watch the entry queue.
//
// ⚠️ OFF BY DEFAULT, AND IT HAS TO BE ASKED FOR:
//   INSERT INTO app_settings (key, value) VALUES ('setup_snapshot', 'on');
// Until that row says exactly 'on', this runs in DRY mode: it finds the same
// candidates, computes the same channel and the same numbers, reports all of it
// in the tick's JSON — and sends nothing, and writes no ledger row. That is
// deliberate. This is the first thing in the app that messages a brand-new member
// unprompted, and it should be read in a response body by a person before it is
// read in an inbox by a runner. Flip the row to anything else to stop it again.
//
// Three guarantees, one each from setup-snapshot.ts:
//   · silence for anybody who finished (snapshotWorthSending)
//   · one channel, push or mail, never both (snapshotChannel)
//   · once ever, on a per-athlete ledger row (snapshotLedgerTag)
// ═════════════════════════════════════════════════════════════════════════════

const SNAPSHOT_SETTING_KEY = 'setup_snapshot';
/**
 * S93, off unless the row says exactly 'on'. On: a new member with only the iPhone app counts as
 * having push, so they get the push instead of the mail, or instead of nothing when there is no
 * real address. That is a wider send, so the owner turns it on, separately from the snapshot.
 */
const SNAPSHOT_IPHONE_KEY = 'setup_snapshot_iphone';

/** Same list the nudge route reads, and for the same reason — see SETUP_COLUMNS there. */
const SNAPSHOT_SETUP_COLUMNS =
  'garmin_auth, strava_auth, data_source, avatar_url, phone, birth_date, gender, shirt_size, shoe_size, group_id, active_shoe_id';

interface SnapshotOutcome {
  athleteId: string;
  name: string | null;
  channel: SnapshotChannel;
  doneCount: number;
  total: number;
  missing: string[];
  /** What actually happened — 'dry' means it was only computed. */
  result: 'sent' | 'emailed' | 'unreachable' | 'dry' | 'already' | 'complete' | 'failed';
}

async function runSetupSnapshots(
  supabase: ReturnType<typeof createServerClient>,
  now: Date,
): Promise<{ mode: 'live' | 'dry' | 'unavailable'; candidates: number; sent: number; outcomes: SnapshotOutcome[] }> {
  const { data: setting } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', SNAPSHOT_SETTING_KEY)
    .maybeSingle();
  const live = (setting?.value || '').trim().toLowerCase() === 'on';
  const mode: 'live' | 'dry' = live ? 'live' : 'dry';

  // The window, not an instant: the tick is every 5 minutes, so 15–25 gives each
  // arrival two chances without ever sending an hour late. See setup-snapshot.ts.
  const openedAfter = new Date(now.getTime() - SNAPSHOT_LATEST_MINUTES * 60_000).toISOString();
  const openedBefore = new Date(now.getTime() - SNAPSHOT_DELAY_MINUTES * 60_000).toISOString();

  // Kit sizes asked for separately (migration 100), like the nudge route: a
  // column that isn't migrated yet must not take the whole stage down with it.
  const base = `id, name, email, approved, first_seen_at, ${SNAPSHOT_SETUP_COLUMNS}`;
  const inWindow = (columns: string) =>
    supabase
      .from('athletes')
      .select(columns)
      .eq('status', 'active')
      .gte('first_seen_at', openedAfter)
      .lte('first_seen_at', openedBefore);

  let { data: rows, error } = await inWindow(`${base}, ${KIT_SIZE_COLUMNS_100}`);
  if (error) ({ data: rows, error } = await inWindow(base));
  // `first_seen_at` itself may not be migrated yet (102). That is not a failure to
  // report as empty — it is "we could not look", and it says so.
  if (error) return { mode: 'unavailable', candidates: 0, sent: 0, outcomes: [] };

  // The select list is built at runtime (the kit-size fallback above), so
  // supabase-js can't type the rows — named here instead of asserted field by field.
  type AthleteRow = Record<string, unknown> & {
    id: string;
    name?: string | null;
    email?: string | null;
    approved?: boolean | null;
    first_seen_at?: string | null;
  };
  const candidates = ((rows || []) as unknown as AthleteRow[]).filter((r) => r.approved !== false
    && snapshotDue({ firstSeenAt: r.first_seen_at ?? null }, now.getTime()));
  // Who has push and who was already told: one read each for everybody in the window.
  const ids = candidates.map((c) => c.id);
  const { data: iphoneRow } = ids.length
    ? await supabase.from('app_settings').select('value').eq('key', SNAPSHOT_IPHONE_KEY).maybeSingle()
    : { data: null };
  const iphone = String((iphoneRow as { value?: string | null } | null)?.value ?? '').trim().toLowerCase() === 'on';
  const [withPush, alreadyTold] = await Promise.all([
    athletesWithPush(supabase, ids, { iphone }),
    firedTags(supabase, ids.map(snapshotLedgerTag), 'setup_snapshot'),
  ]);
  const outcomes: SnapshotOutcome[] = [];
  let sent = 0;

  for (const athlete of candidates) {
    const athleteId = athlete.id as string;
    try {
      const hasPush = withPush.has(athleteId);

      const setup = computeSetupState({
        hasGarminAuth: !!athlete.garmin_auth,
        hasStravaAuth: !!athlete.strava_auth,
        dataSource: (athlete.data_source as string) || null,
        avatarUrl: (athlete.avatar_url as string) || null,
        phone: (athlete.phone as string) || null,
        birthDate: (athlete.birth_date as string) || null,
        gender: (athlete.gender as string) || null,
        shirtSize: (athlete.shirt_size as string) || null,
        ...kitSizeSetupInput(athlete as unknown as Record<string, unknown>),
        shoeSize: (athlete.shoe_size as string) || null,
        pushSubscriptions: hasPush ? 1 : 0,
        groupName: athlete.group_id ? 'set' : null,
        hasActiveShoe: !!athlete.active_shoe_id,
      });

      const rowsForMail = snapshotRows(setup);
      const missing = setup.tasks.filter((t) => !t.done).map((t) => t.key as string);
      const address = realEmail(athlete.email as string | null);
      const channel = snapshotChannel({ hasPush, email: address });
      const record = (result: SnapshotOutcome['result']) =>
        outcomes.push({
          athleteId,
          name: (athlete.name as string) || null,
          channel,
          doneCount: setup.doneCount,
          total: setup.totalCount,
          missing,
          result,
        });

      // Finished — say nothing. The one case where the right message is no message.
      if (!snapshotWorthSending(setup)) { record('complete'); continue; }
      if (channel === 'none') { record('unreachable'); continue; }

      const tag = snapshotLedgerTag(athleteId);
      if (alreadyTold.has(tag)) { record('already'); continue; }

      if (!live) { record('dry'); continue; }

      if (channel === 'push') {
        await notifyAthlete({
          athleteId,
          kind: 'setup_snapshot',
          copy: (locale) => setupSnapshotCopy(locale, {
            name: athlete.name as string,
            doneCount: setup.doneCount,
            total: setup.totalCount,
            gaps: missing,
          }),
          // Straight to the checklist the message is about.
          url: '/dashboard/profile',
          tag: 'setup-snapshot',
        });
        record('sent');
      } else {
        // Hebrew, like every member-facing mail here: the notification-language
        // setting is a push setting, not an inbox one.
        const result = await notifySetupSnapshot({
          email: address as string,
          name: athlete.name as string,
          athleteId,
          doneCount: setup.doneCount,
          total: setup.totalCount,
          rows: rowsForMail.map((r) => ({ ...snapshotRowCopy('he', r), done: r.done })),
        });
        record(result.ok ? 'emailed' : 'failed');
      }

      // The ledger goes in even for a mail Resend refused. This is a "we already
      // reached out about your first quarter of an hour" record, and retrying it
      // on the next tick would be the one thing worse than not sending it: the
      // same stranger's message twice.
      await supabase.from('scheduled_notifications').insert({
        kind: 'setup_snapshot',
        title_he: 'setup snapshot', body_he: tag,
        audience_type: 'athlete', audience_id: athleteId, schedule_type: 'now',
        status: 'sent', last_sent_at: new Date().toISOString(), sent_count: 1,
        url: `#ledger:${tag}`,
      });
      sent += 1;
    } catch (err) {
      console.error('[cron/tick] setup snapshot failed for', athleteId, errorCode(err));
      outcomes.push({
        athleteId, name: (athlete.name as string) || null, channel: 'none',
        doneCount: 0, total: 0, missing: [], result: 'failed',
      });
    }
  }

  return { mode, candidates: outcomes.length, sent, outcomes };
}

export const GET = monitorCron('/api/cron/tick', run);
export const POST = monitorCron('/api/cron/tick', run);

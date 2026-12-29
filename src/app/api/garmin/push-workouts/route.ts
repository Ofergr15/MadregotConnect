import { dropPlanCopies } from '@/lib/plans/drop-copies';
import { clubWeekDenied } from '@/lib/plans/write-gate';
import { errorCode } from '@/lib/errors/swallowed';
import { loadQualityWorkout } from '@/lib/quality-session/server';
import { NextRequest, NextResponse, after } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { ParsedWorkout } from '@/lib/ai/types';
import { paceAlertsFor } from '@/lib/academy/pace-alerts';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { NOTHING_LEFT_TO_SEND, NOTHING_TO_SEND, packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { NOT_IN_PACE_GROUP, clubPaceGroupOf, paceGroupKeyFor, type PaceGroupSource } from '@/lib/plans/pace-group';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { cleanClubWeekStrays } from '@/lib/plans/club-week-cleanup';
import { apiError } from '@/lib/api-error';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { COACH_ID } from '@/lib/constants';
import { deliveryFailedCopy } from '@/lib/notifications/copy';
import { notifyStaff } from '@/lib/notifications/staff';
import { planTellOn } from '@/lib/plan-builder/week-told';
import { askForMany, keptWeek, type Handed } from '@/lib/watch/group-message';
import { authError, requireSession } from '@/lib/auth-session';
import { recordLegacyPlanWrite, stableJson } from '@/lib/plan-builder/server';
import { logWeek, readSetting, writeSetting } from '@/lib/week-setup/server';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { WATCH_RESULTS_KEY, countPeople, leftOutOfDay, statusAfterDays, statusOf, summarize, withResults, type PushOutcome, type WatchResultsStore, type WeekWatchResults } from '@/lib/week-setup/watch-results';
import { NOT_SENT_YET, SEND_FOR_MS, contentOf, daysAtTheEnd, openDaysSend, openWeekSend, type DaysFor, type PlanWas, type WeekSend } from '@/lib/week-setup/watch-send';
import { pushWeekToAthlete, type PushResult } from '@/lib/garmin/push-week';
import { watchMessageHeld } from '@/lib/notifications/send-approval';
import { coachLinesOf, cutLine } from '@/lib/notifications/watch-push-copy';
import { hasSteps, planDayKey } from '@/lib/plans/workout-parsing';
import { askedDayBody } from '@/lib/plans/bad-day';
import { previewOn } from '@/lib/watch/send-preview-server';
import { featureKnown } from '@/lib/features/server';
import { appleCandidates, deliverWeek, resolveWatchProvider } from '@/lib/watch';
import { firstOpenDay } from '@/lib/watch/local-day';
import { RAN_UNCLEAR, nothingNewAnswer, ranUnclearText, stayedAnswer, takenOffAnswer } from '@/lib/watch/old-stays';
import { EASY_NOT_READ_MESSAGE, EASY_WEEK_MESSAGE, MONITOR_NOT_READ_MESSAGE, MONITOR_ONLY, MONITOR_ONLY_MESSAGE, OWN_WEEK, RACE_KEEPS_DAY_MESSAGE } from '@/lib/watch/send-words';
import { onEasyWeek } from '@/lib/watch/easy-hold';
import { markStops, monitorOnlyOf } from '@/lib/watch/monitor-only';
import { academyTraineesNotYours } from '@/lib/academy/pairing-server';
import { splitGivenPlans } from '@/lib/plans/given-plan';
import { isPackSend, packSendKeyOf, packSendRecordOn, packSendRefused, packSendAll } from '@/lib/garmin/pack-send';
import { membershipFor } from '@/lib/auth/membership';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';

// One request carries a whole pace group — every athlete in it, up to 7 workouts
// each — and each workout costs two serial Garmin calls plus a read-back per
// athlete. Twenty athletes is comfortably past the default ceiling.
export const maxDuration = 300;

/** Athletes delivered at once on the whole-week path. Each has their own Garmin account. */
const AT_ONCE = 3;

/** Some days sent again, and each of them has something left out for this runner. */
const DAY_STAYS = 'לא נשלח: מהיום הזה הוצא אימון, ולכן היום נשאר בשעון כמו שהוא. לעדכון צריך לשלוח את היום מחדש מהתכנון, ולסמן שוב מה לא לשלוח.';

const NEWER_DRAFT = 'לא נשלח לאף אחד: לשבוע הזה נשמרה טיוטה שעוד לא פורסמה.';

/** "Update the watches" was asked before the workout was put back in the week: taking it off now would leave them without it. */
const REMOVED_IS_BACK = 'לא נשלח לאף אחד: התוכנית השתנתה בינתיים, ואימון שצריך היה לרדת מהשעונים שוב נמצא בה. אפשר לפתוח שוב את העדכון ולבדוק מה השתנה.';

/** The club's week is a draft that no runner sees: a day of it on one watch would open all of it to everybody. */
const DRAFT_NOT_SENT = 'לא נשלח לאף אחד: השבוע עוד טיוטה, והרצים לא רואים אותו. קודם מפרסמים את השבוע, ואחר כך אפשר לשלוח גם יום אחד או לרץ אחד.';

/** Why somebody still waiting for approval is left out — the `skipped` value in the results. */
const NOT_APPROVED = 'not-approved' as const;
/** Not let into the club yet: nothing goes to their watch, as on the Saturday screen (lib/week-setup/watch-batches). */
const isWaiting = (a: { status?: string | null; approved?: boolean | null; role?: string | null; extra_roles?: string[] | null; is_super_user?: boolean | null }) =>
  membershipFor(a, a.is_super_user === true || holdsStaffRole(heldRoles(a.role, a.extra_roles))) === 'pending';

/** Nothing is stored that this send belongs to: the runners would hold on the watch what the app does not show. */
const PLAN_NOT_SAVED = { error: 'התוכנית לא נשמרה, ולכן לא נשלח כלום לשעונים. אפשר לשמור ולנסות שוב.', code: 'plan_not_saved' };

interface Batch { workouts: ParsedWorkout[]; athleteIds: string[]; removedKeys?: string[] }
type GroupRow = { id: string; pace_profile: { marathonGoal?: string | number | null } | null; created_at?: string | null };
const byCreatedAt = (rows: GroupRow[]) => [...rows].sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));

// Staff-only. This writes workouts onto athletes' actual Garmin watches and
// push-notifies each of them, so an open handler let anyone spam the whole club's
// devices with arbitrary training.
export async function POST(req: NextRequest) {
  const began = Date.now();
  try {
    const auth = await requireSession(req);
    if (!auth.ok) return authError(auth);
    if (!auth.user.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    // `paceAlerts` is a caller-side VETO, never a grant — see where it's applied
    // below. The academy planner sends false for a trainee whose paces it could
    // not resolve, so an unresolved pace stays information instead of becoming a
    // pace-zone alarm on their watch.
    const { planId, workouts, athleteIds, weekStartDate, paceAlerts: paceAlertsAllowed, batches, wholeWeek, notifyAthletes, notifyLines, byAthleteGroup, resend, unlessSent } = await req.json();

    // THE WHOLE WEEK IN ONE REQUEST, for every staff sender (feedback
    // bb7fdd49). The planner sent one request per pace group from the phone, one
    // after the other, an athlete at a time: about 3.5 minutes for 18 athletes,
    // and when the screen went off the groups not yet sent were never sent, and
    // the plan's status was never written. Here every group comes at once, a few
    // athletes are delivered at a time, the work is kept alive past a phone that
    // has gone to sleep, and the plan's status is written here, not by the phone.
    const wholeRequest = Array.isArray(batches);
    const jobs: Batch[] = wholeRequest ? batches : [{ workouts, athleteIds }];
    // Every sender of `batches` says so when it sends only some of the week's days: "update the watches" (the website
    // and every app version, the older ones without `resend`) and the planner's day picker. Such a send is not the week.
    const someDays = wholeWeek === false;

    if (!weekStartDate || jobs.some((b) => !Array.isArray(b?.workouts) || !Array.isArray(b?.athleteIds))) {
      return NextResponse.json(
        { error: 'workouts, athleteIds, and weekStartDate are required' },
        { status: 400 }
      );
    }

    const supabase = createServerClient();

    // Fetch athletes with their auth tokens and group pace profiles. Academy
    // athletes (is_academy) get pace-zone TARGETS (alerting); everyone else gets
    // info-only pace text. The is_academy column may not exist yet on older DBs,
    // so fall back to a select without it rather than failing the whole push.
    let athletes: any[] | null = null;
    let athletesError: any = null;

    const primary = await supabase
      .from('athletes')
      .select('id, name, email, garmin_auth, is_academy, group_id, status, approved, role, extra_roles, is_super_user, groups!group_id(pace_profile)')
      .in('id', jobs.flatMap((b) => b.athleteIds))
      .eq('status', 'active');

    // Only for a column that is not there: after any other error it would drop who is approved and who is a trainee.
    if (isMissingColumn(primary.error)) {
      const fallback = await supabase
        .from('athletes')
        .select('id, name, email, garmin_auth, group_id, groups!group_id(pace_profile)')
        .in('id', jobs.flatMap((b) => b.athleteIds))
        .eq('status', 'active');
      athletes = fallback.data;
      athletesError = fallback.error;
    } else {
      athletes = primary.data;
      athletesError = primary.error;
    }

    if (athletesError || !athletes) {
      return NextResponse.json(
        { error: 'Failed to fetch athletes' },
        { status: 500 }
      );
    }

    const results: PushResult[] = [];

    // Normalized here so every delivery can record which published part it was.
    // `workoutKey` is what an activity carrying a Garmin workout id resolves to
    // (migration 092), and the planner UI posts whatever it happens to hold — for
    // a plan saved before the write paths normalized, that's no key at all. The
    // keys are deterministic, so normalizing again is a no-op on anything that
    // already has them. See lib/plans/normalize-plan.ts.
    // Staff pick people who are in; a request that names somebody still waiting is not obeyed for them.
    const waiting = athletes.filter(isWaiting);
    const found = athletes.filter((a) => !waiting.includes(a));
    // A club week goes to the watch with every pack's pace on each step, not only the
    // runner's own (lib/plans/watch-paces.ts). The packs' copies are the saved plan's.
    // The row also says whose week it is, so a send that can't read it stops: a club week taken for
    // somebody's own went to people outside the packs, with pace alarms, and in the caller's one copy.
    let storedPlan: unknown = null;
    // A club week (no athlete_id) never carries pace-zone alarms — see deliver().
    let clubWeek = false;
    let personalFor: string | null = null;
    let planStored = false;
    let planWeek: string | null = null;
    // Whether the runners could see this week when the send began.
    let before: 'up' | 'draft' = 'draft';
    let planWas: PlanWas = 'draft';
    if (planId) {
      const { data: planRow, error: planError } = await supabase.from('weekly_plans').select('parsed_workouts, athlete_id, status, week_start_date').eq('id', planId).maybeSingle();
      if (planError) return apiError(503, 'לא נשלח לאף אחד: לא הצלחנו לקרוא את התוכנית. אפשר לנסות שוב.');
      planStored = !!planRow;
      planWeek = planRow?.week_start_date ? String(planRow.week_start_date) : null;
      storedPlan = planRow?.parsed_workouts ?? null;
      clubWeek = !!planRow && !planRow.athlete_id;
      before = planRow?.status === 'pushed' || planRow?.status === 'partial' ? 'up' : 'draft';
      planWas = planRow?.status === 'pushed' || planRow?.status === 'partial' ? planRow.status : 'draft';
      personalFor = planRow?.athlete_id ? String(planRow.athlete_id) : null;
    }
    // A week goes to a watch only after it was saved (S74). A screen from before that rule sends one with no plan.
    // One library workout for a pack on a date is no week's plan: known by the server's own mark, never by the body.
    if (!planStored) {
      if (!isPackSend(req)) return NextResponse.json(PLAN_NOT_SAVED, { status: 424 });
      // One person this caller may not send to = nobody gets it. How many, never who.
      let refused: number;
      try { refused = await packSendRefused(supabase, auth.user, packSendAll(req) ?? athletes); } catch (e) {
        console.error('[push-workouts] pack send: whose trainees was not read', errorCode(e));
        return apiError(503, 'לא נשלח לאף אחד: לא הצלחנו לבדוק למי מותר לשלוח. אפשר לנסות שוב.');
      }
      if (refused) return NextResponse.json({ error: 'לא נשלח לאף אחד: יש בדבוקה מי שרק המאמנים שלהם יכולים לשלוח אליהם.', code: 'club_plan_role', refused }, { status: 403 });
    }
    // A send again never publishes a draft: a week saved after the published one is prepared for this send too
    // (lib/week-setup/watch-batches takes the newest row), and so is one that was taken back or saved again. What was a
    // draft all along can't be told from those here, and need not be: a send without `resend` goes on with one that was
    // cut (`kept`), and the week setup offers that one while the week is a draft (watch-results `resendTo`).
    if (resend === true && wholeRequest && clubWeek) {
      const { data: rows, error } = await supabase.from('weekly_plans').select('id, status').eq('coach_id', COACH_ID)
        .is('athlete_id', null).eq('week_start_date', weekStartDate).order('created_at', { ascending: false });
      if (error) return apiError(503, 'לא נשלח לאף אחד: לא הצלחנו לקרוא את התוכנית. אפשר לנסות שוב.');
      const isUp = (r: { status: string | null }) => r.status === 'pushed' || r.status === 'partial';
      const newest = (rows ?? [])[0];
      const draft = before === 'draft' || (!!newest && !isUp(newest));
      if (draft) return apiError(409, NEWER_DRAFT, 'newer_draft');
    }
    // Sending is not publishing. A send that reached one runner left the club's draft 'partial', which every reader shows
    // to the whole club; and with the status left alone its delivery still counts as a trace of a send (lib/plans/given-plan).
    // So a draft that nobody was given is not sent from here. The one send that publishes is the week setup's whole week to
    // everybody; the planner's own, which always names its lines, is for whoever was picked and is not that one.
    const publishes = wholeRequest && wholeWeek === true && notifyLines === undefined;
    if (clubWeek && before === 'draft' && !publishes) {
      const { given, unread } = await splitGivenPlans(supabase, [{ id: String(planId), status: 'draft', parsed_workouts: storedPlan, week_start_date: planWeek ?? undefined, athlete_id: null }]);
      if (unread.length) return apiError(503, 'לא נשלח לאף אחד: לא הצלחנו לקרוא את התוכנית. אפשר לנסות שוב.');
      if (!given.length) return apiError(409, DRAFT_NOT_SENT, 'draft_not_sent');
    }
    // A trainee's PERSONAL plan goes only to that trainee, and only from one of their
    // coaches or the manager (pairing-server.ts academyTraineesNotYours) — the line
    // day-plan draws. Club weeks keep their any-staff gate: they go to every runner,
    // trainees included.
    if (personalFor) {
      const targets = jobs.flatMap((b) => b.athleteIds);
      if (targets.some((id) => id !== personalFor)) {
        return NextResponse.json({ error: 'A personal plan goes to its own trainee only' }, { status: 400 });
      }
      if ((await academyTraineesNotYours(auth.user, [personalFor])).length) {
        return NextResponse.json({ error: 'Not your trainee', athleteIds: [personalFor] }, { status: 403 });
      }
    }
    // Whose week it is, is known only when its row was read: one library workout for a pack has its own gate above.
    if (planStored) {
      const refused = await clubWeekDenied(auth.user, personalFor ? [personalFor] : null, supabase);
      if (refused) return refused;
    }
    // ONLY runners in pace group 1, 2 or 3 receive the club week (Ofer, 2026-12-01) —
    // the planner's resolver (lib/plans/pace-group clubPaceGroupOf), not a second one.
    // An academy-only trainee, an unplaced member, anyone in a group that isn't loaded:
    // left out here whatever the caller sent, and answered as `skipped: 'not-in-pace-group'`.
    // Only while the club has exactly 3 groups with readable, distinct goals
    // (clubPaceGroupsClear): otherwise the resolver answers the old mapping, group2 default
    // included, and nobody is dropped. A personal academy plan (personalFor) is untouched.
    // Fails closed: if the groups
    // can't be read the club week isn't sent, rather than sent to people it shouldn't be.
    let groupSources: PaceGroupSource[] | null = null;
    const loadGroupSources = async (): Promise<PaceGroupSource[]> => {
      if (groupSources) return groupSources;
      // Sorted by created_at here, not in the query: /api/groups' order, which breaks
      // ties between groups whose goal can't be read (lib/plans/pace-group).
      const { data: groups, error: groupsError } = await supabase.from('groups').select('id, pace_profile, created_at').eq('coach_id', COACH_ID);
      if (groupsError) throw new Error('Failed to read pace groups');
      const testOnly = await testOnlyGroupIds(supabase, { orThrow: true });
      groupSources = byCreatedAt((groups || []) as GroupRow[]).map((g) => ({
        id: g.id, marathonGoal: g.pace_profile?.marathonGoal ?? null, testOnly: testOnly.has(g.id),
      }));
      return groupSources;
    };
    const skipped: Array<{ athleteId: string; athleteName: string; status: 'skipped'; skipped: typeof NOT_IN_PACE_GROUP | typeof NOT_APPROVED | typeof MONITOR_ONLY | typeof OWN_WEEK }> =
      waiting.map((a) => ({ athleteId: a.id, athleteName: a.name, status: 'skipped', skipped: NOT_APPROVED }));
    let eligible = found;
    if (clubWeek) {
      let sources: PaceGroupSource[];
      try {
        sources = await loadGroupSources();
      } catch {
        return apiError(500, 'Failed to read pace groups');
      }
      eligible = found.filter((a) => clubPaceGroupOf(sources, a.group_id) !== null);
      for (const a of found) {
        if (!eligible.includes(a)) skipped.push({ athleteId: a.id, athleteName: a.name, status: 'skipped', skipped: NOT_IN_PACE_GROUP });
      }
    }

    // Marked "monitoring only" (lib/watch/monitor-only.ts): left out here, so they are no failure of this send and no line of the
    // week's record. Not read = nobody is sent to: whose watch is not to be written to is not known.
    if (markStops(personalFor ? 'personal' : 'club')) {
      let marked: Set<string>;
      try { marked = await monitorOnlyOf(supabase, eligible.map((a) => a.id)); } catch { return apiError(503, MONITOR_NOT_READ_MESSAGE); }
      if (marked.size) {
        for (const a of eligible) if (marked.has(a.id)) skipped.push({ athleteId: a.id, athleteName: a.name, status: 'skipped', skipped: MONITOR_ONLY });
        eligible = eligible.filter((a) => !marked.has(a.id));
        // They were the only ones to get it: not a 200, which the screens read as sent.
        if (!eligible.length) return NextResponse.json({ ...NOTHING_TO_SEND, error: MONITOR_ONLY_MESSAGE, monitorOnly: true }, { status: 409 });
      }
    }

    // On an easy week (lib/watch/easy-hold.ts): the club's workouts are not theirs until staff return them. The same rules.
    if (!personalFor) {
      let easy: Set<string>;
      try { easy = await onEasyWeek(supabase, eligible.map((a) => a.id), weekStartDate > israelToday() ? weekStartDate : israelToday()); } catch { return apiError(503, EASY_NOT_READ_MESSAGE); }
      if (easy.size) {
        for (const a of eligible) if (easy.has(a.id)) skipped.push({ athleteId: a.id, athleteName: a.name, status: 'skipped', skipped: OWN_WEEK });
        eligible = eligible.filter((a) => !easy.has(a.id));
        if (!eligible.length) return NextResponse.json({ ...NOTHING_TO_SEND, error: EASY_WEEK_MESSAGE }, { status: 409 });
      }
    }

    // `byAthleteGroup`: the caller names the plan and the people, and each person
    // gets their OWN pack's copy of it from the saved plan — the rule the athlete's
    // own push (my-watch) already follows. The history screen's re-push used to send
    // group1's copy to everyone, so a pack-❸ runner got pack ❶'s paces as their
    // targets. Without the flag the caller's workouts go as sent, as before.
    // A week stored flat is split per pack here too (lib/plans/pack-copies): those screens send
    // no workouts of their own for one, and every runner came back "success" with nothing sent.
    const copies = byAthleteGroup === true && clubWeek ? packCopies(storedPlan) : null;
    // The App Review group is not a pack: with a goal on it, it took a lane from the real ones.
    const packSources = copies ? (await loadGroupSources()).filter((g) => !g.testOnly) : [];
    // Some days sent again ("update the watches", here and in the app, which sends every changed day to everybody it was
    // told of): a send of a day takes everything of this plan off it first, so a day something was left out of for a
    // runner is not touched for them. Only when this very send says again what they are to be without does it go.
    let known: WeekWatchResults | undefined;
    if (resend === true && someDays && wholeRequest && clubWeek) {
      try { known = (await readSetting<WatchResultsStore>(supabase, WATCH_RESULTS_KEY, {}))[weekStartDate]; } catch {
        return apiError(503, 'לא נשלח לאף אחד: לא הצלחנו לקרוא את התוכנית. אפשר לנסות שוב.');
      }
    }
    // A session of a day with nothing left on it is nobody's to be without: taken off their watch, and not kept as the
    // coach's choice for them, or it would not reach them when it is put back. A day they are already without something of
    // stays theirs to be without. Only with `watch_send_preview`: off = kept under its own key, as it was.
    const cutsDays = resend === true && someDays && wholeRequest && clubWeek
      && jobs.some((b) => Array.isArray(b.removedKeys) && b.removedKeys.length > 0) && await previewOn(auth.user.athleteId, supabase);
    const weekNow = cutsDays ? packCopies(storedPlan) : null;
    const lanes = cutsDays ? (await loadGroupSources()).filter((g) => !g.testOnly) : [];
    // With `watch_second_workout` too: asked of the session and not of its day, so one of two that was taken out is no choice about
    // this runner either. null = not read.
    const secondKnown = cutsDays && auth.user.athleteId ? await featureKnown('watch_second_workout', auth.user.athleteId, supabase).catch(() => null) : false;
    const second = secondKnown === true;
    /** Still a workout of their own pack's week, under this key. */
    const inWeek = (k: string, groupId: string | null) => !!weekNow && packWeekForWatch(weekNow, paceGroupKeyFor(lanes, groupId)).some((w) => hasSteps(w) && w.workoutKey === k);
    // What the update takes off is what was gone from the week when it was asked. One that is back is not taken off, and nothing of this
    // send goes. The planner's send names its lines: there a session of the week in `removedKeys` is what this runner is to be without.
    const someRemoved = (is: (k: string, a: (typeof eligible)[number]) => boolean) => jobs.some((b) => Array.isArray(b.removedKeys)
      && eligible.some((a) => b.athleteIds.includes(a.id) && b.removedKeys!.some((k) => is(k, a))));
    const isBack = (k: string, a: (typeof eligible)[number]) => notifyLines === undefined && inWeek(k, a.group_id);
    if (second && someRemoved(isBack)) return apiError(409, REMOVED_IS_BACK, 'removed_is_back');
    const goneDay = (k: string, athleteId: string, groupId: string | null, bySession = second) => {
      const day = cutsDays ? /^day-([0-6])-/.exec(k)?.[1] : undefined;
      if (!day || leftOutOfDay(known, athleteId, day)) return undefined;
      if (bySession) return inWeek(k, groupId) ? undefined : day;
      const mine = weekNow?.[paceGroupKeyFor(lanes, groupId)].workouts ?? []; // their own pack's week
      return mine.some((w) => hasSteps(w) && String(w.dayOfWeek) === day) ? undefined : day;
    };
    // Not read, and on would do something else than off with what this send takes off: a guess would keep one that was taken out of the week
    // as the coach's choice about the runner. Nothing goes. Where both do the same, the send goes as with off.
    if (secondKnown === null && someRemoved((k, a) => isBack(k, a) || goneDay(k, a.id, a.group_id, true) !== goneDay(k, a.id, a.group_id, false))) {
      return apiError(503, 'לא נשלח לאף אחד: לא הצלחנו לקרוא את התוכנית. אפשר לנסות שוב.');
    }
    const dayStays = new Set<string>();
    const planned = jobs.flatMap((b) => {
      const sent = withGroupPaces(normalizeWorkoutParts({ workouts: b.workouts }).workouts, storedPlan);
      return eligible.filter((a) => b.athleteIds.includes(a.id)).map((athlete) => {
        const all = copies ? packWeekForWatch(copies, paceGroupKeyFor(packSources, athlete.group_id)) : sent;
        const removedKeys = Array.isArray(b.removedKeys) ? b.removedKeys.filter((k): k is string => typeof k === 'string').slice(0, 20) : [];
        const stays = (d: number | string) => leftOutOfDay(known, athlete.id, d) && !removedKeys.some((k) => k.startsWith(`day-${d}-`));
        // A session moved for them counts for both of its days.
        const plannedWorkouts = known ? all.filter((w) => !stays(w.dayOfWeek) && !stays(/^day-([0-6])-/.exec(w.workoutKey ?? '')?.[1] ?? w.dayOfWeek)) : all;
        if (all.length && !plannedWorkouts.length) dayStays.add(athlete.id);
        return { athlete, plannedWorkouts, removedKeys };
      });
    });
    // A delivery of no workouts "succeeds" and tells the runner their week is on the watch.
    // It isn't one: that runner is answered as failed, and a send with nothing in it at all is
    // an error, never a 200 (`skipped` runners have their own answer below).
    const tasks = planned.filter((t) => t.plannedWorkouts.length > 0 || t.removedKeys.length > 0);
    if (!tasks.length && !skipped.length) return NextResponse.json(dayStays.size ? { ...NOTHING_TO_SEND, error: DAY_STAYS } : NOTHING_TO_SEND, { status: 409 });
    // A workout whose name still asks for its day (lib/plans/bad-day ASK_DAY) goes to no watch, as its week is not published: nothing
    // of this send goes, and nothing is taken off a watch. A pack's library workout is sent on a date the coach chose: not asked.
    // Nor is one on a day that is over for every runner: the senders below leave it out by the same day (lib/watch/local-day).
    const open = firstOpenDay();
    const isOver = (w: ParsedWorkout) => Number.isInteger(w.dayOfWeek) && planDayKey(weekStartDate, w.dayOfWeek) < open;
    const askedDay = planStored ? askedDayBody({ workouts: tasks.flatMap((t) => t.plannedWorkouts).filter((w) => !isOver(w)) }, 'send') : null;
    if (askedDay) return NextResponse.json(askedDay, { status: 400 });
    let raceKept = false;
    /** What to say when nothing went and a day was left as it is (lib/watch/old-stays). */
    let ranUnclear: string | undefined;
    const unclearDays = new Set<string>();
    // `oldStays` here is the answer's own field (lib/watch/old-stays), not the sender's list of dates.
    const empty: Array<Omit<PushResult, 'oldStays'> & { oldStays?: true }> = planned.filter((t) => !tasks.includes(t))
      .map((t) => ({ athleteId: t.athlete.id, athleteName: t.athlete.name, status: 'failed', error: dayStays.has(t.athlete.id) ? DAY_STAYS : NOTHING_TO_SEND.error }));

    // Which watch each athlete's week goes to (lib/watch). An athlete with a Garmin
    // link is decided off their row alone and goes down the exact path below; only
    // athletes WITHOUT one are looked up for an Apple device — an empty set before
    // migration 138, so until then every athlete is routed as before.
    const appleIds = await appleCandidates(supabase, found);
    // A pack's library workout is known by its own key. On an Apple Watch always, for there the rows are the workouts;
    // on Garmin only with `pack_send_record`, for with it a second send takes the first copy off the watch.
    const packKey = planStored ? undefined : packSendKeyOf(req);
    const garminPackKey = packKey && (await packSendRecordOn(supabase)) ? packKey : undefined;

    // The coach can send a week quietly: the workouts still go to the watch, only
    // the athlete's "your workouts are ready" push is skipped. `!== false` so every
    // caller that doesn't send the field still notifies. The failure push below is
    // not covered: it is the athlete's only way to learn their watch is empty.
    const notify = notifyAthletes !== false;
    // Item 142: the club's week, or a library workout, to more than one named runner is a group message: the watches get it, and the
    // message waits for the owner's yes, as one (lib/watch/group-message). `notify` stays what the coach chose.
    const unsaid = !personalFor && (publishes || new Set(jobs.flatMap((b) => b.athleteIds)).size > 1) && await watchMessageHeld();
    const handed: Handed[] = [];
    const quiet = unsaid ? { notify: false, ...(notify ? { hand: (message: Handed['message'], updated: boolean, coachLines?: Handed['coachLines']) => { handed.push({ message, updated, coachLines }); } } : {}) } : { notify };
    // Answered per runner as `messageWaits: true`: theirs goes out only after the yes; `messageLost: true`: it could not be put to the owner and
    // is not sent. Not there = told as before, or nothing to tell.
    let asked = { waits: new Set<string>(), lost: new Set<string>() };

    // What that push names (lib/notifications/watch-push-copy.ts): the coach's own
    // line per session from the send sheet, and which of the days sent are this
    // week's quality days (the ⭐), decided the same way as the 07:30 push.
    const lines: Record<string, string> = {};
    if (notifyLines && typeof notifyLines === 'object' && !Array.isArray(notifyLines)) {
      for (const [k, v] of Object.entries(notifyLines as Record<string, unknown>).slice(0, 20)) {
        if (/^[0-6]:\d{1,2}$/.test(k) && typeof v === 'string' && cutLine(v)) lines[k] = cutLine(v);
      }
    }
    const sentDows = [...new Set(jobs.flatMap((b) => (b.workouts || []).map((w: { dayOfWeek: number }) => w.dayOfWeek)))]
      .filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6);
    const qualityDows: number[] = [];
    if (notify && weekStartDate) {
      await Promise.all(sentDows.map(async (dow) => {
        try {
          if (await loadQualityWorkout(supabase, addDaysToDateStr(weekStartDate, dow))) qualityDows.push(dow);
        } catch { /* no ⭐ is the safe default */ }
      }));
    }
    const pushCopy = { lines, qualityDows };

    // The week's record while it is being sent; null for a send that keeps none (lib/week-setup/watch-send).
    let send: WeekSend | null = null;
    const deliver = async ({ athlete, plannedWorkouts, removedKeys }: (typeof tasks)[number]) => {
      // Three conditions, all required, and the request can only ever remove
      // one: the athlete is in the academy, their watch is to beep at all
      // (lib/academy/pace-alerts.ts), and the caller didn't say the paces in this payload are
      // unresolved. `!== false` rather than a truthy test so every existing
      // caller — none of which sends the field — behaves exactly as before.
      //
      // And never on the club's week. An academy athlete in a club pack got their own
      // pack's pace as a pace-zone TARGET on every step, so the watch showed "4:35"
      // as the step's number and the three-pack text "4:15 (4:25) ((4:35))" only as
      // a note (Ofer, 2026-10-11). Alarms belong to a trainee's own academy week.
      const alarms = !clubWeek && (paceAlertsAllowed !== false || unlessSent === true) && await paceAlertsFor(athlete as { id: string; is_academy?: boolean | null }, supabase);
      const paceTarget = alarms && paceAlertsAllowed !== false;
      // `unlessSent: true`, one trainee's own week: a day that their watch holds already, by our own record of it and word for word, is not sent
      // again, and nothing is said of it. Nothing left to send = `alreadySent`. A caller that vetoes the alarms only because it does not know
      // whose paces they are (the board, of a week it read back) does not make it another workout.
      const asIs = unlessSent === true && !!personalFor && !wholeRequest;
      // The delivery itself lives in lib/garmin/push-week.ts — the athlete's own
      // one-tap push (POST /api/my-watch) calls the same function, so there is one
      // set of rules about when a delivery may be called a success.
      //
      // Apple has no account to write to: its "delivery" queues the week for the
      // athlete's iPhone app to collect (lib/watch/providers/apple.ts).
      const provider = resolveWatchProvider(athlete, appleIds);
      const delivered: PushResult = provider === 'apple'
        ? await deliverWeek('apple', {
          supabase,
          athlete,
          plannedWorkouts: plannedWorkouts as ParsedWorkout[],
          weekStartDate,
          planId: planId || null,
          paceTarget,
          ...quiet,
          unsaid,
          pushCopy,
          deliveryKey: packKey,
          from: 'push-workouts',
        })
        : await pushWeekToAthlete({
          supabase,
          athlete: athlete as any,
          plannedWorkouts: plannedWorkouts as ParsedWorkout[],
          weekStartDate,
          planId: planId || null,
          paceTarget,
          ...quiet,
          pushCopy,
          from: 'push-workouts',
          cleanDayOnce: true,
          sayHeld: true,
          ...(asIs ? { unchanged: new Set((plannedWorkouts as ParsedWorkout[]).map((x) => x.dayOfWeek)), orWithAlarms: alarms } : {}),
          removedKeys,
          // Not when this request has two sends for the runner: the week is whole only after both, and each knows its own alone.
          ...(tasks.filter((t) => t.athlete.id === athlete.id).length === 1 ? { cancelled: 'take' as const } : {}),
          // The first copy goes only once the new one is there.
          ...(garminPackKey ? { deliveryKey: garminPackKey, keepUntilSent: true } : {}),
        });
      // Marked while the send ran: the same as those left out above.
      if (delivered.monitorOnly) {
        skipped.push({ athleteId: delivered.athleteId, athleteName: delivered.athleteName, status: 'skipped', skipped: delivered.easyWeek ? OWN_WEEK : MONITOR_ONLY });
        await send?.nothing?.(delivered.athleteId);
        return;
      }
      // A race keeps every day of it, or every day is behind: not a delivery to count, and not a failure to tell the staff about either.
      if (delivered.nothingSent) {
        const unclear = delivered.ranUnclear?.length ? ranUnclearText(delivered.ranUnclear) : undefined;
        empty.push({ athleteId: delivered.athleteId, athleteName: delivered.athleteName, status: 'failed', error: unclear ?? (delivered.behind ? NOTHING_LEFT_TO_SEND.error : RACE_KEEPS_DAY_MESSAGE), ...stayedAnswer({ ranUnclear: delivered.ranUnclear }) });
        ranUnclear ??= unclear;
        for (const d of delivered.ranUnclear ?? []) unclearDays.add(d);
        if (!delivered.behind) raceKept = true;
        await send?.nothing?.(delivered.athleteId);
        return;
      }
      const has = asIs && delivered.status === 'success' && delivered.workoutIds?.length === 0 && (plannedWorkouts as ParsedWorkout[]).some(hasSteps)
        && ![delivered.cancelledOff, delivered.notRemoved, delivered.oldStays, delivered.ranUnclear].some((d) => d?.length);
      results.push(has ? { ...delivered, alreadySent: true } as PushResult : delivered);
      await send?.done(delivered as PushOutcome);

      // The athlete is no longer told here, on every failed delivery: one push at 20:00
      // the evening before covers every session missing from their watch, for a reason
      // they can fix (lib/watch/evening-reminder.ts), and reconnecting sends them by
      // itself (lib/watch/reconnect.ts).
    };

    let takenBack = false;
    // Whoever this send did not come to: out of time, or a newer send of the week has them now.
    const notSent: Array<PushResult & { notSentYet: true }> = [];
    let outOfTime = 0;
    // Whoever has this very week already, from the send that was cut before this one.
    const hasIt: Array<PushResult & { alreadySent: true }> = [];
    // What each runner gets in a send of some days, by day; a session only taken off counts under its own key.
    const daysFor: DaysFor[] = !someDays ? [] : [...new Map(tasks.map((t) => [t.athlete.id as string, t.athlete.name as string]))].map(([id, name]) => {
      const parts: Record<string, unknown[]> = {};
      for (const t of tasks.filter((x) => x.athlete.id === id)) {
        for (const w of t.plannedWorkouts) (parts[String(w.dayOfWeek)] ??= []).push(w);
        for (const k of t.removedKeys) (parts[goneDay(k, id, t.athlete.group_id) ?? k] ??= []).push(null);
      }
      return { id, name, days: Object.fromEntries(Object.entries(parts).map(([d, x]) => [d, contentOf([planId, x])])) };
    });
    // The sessions the coach left out for a runner: kept with their line, so that nobody is told they miss them.
    const offFor = (id: string) => [...new Set(tasks.filter((t) => t.athlete.id === id).flatMap((t) => t.removedKeys))];
    const work = (async () => {
      if (wholeRequest) {
        // A line for every runner before the first delivery, so a send that is cut still says who
        // has the week, and the next tap goes to the others.
        if (planId && tasks.length) {
          const people = [...new Map(tasks.map((t) => [t.athlete.id as string, t.athlete.name as string]))];
          send = someDays ? await openDaysSend(supabase, { week: weekStartDate, planId, by: auth.user.name, plan: planWas, runners: daysFor }) : await openWeekSend(supabase, {
            week: weekStartDate, partial: resend === true, by: auth.user.name, today: israelToday(),
            runners: people.map(([id, name]) => ({
              id, name, off: offFor(id), content: contentOf([planId, tasks.filter((t) => t.athlete.id === id).map((t) => [t.plannedWorkouts, t.removedKeys])]),
            })),
          });
        }
        const has = (a: { id: string; name: string }) => { hasIt.push({ athleteId: a.id, athleteName: a.name, status: 'success', alreadySent: true }); };
        const later = (a: { id: string; name: string }) => { notSent.push({ athleteId: a.id, athleteName: a.name, status: 'failed', error: NOT_SENT_YET, notSentYet: true }); };
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, tasks.length) }, async () => {
          while (next < tasks.length) {
            const task = tasks[next++]!;
            if (send?.kept.has(task.athlete.id)) {
              has(task.athlete);
              // The send that gave it to them may have been cut before it asked for their message.
              if (unsaid && notify && clubWeek && task.plannedWorkouts.some((x) => hasSteps(x as ParsedWorkout))) handed.push({ ...keptWeek(task.athlete.id, weekStartDate, task.athlete.is_academy, task.plannedWorkouts.map((x) => (x as ParsedWorkout).dayOfWeek)), coachLines: coachLinesOf((task.plannedWorkouts as ParsedWorkout[]).filter((x) => hasSteps(x) && !isOver(x)), lines) });
              continue;
            }
            // No new runner this late: the function would be stopped in the middle of them.
            if (Date.now() - began >= SEND_FOR_MS) { outOfTime++; later(task.athlete); continue; }
            const turn = await send?.turn(task.athlete.id);
            if (turn === 'has') has(task.athlete);
            else if (turn === 'other') later(task.athlete);
            else await deliver(task);
          }
        }));
      } else {
        for (const task of tasks) await deliver(task);
      }
      if (handed.length) asked = await askForMany(supabase, handed, clubWeek ? { week: weekStartDate, corrected: someDays && resend === true, publishes: before === 'draft', keptAt: (send as WeekSend | null)?.keptAt } : { packKey: packKey ?? weekStartDate });

      // One alert for the whole batch, after the loop rather than inside it. A
      // Garmin outage or an expired token fails every athlete in the run, and 20
      // identical pushes say nothing the first one didn't — so this counts the
      // failures and sends once, naming the total so "3 of 20" and "20 of 20"
      // read as the different problems they are.
      //
      // Push only, no inbox row: this repeats every time a coach retries, and a
      // durable row per attempt would bury the inbox in the same sentence. The
      // per-athlete detail is already on the screen the coach is looking at.
      // A runner refused because another send is writing to them (`busy`) counts as failed too: that send may
      // be of an older week, so THIS week is not known to be on their watch until it is sent again.
      // Whoever there was no time for doesn't have it either, and somebody has to tap again.
      const failed = results.filter((r) => r.status === 'failed').length + outOfTime;
      if (failed > 0) {
        await notifyStaff({
          kind: 'workout_delivery_failed',
          url: '/dashboard/program',
          // Per-week, so a retry replaces the previous alert instead of stacking.
          tag: `delivery-failed-${weekStartDate}`,
          category: 'management',
          pushOnly: true,
          copy: (locale) => deliveryFailedCopy(locale, { failed, total: results.length + outOfTime + hasIt.length }),
        });
      }

      // The same rule the planner applies: only the whole week, all delivered, is
      // 'pushed'. Written here because the phone may be asleep by now.
      // Nothing to send to any of them: no send, so the week's record and status stay as they are.
      if (wholeRequest && planId && results.length + hasIt.length + notSent.length > 0) {
        // Who has it, per runner, kept for the week (lib/week-setup/watch-results): a resend to
        // some runners updates only theirs, and the status reads the whole record — so the two
        // a resend failed again can't turn a week nineteen have into "draft".
        // Best-effort: keeping the record must never fail the send it describes.
        let recordUnread = false;
        const keepAtTheEnd = async () => {
          const store = await readSetting<WatchResultsStore>(supabase, WATCH_RESULTS_KEY, {}).catch(() => undefined);
          const nextStore = someDays
            ? daysAtTheEnd(store ?? {}, { week: weekStartDate, by: auth.user.name, plan: planWas, runners: daysFor }, [...results, ...hasIt, ...notSent] as PushOutcome[])
            : withResults(store ?? {}, weekStartDate, ([...results, ...hasIt, ...notSent] as PushOutcome[]).map((o) => ({ ...o, off: offFor(o.athleteId) })), { partial: resend === true, by: auth.user.name, now: new Date().toISOString(), today: israelToday() });
          // Not read: nothing is written, or every other week's record would be erased.
          recordUnread = store === undefined;
          if (recordUnread) console.warn('[push-workouts] results not kept: the record could not be read');
          else await writeSetting(supabase, WATCH_RESULTS_KEY, nextStore).catch((e) => console.warn('[push-workouts] results not kept', errorCode(e)));
          return nextStore[weekStartDate];
        };
        // Kept while it ran; only when that was not possible, as one write here.
        const record = await send?.close(results as PushOutcome[]) ?? await keepAtTheEnd();
        // Some days: a week that was up keeps 'pushed' while nobody misses a day of it, and never becomes 'pushed' by them.
        const status = someDays ? (before === 'up' ? statusAfterDays(record) : 'partial')
          : statusOf(record, resend === true ? true : wholeWeek === true);
        // The record also counts earlier sends: only a send that reached somebody itself changes the status,
        // or one that goes on with a send that was cut: that one wrote no status, and who it reached has this very week.
        // Sent again to some while the record of the rest could not be read: whether everybody has it is not known.
        // The same for some days of a week that is up; a week that was not is up from now, for whoever got them.
        const reached = !(recordUnread && (someDays ? before === 'up' : resend === true)) && (hasIt.length > 0 || results.some((x) => x.status === 'success'));
        // A send never hides a week from its runners. Nobody got it: the status stays as it is
        // ('draft' would take a published week off every phone). And a week somebody took back
        // while the send ran stays taken back.
        let now: { parsed_workouts?: unknown } | null = null; // the row as this send left it up
        if (reached && status !== 'draft' && before !== 'draft') {
          const { data: still, error } = await supabase.from('weekly_plans').update({ status }).eq('id', planId).in('status', ['pushed', 'partial']).select('id, parsed_workouts');
          takenBack = !error && !still?.length;
          now = still?.[0] ?? null;
        } else if (reached && status !== 'draft') {
          const { data } = await supabase.from('weekly_plans').update({ status }).eq('id', planId).select('id, parsed_workouts');
          now = data?.[0] ?? null;
        }
        if (now) dropPlanCopies();
        // A later edit takes the row back to 'draft'; the version is what still says it was sent (lib/plans/given-plan.ts).
        // Only the week that was sent: changed or published again while the send ran, the row is no longer that week.
        if (now && stableJson(now.parsed_workouts) !== stableJson(storedPlan)) console.warn('[push-workouts] no version kept: the week changed while it was being sent', planId);
        else if (now && planWeek) await recordLegacyPlanWrite(supabase, { weekStart: planWeek, athleteId: personalFor, parsed: storedPlan, status, planId, by: auth.user.athleteId ?? null, kind: 'watch-send', keepSchedule: true, startedAt: new Date(began).toISOString(), quiet: !notify && await planTellOn(supabase) });
        // For some days: how many got them, of those they were sent to.
        const got = [...results, ...hasIt, ...notSent];
        const sum = someDays ? countPeople(got as PushOutcome[]) : summarize(record);
        // Who sent it and how many it reached, in the week's log (lib/week-setup, 10-24).
        if (got.length) await logWeek(supabase, weekStartDate, { athleteId: auth.user.athleteId, name: auth.user.name }, 'watches', 'plan_sent', `${sum.ok}/${sum.total}${someDays ? ' · רק חלק מהימים' : resend === true ? ' · שליחה חוזרת' : ''}`, { nothingNew: sum.nothingNew });
      }
      return [...results, ...hasIt, ...notSent];
    })();

    // A phone that sleeps drops the connection; the delivery must not go with it.
    if (wholeRequest) after(work.then(() => undefined, () => undefined));

    // After a club push: what the cleanup WOULD take off the watches of the runners THIS
    // push left out (skipped not-in-pace-group) — a dry run, read-only, never a delete. The
    // send never deletes anything across the club on its own; an admin runs the real
    // cleanup (POST /api/admin/club-week/cleanup { dryRun: false }). Never fails the send.
    let cleanup: { dryRun: true; status: string; reason?: string; wouldClean: Array<{ athleteId: string; workouts: number }> } | { dryRun: true; error: string } | undefined;
    const strays = skipped.filter((s) => s.skipped !== MONITOR_ONLY && s.skipped !== OWN_WEEK);
    if (clubWeek && strays.length) {
      try {
        const out = await cleanClubWeekStrays(supabase, {
          dryRun: true, week: weekStartDate, source: 'push', athleteIds: strays.map((s) => s.athleteId),
        });
        cleanup = {
          dryRun: true, status: out.status, ...(out.reason ? { reason: out.reason } : {}),
          wouldClean: out.athletes.map((a) => ({ athleteId: a.athleteId, workouts: a.workouts.length })),
        };
        if (cleanup.wouldClean.length) console.log('[push-workouts] club cleanup dry run', JSON.stringify({ week: weekStartDate, wouldClean: cleanup.wouldClean }));
      } catch (e) {
        console.warn('[push-workouts] club cleanup dry run failed', errorCode(e));
        cleanup = { dryRun: true, error: 'cleanup dry run failed' };
      }
    }

    const sent = await work;
    if (!sent.length && tasks.length) return NextResponse.json({ ...NOTHING_TO_SEND, error: ranUnclear ?? (!empty.length && skipped.some((s) => s.skipped === MONITOR_ONLY) ? MONITOR_ONLY_MESSAGE : raceKept ? RACE_KEEPS_DAY_MESSAGE : NOTHING_LEFT_TO_SEND.error),
      // Beside the code and not in its place: the installed app reads a 409 with another code as "already sent".
      ...(unclearDays.size ? { reason: RAN_UNCLEAR, days: [...unclearDays].sort(), unclearDays: [...unclearDays].sort() } : {}) }, { status: 409 });
    // A cancelled workout that went, or stayed, is said beside "sent": the week itself arrived, so it is no failure (lib/watch/cancelled-off).
    const said = sent.map((r) => ({ ...r, ...((r as PushResult).notRemoved?.length || (r as PushResult).ranUnclear?.length ? stayedAnswer(r as PushResult) : {}), ...takenOffAnswer((r as PushResult).cancelledOff), ...nothingNewAnswer(r), ...(asked.waits.has(r.athleteId) ? { messageWaits: true } : asked.lost.has(r.athleteId) ? { messageLost: true } : {}) }));
    return NextResponse.json({ results: [...said, ...empty, ...skipped], ...(takenBack ? { takenBack } : {}), ...(cleanup ? { cleanup } : {}) });
  } catch (error: any) {
    console.error('Push workouts error:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to push workouts' },
      { status: 500 }
    );
  }
}

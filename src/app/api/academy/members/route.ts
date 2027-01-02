import { awayById, readAway } from '@/lib/athletes/away-server';
import { injuryList } from '@/lib/athletes/injury-list';
import { handledSwitch, membersNoRun, withoutNoRun } from '@/lib/coach/no-run-handled';
import { loadAppleAthleteIds } from '@/lib/watch/providers/apple';
import { NextResponse } from 'next/server';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { isRunActivityType } from '@/lib/prs/pr-buckets';
import { fetchAllRows, readAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { isPlanOutside, planOutsideFrom } from '@/lib/watch/monitor-only';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import {
  activityLocalDateStr, addDaysToDateStr, groupDisplayName, israelDateAnchor, israelToday, planWeekStartOf,
} from '@/lib/utils';
import { computeAcademyWeekAdherence, isRosterTrainee, sundayOf } from '@/lib/academy/report';
import {
  completionRateOf, deriveAttention, emptyTeamTotals, noCoachCountOf, rollupBands, rollupCoaches, rollupGroups, rollupTeam,
  type AcademyCoachRef, type AcademyCoachSummary, type AttentionReason, type AcademyGroupSummary, type AcademyMember, type MembersPart,
} from '@/lib/academy/members';
import { toBand, type AcademyBand } from '@/lib/academy/bands';
import { isStaffRole, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { academyCoachIds } from '@/lib/academy/coaches';
import { runsBefore, type RunsBefore } from '@/lib/academy/runs-before';
import { tracksFor } from '@/lib/academy/online-server';
import { isFeatureEnabled } from '@/lib/features/server';
import { noPlanSaidOn } from '@/lib/academy/no-plan-said';
import { withWeekDraft } from '@/lib/academy/week-draft';
import { personalWeeks } from '@/lib/academy/personal-week';
import type { CoachCover } from '@/lib/academy/coach-cover';
import { limitationsOnFile, reportsOpenBefore, coveredTrainees } from '@/lib/academy/coach-cover-server';
import { coachIdsByTrainee, coachesOf, coachesTrainee, hasTraineeCoachesTable } from '@/lib/academy/trainee-coaches';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';
import { messageApproval } from '@/lib/plan-builder/message-approval';
export const dynamic = 'force-dynamic';

/**
 * One request for the whole academy "center" — the manager's overview and the
 * member directory are the same data seen two ways, so they must not be two
 * fetches that can disagree.
 *
 * Before this route, the academy screen answered "who is in the academy?" from
 * `/api/athletes` (the club-wide roster, filtered client-side on `isAcademy`)
 * and every other question from a separate tab-scoped endpoint. That made the
 * roster the one tab that could tell you a member existed while saying nothing
 * about whether they were actually training — you had to visit three tabs and
 * hold the join in your head. For an academy of a few dozen athletes that is
 * the whole job, so it belongs in one payload.
 *
 * Since migration 077 the payload is also *scoped*: a manager gets every pair, a
 * coach gets the trainees dedicated to them. That's the point of the pairing
 * column — until it existed there was nothing to filter on, so every staff
 * caller was handed the whole academy including addresses.
 *
 * `covered` (only when there is somebody): the trainees of a coach this one covers for today, each with `covering`. Apart
 * from `members`, so no total of the coach's own and no older client counts them as theirs.
 *
 * `?personalWeek=1`: each member also has `personalWeek`, what stands in their own week of `weekStart` (lib/academy/personal-week). Only
 * for those this caller may write a week for (as requireTraineeAccess), so never on `covered`, and never on the caller's own row.
 * Not there = not known. `personalWeekUnread: true` = somebody's was not read. Not asked for = nothing is read and nothing is said.
 */

// The types and every "is this member in trouble?" rule live in
// @/lib/academy/members — pure, shared with the client components, and unit
// tested there. This route is the query layer only.

const round1 = (meters: number) => Math.round(meters / 100) / 10;
/** The runs of these last weeks, and of the asked one, are read each time; what is before them comes as sums (runs-before.ts). */
const FRESH_DAYS = 14;
/** How far back the runs are read when all of them could not be: well past INACTIVE_DAYS, and small. */
const RECENT_DAYS = 60;
const toMin = (sec: number) => Math.round(sec / 60);
/**
 * Who is in the list: the trainees (isRosterTrainee, the one rule every academy number goes by) and the people waiting to
 * be let in, who are the manager's work. Somebody who left the club is in neither. Every total counts the trainees alone.
 */
const inList = (a: { is_academy?: boolean | null; approved?: boolean | null; status?: string | null }) => isRosterTrainee({ ...a, approved: true });

// Selected in three tiers, widest first. The pairing columns
// (`academy_coach_id`, the goal band and the pace override) arrive in migration
// 077 and `avatar_url` / `approved` / `role` / `strava_auth` in earlier ones, and
// this screen has to render on whichever schema it meets rather than 500 — the
// same defensive shape /api/athletes uses. Stepping down one tier at a time
// matters: before 077, a single fallback would also have cost the avatars.
//
// The 077 columns are one tier, not several: they land in a single migration, so
// splitting them would add a fallback that no real schema can ever be in.
const COLS_PAIRED = 'id, name, email, avatar_url, status, role, approved, group_id, garmin_auth:has_garmin, strava_auth:has_strava, is_academy, created_at, academy_coach_id, academy_joined_on, academy_band_id, academy_pace_offset_sec, last_seen_at, groups!group_id(name)';
const COLS_FULL = 'id, name, email, avatar_url, status, role, approved, group_id, garmin_auth:has_garmin, strava_auth:has_strava, is_academy, created_at, groups!group_id(name)';
const COLS_MIN = 'id, name, email, status, group_id, garmin_auth:has_garmin, is_academy, created_at, groups!group_id(name)';

/** The closed levels by id; null = the switch is off for this caller. A row that was not read keeps its id. */
async function closedLevels(db: ReturnType<typeof createServerClient>, callerId: string | null | undefined, ids: string[]) {
  if (!(await isFeatureEnabled('academy_level_people', callerId, db))) return null;
  const { data, error } = await db.from('academy_bands').select('id, band_number, name').in('id', ids);
  if (error) console.error('academy members: closed levels not read:', errorCode(error));
  const rows = new Map(((data ?? []) as Array<{ id: string; band_number: number | null; name: string | null }>).map((b) => [b.id, b]));
  return new Map(ids.map((id) => [id, { id, bandNumber: rows.get(id)?.band_number ?? null, name: rows.get(id)?.name ?? '' }]));
}

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    // Who runs the academy, versus who coaches in it. A manager sees every pair
    // — that's the job. Anyone else on staff sees only the trainees assigned to
    // them, enforced here rather than in the component, because this payload
    // carries every member's email and approval state: a coach filtering the
    // list client-side would still have been handed the whole academy.
    //
    // `?scope=coach` narrows a manager to their own trainees: the top bar's
    // "coach" view on an account that is also the manager. Narrowing only — no
    // parameter can widen a coach into the manager's payload.
    const { searchParams } = new URL(request.url);
    const isManager = isAcademyManager(caller) && searchParams.get('scope') !== 'coach';

    // Default to the current PLAN week, but let the caller page back — the
    // overview and the compliance tab must be able to show the same week.
    //
    // The week's km and runs are counted over this same plan week (launch N18): a
    // staff screen asks "did they run this week of the plan", and the Monday watch
    // week answered "לא רץ השבוע" on the Sunday and Monday of every plan week.
    const weekStart = searchParams.get('weekStart')
      ? sundayOf(searchParams.get('weekStart'))
      : planWeekStartOf();

    const supabase = createServerClient();

    let rows: any[] = [];
    // Whether the 1:1 pairing columns exist yet. When they don't, the screen
    // still works — it just has no coaches to show, so it must not then report
    // every trainee as unpaired.
    let hasPairing = true;
    // Started now, read below: the coach roster's `extra_roles` costs no round trip
    // of its own (Promise.resolve kicks off the lazy PostgREST builder).
    const extraRolesRead = isManager
      ? Promise.resolve(supabase.from('athletes').select('id, extra_roles').eq('coach_id', COACH_ID))
      : null;
    // The bands and the multi-coach check need nothing from the roster either: sent with
    // it, read below (they were two more trips after it).
    const bandsRead = Promise.resolve(supabase.from('academy_bands').select('id, band_number, name, goal, pace_profile').eq('active', true));
    const multiCoachRead = isManager
      // Not read: left out, which the screens take as "several". "false" would say the database update is missing.
      ? hasTraineeCoachesTable(supabase, { orThrow: true })
        .catch((err: unknown) => { console.error('academy members: shared coaches table not read:', errorCode(err)); return undefined; })
      : Promise.resolve(undefined);
    const paired = await supabase.from('athletes').select(COLS_PAIRED).eq('coach_id', COACH_ID);
    // Only a missing column steps down a tier. A read that failed is an error: the narrower
    // tiers would say nobody has a coach, and the last one that there is no academy.
    if (paired.error && !isMissingColumn(paired.error)) throw paired.error;
    if (paired.error) {
      hasPairing = false;
      const primary = await supabase.from('athletes').select(COLS_FULL).eq('coach_id', COACH_ID);
      if (primary.error && !isMissingColumn(primary.error)) throw primary.error;
      if (primary.error) {
        const fallback = await supabase.from('athletes').select(COLS_MIN).eq('coach_id', COACH_ID);
        if (fallback.error) throw fallback.error;
        rows = fallback.data || [];
      } else {
        rows = primary.data || [];
      }
    } else {
      rows = paired.data || [];
    }

    // Every staff account is a candidate dedicated coach, whether or not it holds
    // anyone today — an idle coach is the manager's spare capacity, so it has to
    // appear in the load view and in the assign picker. Manager-only: a coach has
    // no use for the roster and no permission to reassign against it.
    //
    // Narrowed to the academy's coaches (lib/academy/coaches.ts): the role, or a
    // trainee already held. `extra_roles` is its own read so a missing column (no
    // 127) falls back to the old rule, every staff account, rather than to nobody.
    // Every trainee's coaches — the whole set since migration 135, the legacy
    // column alone before it (lib/academy/trainee-coaches.ts).
    const coachMap = hasPairing
      ? await coachIdsByTrainee(supabase, undefined, rows.filter((a) => a.is_academy), { orThrow: true })
      : new Map<string, string[]>();

    let coachRoster: AcademyCoachRef[] = [];
    if (isManager && hasPairing) {
      const extra = await extraRolesRead!;
      const academyRows = rows.filter(isRosterTrainee).map((a) => ({ ...a, academy_coach_ids: coachesOf(coachMap, a.id) }));
      const isCoach = extra.error
        ? (a: any) => isStaffRole(a.role)
        : (() => {
          const extraOf = new Map(((extra.data || []) as Array<{ id: string; extra_roles: string[] | null }>).map((r) => [r.id, r.extra_roles]));
          const ids = academyCoachIds(rows.map((a) => ({ id: a.id, role: a.role, extra_roles: extraOf.get(a.id) ?? null, status: a.status, approved: a.approved })), academyRows);
          return (a: any) => ids.has(a.id);
        })();
      coachRoster = rows.filter(isCoach).map((a) => ({ coachId: a.id, coachName: a.name }));
    }
    const coachNames = new Map<string, string>(rows.map((a) => [a.id, a.name]));

    const academyRows = rows.filter(inList);
    const noDate = new Set<string>();
    const covered = isManager ? new Map<string, CoachCover>() : await coveredTrainees(supabase, caller.athleteId, noDate);
    // How many, never who: it may be that they are under 21.
    const leftOut = noDate.size ? { coveredWithoutBirthDate: noDate.size } : {};
    const members = isManager
      ? academyRows
      // Shared trainees included: every coach of a trainee sees them.
      : academyRows.filter((a) => coachesTrainee(coachMap, a.id, caller.athleteId) || (covered.has(a.id) && a.approved !== false));
    const scope: 'academy' | 'coach' = isManager ? 'academy' : 'coach';
    // Can a trainee have several coaches yet (migration 135)? The manager's
    // "שיבוץ מאמנים" picker says "one coach until the database update" when not.
    const multiCoach = isManager && hasPairing ? await multiCoachRead : undefined;

    // The goal bands (דבוקות). Read whole — six rows — and sent to every staff
    // caller: a coach needs the band names to read their own trainees, not only
    // the manager who assigns them. Guarded and read before the empty-roster
    // return, so the band list is available to an academy with nobody in it yet
    // (which is exactly when it's being set up).
    const missing: MembersPart[] = [];
    const bandById = new Map<string, AcademyBand>();
    if (hasPairing) {
      const { data: bandRows, error: bandErr } = await bandsRead;
      if (!bandErr) {
        for (const b of bandRows || []) bandById.set(b.id, toBand(b));
      } else if (!isSchemaMissing(bandErr)) {
        console.error('academy members: bands not read:', errorCode(bandErr));
        missing.push('bands');
      }
    }
    const allBands = [...bandById.values()];
    // A level that was closed while somebody was in it (`inactiveBand`). Not known while the levels themselves were not read.
    const closedIds = !hasPairing || missing.includes('bands') ? []
      : [...new Set(members.map((a) => a.academy_band_id as string | null).filter((id): id is string => !!id && !bandById.has(id)))];
    const closed = closedIds.length ? await closedLevels(supabase, caller.athleteId, closedIds) : null;

    if (!members.length) {
      return NextResponse.json({
        weekStart,
        members: [] as AcademyMember[],
        groups: [] as AcademyGroupSummary[],
        coaches: rollupCoaches([], coachRoster),
        bands: rollupBands([], allBands),
        team: emptyTeamTotals(),
        pending: { registrations: 0, results: 0 },
        scope,
        multiCoach,
        ...leftOut,
        ...(missing.length ? { missing } : {}),
        // F-03: nobody to count; null before pairing exists, as below.
        ...(isManager ? { noCoachCount: hasPairing ? 0 : null } : {}),
        ...(isManager ? await messageApproval(false) : {}),
      });
    }

    const memberIds = members.map((a) => a.id);

    // Whether pairing is even possible yet — see `academyHasCoaches` in
    // deriveAttention. Read off the athletes rows so it holds for a coach's own
    // scoped payload too, where `coachRoster` is deliberately empty.
    const academyHasCoaches = hasPairing && rows.some((a) => isStaffRole(a.role));

    // Same guard, one axis over: with no bands defined there is nothing to assign,
    // so "no band" would be one setup task reported once per trainee. 077 seeds
    // six, so in practice this is only false on an unmigrated schema.
    const academyHasBands = hasPairing && allBands.length > 0;

    const awayRead = readAway(supabase, memberIds);
    const handlingRead = handledSwitch(supabase, caller.athleteId).catch(() => null);
    // `academy_no_plan_said`, asked only when it could change something: somebody here has no club group.
    const alone = members.filter((a) => a.group_id === null).map((a) => a.id as string);
    const noPlanSaidRead = alone.length ? noPlanSaidOn(supabase) : Promise.resolve(false);
    // Nobody is told of a draft of their own week, here neither.
    const asked = new Set(alone.filter((id) => id !== caller.athleteId));
    // With `native_watch_send_ready` on for the caller, of everybody in the list (their page of the watches asks it); off or not read = of `asked` alone.
    const everyDraftRead = isFeatureEnabled('native_watch_send_ready', caller.athleteId, supabase).catch(() => false);
    const draftsRead = everyDraftRead.then((every) => withWeekDraft(supabase, every ? memberIds.filter((id) => id !== caller.athleteId) : [...asked], weekStart));
    // An account with no athlete row writes no week (plan-builder `gate`).
    const ownWeeksRead = searchParams.get('personalWeek') === '1' && caller.athleteId
      ? personalWeeks(supabase, members.filter((a) => !covered.has(a.id) && a.id !== caller.athleteId).map((a) => a.id as string), weekStart)
      : null;
    // Only of the members already in this answer; a coach hears it only where the online academy is on for them.
    const tracksRead = tracksFor(supabase, { athleteId: caller.athleteId, manager: isAcademyManager(caller) }, memberIds);
    // What the end of the answer needs and no run decides: asked now, beside the runs, and not one after another once they are read.
    const appleRead = isFeatureEnabled('academy_resend_apple', caller.athleteId, supabase).catch(() => false)
      .then((on) => (on ? loadAppleAthleteIds(supabase, members.filter((a) => !a.garmin_auth).map((a) => a.id)) : null));
    // The caller's own trainees, and everybody for whoever runs the academy: they may know what kind of break it is.
    const awayFieldsRead = awayRead.then((r) => awayById(supabase, r ?? [], israelToday(), caller.athleteId, (id) => !covered.has(id), (id) => covered.has(id)));
    const own = members.filter((a) => !covered.has(a.id)).map((a) => ({ id: a.id as string, coachIds: coachesOf(coachMap, a.id) }));
    const aboutRead = Promise.all([reportsOpenBefore(supabase, covered), limitationsOnFile(supabase, covered),
      Promise.all([awayRead, awayFieldsRead]).then(([r, away]) => injuryList(supabase, caller, own, r, away))]);
    const settingsRead = loadAcademySettings();
    const approvalRead = isManager ? messageApproval(false) : Promise.resolve({});
    // An error is thrown where the answer is used; on a request that failed before that, it is nobody's.
    for (const read of [appleRead, awayFieldsRead, aboutRead, settingsRead, approvalRead]) read.catch(() => {});
    // Activity aggregation. Paged because PostgREST caps a response at 1000
    // rows and all-time totals would silently undercount past that — the same
    // trap /api/academy/stats already guards.
    const tailRead = Promise.all([
      // The list stands without the week's plan numbers; then nobody is flagged on them.
      computeAcademyWeekAdherence({ weekStart }).catch((err: unknown) => {
        console.error('academy members: week not graded:', errorCode(err));
        return null;
      }),
      supabase.from('benchmark_results').select('id', { count: 'exact', head: true })
        .eq('coach_id', COACH_ID).eq('status', 'pending'),
      supabase.from('weekly_plans').select('athlete_id, manual:parsed_workouts->manual').in('athlete_id', memberIds).eq('week_start_date', weekStart),
      readAllRows<{ athlete_id: string; status: string | null }>((from, to) => supabase.from('academy_tests').select('athlete_id, status').in('athlete_id', memberIds).order('id').range(from, to)),
      planOutsideFrom(supabase, memberIds),
    ]);
    // Ordered, and the shared pager (lib/supabase/paginate): the hand-rolled walk had
    // no order, so a page boundary could repeat or skip a run, and went one page at a time.
    const readRuns = (since: string) => fetchAllRows<any>((from, to) => {
      const q = supabase
        .from('athlete_activities')
        .select('athlete_id, distance, duration, start_time, activity_type').or(RUNS_ONLY_OR)
        .in('athlete_id', memberIds);
      return q.gte('start_time', since).order('start_time').order('id').range(from, to);
    }).then((rows) => rows.filter((r: { activity_type?: string | null }) => isRunActivityType(r.activity_type)));   // runs only (#82)
    // Counted from this week's Sunday, so that the sums are asked with the same date all week. A day before the asked week, as below.
    const dayBefore = addDaysToDateStr(weekStart, -1);
    const fresh = addDaysToDateStr(planWeekStartOf(), -FRESH_DAYS);
    const since = dayBefore < fresh ? dayBefore : fresh;
    // When they can't all be read, the last weeks still say who runs; only the totals are then unknown. If those fail too it
    // is an error: with no runs everybody reads as "inactive".
    const [acts, before] = await Promise.all([readRuns(since), runsBefore(memberIds, since)]).catch(async (err: unknown) => {
      console.error('academy members: runs of all time not read, reading the last weeks:', errorCode(err));
      missing.push('totals');
      const recent = addDaysToDateStr(israelToday(), -RECENT_DAYS);
      return [await readRuns(dayBefore < recent ? dayBefore : recent), {} as Record<string, RunsBefore>] as const;
    });
    const totalsUnknown = missing.includes('totals');

    type Acc = { km: number; runs: number; dur: number };
    const zero = (): Acc => ({ km: 0, runs: 0, dur: 0 });
    const week = new Map<string, Acc>();
    const all = new Map<string, Acc>();
    const lastAt = new Map<string, string>();

    for (const [id, { last, ...sums }] of Object.entries(before)) {
      all.set(id, sums);
      lastAt.set(id, last);
    }
    for (const r of acts) {
      const dist = Number(r.distance) || 0;
      const dur = Number(r.duration) || 0;
      const a = all.get(r.athlete_id) || zero();
      a.km += dist; a.runs += 1; a.dur += dur;
      all.set(r.athlete_id, a);

      // Bucket by the activity's OWN week key, not a string compare against the
      // week start — the caller can ask for a past week, where ">=" would sweep in
      // everything since.
      // The PLAN week (Sun-Sat), for staff (launch N18): bucketed by the Monday watch week,
      // a trainee who ran on Sunday read "לא רץ השבוע", 0 km, on Sunday and Monday — the
      // days a coach looks at the new week — while the plan beside it counted that run.
      if (r.start_time && planWeekStartOf(activityLocalDateStr(r.start_time)) === weekStart) {
        const w = week.get(r.athlete_id) || zero();
        w.km += dist; w.runs += 1; w.dur += dur;
        week.set(r.athlete_id, w);
      }
      const prev = lastAt.get(r.athlete_id);
      if (r.start_time && (!prev || r.start_time > prev)) lastAt.set(r.athlete_id, r.start_time);
    }

    // Planned-vs-actual for the same week (the compliance tab's and the weekly cron's own
    // implementation), the pending results queue, whose PERSONAL week is still unwritten
    // and who has an approved test: four reads that need only the member ids, together
    // (they ran one after another, 2026-10-20 speed pass). Each guarded as before — a read
    // error reads as "unknown", never as a false alarm.
    const [adherence, pend, plansRes, testsRes, outside] = await tailRead;
    const adherenceById = new Map((adherence?.athletes ?? []).map((a) => [a.athleteId, a.week]));
    const pendingResults = pend.error ? 0 : pend.count || 0;
    if (pend.error && !isSchemaMissing(pend.error)) {
      console.error('academy members: pending results not counted:', errorCode(pend.error));
      missing.push('results');
    }
    if (!adherence) missing.push('week');
    const personal = new Set<string>();
    const personalKnown = !plansRes.error;
    if (personalKnown) for (const r of (plansRes.data || []) as Array<{ athlete_id: string; manual?: unknown }>) if (r.manual !== true) personal.add(r.athlete_id); // a race is not their coach's week
    // No club group today and no week their coach wrote: the club's workouts are nobody's plan for them, by the condition of the week
    // board (api/academy/week-board, `ownWeek`). A week that is written and not out is not "no plan": it stays as it was. So do weeks
    // or drafts that were not read. For this answer alone: the reports and the jobs that send grade the week by themselves
    // (lib/academy/report).
    const [everyDraft, drafts] = await Promise.all([everyDraftRead, draftsRead]);
    const ownWeeks = await ownWeeksRead;
    const noPlanSaid = personalKnown && await noPlanSaidRead;
    const hasNoPlan = (a: { id: string; group_id?: string | null }) => noPlanSaid && a.group_id === null && !personal.has(a.id) && asked.has(a.id) && drafts?.has(a.id) === false;
    const tested = new Set<string>();
    const testsKnown = !testsRes.error;
    if (testsKnown) {
      for (const r of testsRes.data || []) if ((r.status ?? 'approved') === 'approved') tested.add(r.athlete_id);
    }

    const tracks = await tracksRead;
    const awayRows = await awayRead;
    const appleIds = await appleRead;
    const away = await awayFieldsRead;
    const [openBefore, limited, injuries] = await aboutRead;
    // `no_run_alert_handled` (lib/coach/no-run-handled.ts). Off or not read = nobody, and every alert is as before.
    const noRun = await membersNoRun(supabase, caller.athleteId, memberIds.map((id) => { const at = lastAt.get(id); return { id, lastRun: at ? activityLocalDateStr(at) : null }; }), away, await handlingRead);
    const nowMs = israelDateAnchor().getTime();

    const everybody: AcademyMember[] = members.map((a) => {
      const w = week.get(a.id) || zero();
      const t = all.get(a.id) || zero();
      const adh = hasNoPlan(a) ? undefined : adherenceById.get(a.id);
      const last = lastAt.get(a.id) || null;
      const daysSince = last
        ? Math.max(0, Math.floor((nowMs - new Date(last).getTime()) / 86_400_000))
        : null;
      const hasGarmin = !!a.garmin_auth;
      const hasStrava = !!a.strava_auth;
      // `approved` predates the column guard above; absent means "not gated".
      const approved = a.approved !== false;
      const planned = adh?.plannedCount ?? 0;
      const completed = adh?.completedCount ?? 0;
      const completionRate = completionRateOf(planned, completed);
      const academyCoachIds = coachesOf(coachMap, a.id);
      const academyCoachId = academyCoachIds[0] ?? null;
      const band = a.academy_band_id ? bandById.get(a.academy_band_id) || null : null;
      const track = tracks?.get(a.id);
      const cover = covered.get(a.id);
      const planOutside = isPlanOutside(outside, a.id, weekStart) && !personal.has(a.id);
      // A stored 0 is a real decision ("runs exactly at band pace"), so this
      // cannot be `|| null` — that would erase it and silently fall back to the
      // band's own offset.
      const paceOffsetSec = typeof a.academy_pace_offset_sec === 'number'
        ? a.academy_pace_offset_sec
        : null;

      return {
        athleteId: a.id,
        name: a.name,
        email: cover ? '' : a.email,
        avatarUrl: a.avatar_url || null,
        groupId: a.group_id || null,
        groupName: a.groups?.name ? groupDisplayName(a.groups.name) : null,
        academyCoachId,
        academyCoachName: academyCoachId ? coachNames.get(academyCoachId) || null : null,
        academyCoachIds,
        academyCoachNames: academyCoachIds.map((id) => coachNames.get(id) || ''),
        band,
        ...(closed?.has(a.academy_band_id) && !cover ? { inactiveBand: closed.get(a.academy_band_id) } : {}),
        paceOffsetSec,
        status: a.status || null,
        role: a.role || null,
        approved,
        hasWatch: hasGarmin || hasStrava,
        hasGarmin,
        ...(appleIds?.has(a.id) ? { appleWatch: true as const } : {}),
        hasStrava,
        joinedAt: a.created_at || null,
        academyJoinedOn: a.academy_joined_on || null,
        weekKm: round1(w.km),
        weekRuns: w.runs,
        weekDurationMin: toMin(w.dur),
        totalKm: round1(t.km),
        totalRuns: t.runs,
        ...(totalsUnknown ? { totalsUnknown } : {}),
        lastActivityAt: last,
        daysSinceActivity: daysSince,
        plannedCount: planned,
        hasPersonalPlan: personalKnown && !planOutside ? personal.has(a.id) : undefined,
        ...(planOutside ? { planOutside: true as const } : {}),
        ...(drafts && (everyDraft ? a.id !== caller.athleteId : asked.has(a.id)) ? { weekDraft: drafts.has(a.id) } : {}),
        ...(ownWeeks?.of.has(a.id) ? { personalWeek: ownWeeks.of.get(a.id) } : {}),
        hasTest: testsKnown ? tested.has(a.id) : undefined,
        ...(track === 'u21' ? { academyTrackOff: 'u21' as const } : track !== undefined ? { academyTrack: track } : {}),
        lastSeenAt: a.last_seen_at || null,
        ...away.get(a.id),
        ...injuries?.of.get(a.id),
        completedCount: completed,
        // With the days' second workouts, when the week has any (same-day.ts): the same counts as the trainee's week.
        ...(adh?.all ? { all: { plannedCount: adh.all.plannedCount, completedCount: adh.all.completedCount } } : {}),
        completionRate,
        ...noRun.get(a.id),
        attention: ((all: AttentionReason[]) => (noRun.has(a.id) ? withoutNoRun(all, w.runs) : all))(deriveAttention({
          approved,
          hasWatch: hasGarmin || hasStrava,
          daysSinceActivity: daysSince,
          weekRuns: w.runs,
          plannedCount: adherence ? planned : null,
          planOutside,
          completionRate: adh?.all ? completionRateOf(adh.all.plannedCount, adh.all.completedCount) : completionRate,
          hasCoach: academyCoachIds.length > 0,
          academyHasCoaches,
          hasBand: academyHasBands ? !!band : undefined,
        })),
        ...(cover ? { covering: { coachId: cover.coachId, coachName: coachNames.get(cover.coachId) || null, to: cover.to }, openReportBefore: openBefore && openBefore.has(a.id), limitationOnFile: limited && limited.has(a.id) } : {}),
      };
    });

    const byKm = (x: AcademyMember, y: AcademyMember) => y.weekKm - x.weekKm || x.name.localeCompare(y.name);
    const result = everybody.filter((m) => !m.covering);
    const standing = everybody.filter((m) => m.covering);
    const trainees = result.filter((m) => m.approved);
    return NextResponse.json({
      weekStart,
      members: result.sort(byKm),
      ...(standing.length ? { covered: standing.sort(byKm) } : {}),
      ...leftOut,
      groups: rollupGroups(trainees),
      coaches: rollupCoaches(trainees, coachRoster) as AcademyCoachSummary[],
      // Doc p.2: a pack takes up to 20 (settings packCapacity) — the rollup says which is over.
      bands: rollupBands(trainees, allBands, (await settingsRead).packCapacity),
      team: rollupTeam(trainees),
      pending: {
        registrations: result.filter((m) => !m.approved).length,
        results: pendingResults,
      },
      ...(ownWeeks?.unread ? { personalWeekUnread: true } : {}),
      ...(everyDraft && !drafts ? { weekDraftUnread: true } : {}),
      scope,
      ...(missing.length ? { missing } : {}),
      ...(awayRows ? {} : { availabilityUnread: true }),
      ...(injuries?.unread ? { injuryListUnread: true } : {}),
      multiCoach,
      // F-03 "בלי מאמן": the manager's read only, from the members already in this payload.
      ...(isManager ? { noCoachCount: noCoachCountOf(result, academyHasCoaches) } : {}),
      // Item 142: what is told to several trainees waits for an approval (POST …/members/bulk).
      ...await approvalRead,
    });
  } catch (error: any) {
    console.error('Academy members error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to load members'), { status: 500 });
  }
}

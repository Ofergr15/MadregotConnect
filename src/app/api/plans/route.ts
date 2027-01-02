import { clubWeekDenied } from '@/lib/plans/write-gate';
import { withTypedPaces } from '@/lib/academy/typed-paces';
import { after, NextRequest, NextResponse } from 'next/server';
import { logWeek, tellWeekAdmins } from '@/lib/week-setup/server';
import { weekPlanUploadedCopy } from '@/lib/notifications/catalog';
import { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { requireSession, authError } from '@/lib/auth-session';
import type { ParsedWorkout } from '@/lib/ai/types';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { onePracticeRow } from '@/lib/plans/one-practice';
import { saveTraineeWeeks, saveWeekPlanRow, type TraineeWeek } from '@/lib/plans/save-week';
import { CLUB, WEEK_BUSY, changedSince, clubChangedBody, clubDaysChanged, clubWeekVersion, holdWeeks, inWeekTurn, packsOf, storedWeekVersion, weekChangedBody } from '@/lib/plans/week-guard';
import { isManualPlan } from '@/lib/plans/scope-server';
import { academyTraineesNotYours } from '@/lib/academy/pairing-server';
import { COACH_ID } from '@/lib/constants';
import { DELETE_REFUSED, sentDeleteRefused } from '@/lib/deletes/sent';
import { planDelivered } from '@/lib/watch/delivered';
import { askedDayBody } from '@/lib/plans/bad-day';
import { keptKeys, recordLegacyPlanWrite } from '@/lib/plan-builder/server';
import { timedBeside } from '@/lib/plan-builder/timed-beside';
import { workoutVersion } from '@/lib/plan-builder/week-version';
import { saveWorkoutsToLibrary } from '@/lib/workouts/library';
import { carryMark } from '@/lib/plans/carry-mark';
import { hasDayWithoutNumbers, keysMayMove } from '@/lib/plans/keep-keys';
import { PLAN_STATUSES, normalizePlanStatus } from '@/lib/plans/plan-status';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 120; // one save may be for many trainees

const MOST_TRAINEES = 200;
const badRequest = (error: string) => NextResponse.json({ error, code: 'bad_request' }, { status: 400 });

/**
 * POST /api/plans - Create a new weekly plan
 * Body: { coach_id, week_start_date, original_input, parsed_workouts, status, athlete_id? }
 * athlete_id (optional) scopes the plan to a single academy athlete; omit for a
 * group-wide plan.
 * weekVersion? (with athlete_id): the one GET gave with the week on the screen, '' when it gave none. A day somebody
 * else changed since → 409 { error, code: 'week_changed', trainees: [{ athleteId, name, days, weekVersion }] }, nothing
 * saved. Saved again with the weekVersion of that answer, it goes. Without it the week is replaced whole, as before.
 * The same week for several trainees: trainees: [{ athlete_id, parsed_workouts, weekVersion? }] in place of athlete_id and
 * parsed_workouts → { plans: [{ athlete_id, plan }] }, plan null = that one was not saved. One changed day stops them all.
 * One who is not the caller's trainee does too: 403 { code: 'forbidden', notYours: [their ids] }.
 * A trainee's week that is up (pushed or partial) and is saved with status 'draft' keeps its status; the answer says which.
 * The club's week with status 'draft' (or ifWeekExists: 'refuseSent'): one that was sent already stays, 409 { code: 'week_sent', plan }.
 * 409 code 'week_busy': one of these weeks is being saved at this moment, nothing saved.
 * quiet: true (the club's week) = the admins get no "plan uploaded" message: a week imported from its file. The week's log has it.
 * `timedCancelled: true` beside the club's plan: as in PUT.
 * `besideTimed: ''` (the club's week, saved as a draft) = this page can ask: another week is timed in the plan builder and would take this one's place
 * at its hour → 409 { error, code: 'week_timed', publishAt, timedKey }, nothing saved. The same save with `besideTimed: timedKey` goes. Not sent = saved, as before. PUT too.
 * Any status but 'draft', with a workout whose name still asks for its day (lib/plans/bad-day ASK_DAY) → 400 { error, code: 'bad_day', workouts }, nothing saved.
 */
export async function POST(req: NextRequest) {
  const auth = await requireSession(req);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { coach_id, week_start_date, original_input, parsed_workouts, status = 'draft', athlete_id, weekVersion, trainees, ifWeekExists, quiet, besideTimed } = body;

    // Refused rather than ignored: a save that asked for the check never goes out without it.
    if (weekVersion !== undefined && (typeof weekVersion !== 'string' || !athlete_id)) return badRequest('weekVersion must be a text, with athlete_id');
    const many = trainees === undefined ? null : traineeWeeks(trainees);
    if (many === 'bad' || (many && (athlete_id || parsed_workouts))) return badRequest(`trainees must be 1 to ${MOST_TRAINEES} different { athlete_id, parsed_workouts, weekVersion? }, instead of athlete_id and parsed_workouts`);

    const refuseSent = ifWeekExists === 'refuseSent';
    if (refuseSent && (athlete_id || many)) return badRequest("ifWeekExists: 'refuseSent' is for the club's week; a trainee's is weekVersion");

    if (!coach_id || !week_start_date || !(parsed_workouts || many)) {
      return NextResponse.json(
        { error: 'coach_id, week_start_date, and parsed_workouts are required' },
        { status: 400 }
      );
    }

    // Single-club app: every plan lives under the club's COACH_ID (all 23 prod rows do), and
    // readers look it up there. A body-supplied coach_id is a caller-chosen identity, so it is
    // checked, never trusted: anything else would write a plan no screen reads.
    if (coach_id !== COACH_ID) {
      return NextResponse.json({ error: 'Unknown coach_id' }, { status: 400 });
    }

    // weekly_plans.status is the Postgres enum plan_status: an old client's 'published' is 'pushed',
    // anything else outside the enum is a 400 here instead of a 22P02 → 500 from the write (R16).
    // An explicit null is the default too, as an omitted status always was.
    const checked = normalizePlanStatus(status ?? 'draft');
    if (!checked.ok) {
      return NextResponse.json({ error: checked.error, code: 'invalid_plan_status' }, { status: 400 });
    }

    if (checked.status !== 'draft') {
      for (const parsed of many ? many.map((w) => w.parsed) : [parsed_workouts]) {
        const askedDay = askedDayBody(parsed, 'publish');
        if (askedDay) return NextResponse.json(askedDay, { status: 400 });
      }
    }

    // A personal week for an academy trainee is their coaches' and the manager's
    // to write, not any staff account's (pairing-server.ts academyTraineesNotYours).
    if (athlete_id && (await academyTraineesNotYours(auth.user, [String(athlete_id)])).length) {
      return NextResponse.json({ error: 'Not your trainee' }, { status: 403 });
    }

    const notYours = many ? await academyTraineesNotYours(auth.user, many.map((w) => w.athleteId)) : [];
    if (notYours.length) {
      return NextResponse.json({ error: 'Not your trainee', code: 'forbidden', notYours }, { status: 403 });
    }

    const supabase = createServerClient();

    const refused = await clubWeekDenied(auth.user, many ? many.map((w) => w.athleteId) : athlete_id ? [String(athlete_id)] : null, supabase);
    if (refused) return refused;

    const checkedWeeks: TraineeWeek[] | null = many
      ?? (weekVersion === undefined ? null : [{ athleteId: String(athlete_id), parsed: parsed_workouts, weekVersion }]);
    if (checkedWeeks) {
      const saved = await saveTraineeWeeks(supabase, {
        weekStart: String(week_start_date), status: checked.status, originalInput: original_input || null, by: auth.user.athleteId ?? null, kind: 'pwa', keepSent: true,
      }, checkedWeeks);
      if (saved.status === 'busy') return NextResponse.json(WEEK_BUSY, { status: 409 });
      if (saved.status === 'changed') return NextResponse.json(await weekChangedBody(supabase, saved.changed), { status: 409 });
      for (const r of saved.rows) if (r.error) console.error('Error creating plan:', errorCode(r.error));
      if (saved.rows.every((r) => !r.data)) return NextResponse.json({ error: 'Failed to create plan', code: 'internal' }, { status: 500 });
      return NextResponse.json(many ? { plans: saved.rows.map((r) => ({ athlete_id: r.athleteId, plan: r.data })) } : { plan: saved.rows[0].data }, { status: 201 });
    }

    if (!athlete_id && checked.status === 'draft' && typeof besideTimed === 'string') {
      const timed = await timedBeside(supabase, String(week_start_date), parsed_workouts, besideTimed);
      if (timed) return NextResponse.json(timed, { status: 409 });
    }

    // The coach save (normalize → check-then-update/insert → cache → version → workout library)
    // lives in lib/plans/save-week.ts so item 12's coach approve takes the same path.
    const { data, error, existed, sent, timedCancelled } = await saveWeekPlanRow(supabase, {
      weekStart: String(week_start_date),
      parsed: parsed_workouts,
      status: checked.status,
      athleteId: athlete_id ? String(athlete_id) : null,
      originalInput: original_input || null,
      by: auth.user.athleteId ?? null,
      kind: 'pwa',
      // Asked for or not: a page opened before the planner learned to ask would take the week off every runner's phone.
      refuseSent: refuseSent || (!athlete_id && checked.status === 'draft'),
      keepSent: true,
    });
    if (sent) return NextResponse.json({ error: 'A plan for this week was sent meanwhile', code: 'week_sent', plan: withClubVersion(sent) }, { status: 409 });

    if (error) {
      console.error('Error creating plan:', errorCode(error));
      return NextResponse.json(
        { error: 'Failed to create plan' },
        { status: 500 }
      );
    }

    // The club's week (not one runner's): in the week's log, and — when the coach uploaded it —
    // the admins hear it is their turn (lib/week-setup, Ofer 10-24). After the reply.
    if (!athlete_id) {
      const who = { athleteId: auth.user.athleteId, name: auth.user.name };
      const isAdmin = auth.user.isSuperUser || auth.user.role === 'admin' || !!auth.user.roles?.includes('admin');
      after(async () => {
        await logWeek(supabase, String(week_start_date), who, 'workouts', 'plan_uploaded', existed ? 'עודכנה' : undefined);
        if (!isAdmin && quiet !== true) await tellWeekAdmins(supabase, String(week_start_date), who.athleteId,
          (locale) => weekPlanUploadedCopy(locale, { week: String(week_start_date), name: who.name }));
      });
    }
    return NextResponse.json({ plan: athlete_id || !data ? data : withClubVersion(data), ...(!athlete_id && timedCancelled ? { timedCancelled } : {}) }, { status: 201 });
  } catch (error: any) {
    console.error('Create plan error:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to create plan' },
      { status: 500 }
    );
  }
}

/** The club's week as an answer gives it: with the weekVersion for the next PUT. */
const withClubVersion = <T extends object>(row: T) => ({ ...row, weekVersion: clubWeekVersion((row as { parsed_workouts?: unknown }).parsed_workouts) });
/** A draft that was saved when the reader still cut a practice in parts: the page gets, and saves, one workout. Its version is of the row as it is. */
const inOnePiece = <T extends { status?: unknown; parsed_workouts?: unknown }>(row: T): T => (row.status === 'draft' ? { ...row, parsed_workouts: onePracticeRow(row.parsed_workouts) } : row);

/** The `trainees` of a save, or 'bad': each once, with a week, and a version that is a text when it is there. */
function traineeWeeks(v: unknown): TraineeWeek[] | 'bad' {
  if (!Array.isArray(v) || !v.length || v.length > MOST_TRAINEES) return 'bad';
  const out: TraineeWeek[] = [];
  for (const x of v as Array<{ athlete_id?: unknown; parsed_workouts?: unknown; weekVersion?: unknown } | null>) {
    if (typeof x?.athlete_id !== 'string' || !x.athlete_id || !x.parsed_workouts || (x.weekVersion !== undefined && typeof x.weekVersion !== 'string')) return 'bad';
    out.push({ athleteId: x.athlete_id, parsed: x.parsed_workouts, weekVersion: x.weekVersion });
  }
  return new Set(out.map((w) => w.athleteId)).size === out.length ? out : 'bad';
}

/**
 * GET /api/plans - List plans for a coach
 * Query: ?coach_id=xxx            → group-wide plans (athlete_id IS NULL)
 *        ?coach_id=xxx&athlete_id=yyy → an individual academy athlete's plans
 *        &week_start_date=YYYY-MM-DD  → just that week
 *
 * `week_start_date` is a narrowing-only filter and every caller passes it.
 * `parsed_workouts` is ~22 KB per week, so the unfiltered list was a 245 KB
 * response that grew with every week of the season — and all four call sites
 * did the same thing with it: `.find(p => p.week_start_date === weekStart)`,
 * i.e. threw away all but one row. Left optional so an old cached client (or a
 * future consumer that genuinely wants the season) still gets the full list.
 */
export async function GET(req: NextRequest) {
  const auth = await requireSession(req);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const coach_id = searchParams.get('coach_id');
    const athlete_id = searchParams.get('athlete_id');
    const week_start_date = searchParams.get('week_start_date');

    if (!coach_id) {
      return NextResponse.json(
        { error: 'coach_id is required' },
        { status: 400 }
      );
    }

    const supabase = createServerClient();

    // Explicit columns, not `select('*')`. `parsed_workouts` has to stay — the
    // planner picks the current week out of this list and AcademyPlanComposer
    // imports the group lane from it — but `original_input` is the coach's raw
    // pasted prompt, and no consumer of this list has ever read it: it's
    // declared on `SavedPlanSummary` and never referenced. On a season's worth
    // of weeks that was the bulk of a ~439 KB response, downloaded every time
    // the planner mounts.
    const runQuery = (scoped: boolean) => {
      let q = supabase
        .from('weekly_plans')
        // `athlete_id` is filtered on below but NOT projected, on purpose: the
        // fallback under this exists for a database where that column hasn't
        // been migrated yet, and naming it in the select list would make the
        // fallback query fail for the same reason as the scoped one — taking the
        // planner down entirely instead of degrading to the unscoped list.
        .select('id, coach_id, week_start_date, status, created_at, parsed_workouts')
        .eq('coach_id', coach_id)
        .order('week_start_date', { ascending: false });
      // Applied outside the `scoped` branch: this column predates athlete_id, so
      // narrowing by week must survive the unmigrated-DB fallback too.
      if (week_start_date) q = q.eq('week_start_date', week_start_date);
      if (scoped) {
        // Individual-athlete plans, or the group list (excludes per-athlete rows).
        q = athlete_id ? q.eq('athlete_id', athlete_id) : q.is('athlete_id', null);
      }
      return q;
    };

    // Scope by athlete_id; if the column doesn't exist yet, fall back to the
    // unscoped list so the planner keeps working before the migration is applied.
    // ONLY for that error: without the column there are no personal rows to leak, but
    // after a timeout the unscoped list holds every trainee's personal week.
    let { data, error } = await runQuery(true);
    if (isMissingColumn(error, 'athlete_id')) {
      const fallback = await runQuery(false);
      data = fallback.data;
      error = fallback.error;
    }

    if (error) {
      console.error('Error fetching plans:', errorCode(error));
      return NextResponse.json(
        { error: 'Failed to fetch plans' },
        { status: 500 }
      );
    }

    // A trainee's rows, newest first in each week. Never a race that staff wrote: it holds the club's days, and the
    // planner's save would put them over the week their coach wrote.
    if (athlete_id) {
      data = (data ?? []).filter((r) => !isManualPlan(r))
        .sort((a, b) => String(b.week_start_date).localeCompare(String(a.week_start_date)) || String(b.created_at).localeCompare(String(a.created_at)));
    }

    // A week says which week it is, for the save to send back (weekVersion in POST and PUT).
    return NextResponse.json({ plans: data?.map((p) => (athlete_id ? { ...p, weekVersion: storedWeekVersion(p.parsed_workouts) } : inOnePiece(withClubVersion(p)))) ?? data });
  } catch (error: any) {
    console.error('Fetch plans error:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to fetch plans' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/plans - Delete a plan
 * Body: { plan_id }
 * What goes with it (ON DELETE CASCADE): the record of what was sent to watches (workout_deliveries) and the runs matched to its
 * workouts (activity_plan_matches). With `delete_sent_refused` on, a week that is on a watch is refused: 409 `week-sent`.
 */
export async function DELETE(req: NextRequest) {
  const auth = await requireSession(req);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { plan_id } = body;

    if (!plan_id) {
      return NextResponse.json(
        { error: 'plan_id is required' },
        { status: 400 }
      );
    }

    const supabase = createServerClient();

    // A trainee's personal row is their coaches' and the manager's, exactly as POST gates
    // it (QA 23.11 #2): load the row's owner before any write.
    const { data: target, error: targetErr } = await supabase
      .from('weekly_plans').select('athlete_id').eq('id', plan_id).maybeSingle();
    if (targetErr) {
      return NextResponse.json({ error: 'Failed to load plan' }, { status: 500 });
    }
    if (!target) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
    const owner = (target as any).athlete_id as string | null;
    if (owner && (await academyTraineesNotYours(auth.user, [String(owner)])).length) {
      return NextResponse.json({ error: 'Not your trainee' }, { status: 403 });
    }
    const refused = await clubWeekDenied(auth.user, owner ? [String(owner)] : null, supabase);
    if (refused) return refused;

    if (await sentDeleteRefused(supabase)) {
      const delivered = await planDelivered(supabase, plan_id);
      if (delivered === null) return NextResponse.json(DELETE_REFUSED.weekUnread, { status: 503 });
      if (delivered) return NextResponse.json(DELETE_REFUSED.week, { status: 409 });
    }

    const { error } = await supabase
      .from('weekly_plans')
      .delete()
      .eq('id', plan_id);

    if (error) {
      console.error('Error deleting plan:', errorCode(error));
      return NextResponse.json(
        { error: 'Failed to delete plan' },
        { status: 500 }
      );
    }

    revalidateWeeklyPlans();
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Delete plan error:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to delete plan' },
      { status: 500 }
    );
  }
}

/** The days (0 = Sunday) that hold something else than they did when this save read them, and than what it writes. Boards and marks count. */
function daysWrittenMeanwhile(was: unknown, now: unknown, writing: unknown): number[] {
  const [before, is, mine] = [was, now, writing].map(packsOf);
  const day = (pack: ParsedWorkout[], d: number) => JSON.stringify(pack.filter((w) => w?.dayOfWeek === d).map((w) => [workoutVersion(w), w.clipboardImageUrl, w.clipboardText]));
  return [0, 1, 2, 3, 4, 5, 6].filter((d) => is.some((pack, i) => day(pack, d) !== day(before[i], d) && day(pack, d) !== day(mine[i], d)));
}

/**
 * PUT /api/plans - Update a plan's status and/or workouts
 * Body: { plan_id, status?, parsed_workouts?, weekVersion? } (weekVersion: with parsed_workouts, as in POST)
 * The club's week takes one too: GET, POST and PUT answer it with the week, and a day somebody else changed since →
 * 409 { error, code: 'week_changed', days, weekVersion }, nothing saved. Without it the week is replaced, as before; only a
 * day written while this save waited for its turn (its boards too) is the same 409.
 * `timedCancelled: true` beside the club's plan: a version of the week was timed for later in the plan builder, and this
 * save cancelled that. It stays a draft there until it is timed or published again.
 * A week that is up, or goes up here, with a workout whose name still asks for its day → 400 { code: 'bad_day' }, as in POST. A status
 * alone is not refused when the week reached a watch: it says what a send ended with.
 */
export async function PUT(req: NextRequest) {
  const auth = await requireSession(req);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { plan_id, status, parsed_workouts, weekVersion, onlyWhileSent, onlyWhileDraft, besideTimed } = body;
    // onlyWhileSent: true, with a status alone: what a send ended with. A week taken back meanwhile stays back, 409 week_taken_back.
    if (onlyWhileSent !== undefined && (onlyWhileSent !== true || !status || parsed_workouts)) return badRequest('onlyWhileSent: true goes with status alone');
    // onlyWhileDraft: true, with parsed_workouts alone: a new text for the club's draft. Published meanwhile → 409 week_sent, nothing written.
    if (onlyWhileDraft !== undefined && (onlyWhileDraft !== true || status || !parsed_workouts)) return badRequest('onlyWhileDraft: true goes with parsed_workouts alone');
    if (weekVersion !== undefined && (typeof weekVersion !== 'string' || !parsed_workouts)) return badRequest('weekVersion must be a text, with parsed_workouts');

    if (!plan_id) {
      return NextResponse.json(
        { error: 'plan_id is required' },
        { status: 400 }
      );
    }

    if (!status && !parsed_workouts) {
      return NextResponse.json(
        { error: 'At least one of status or parsed_workouts is required' },
        { status: 400 }
      );
    }

    // Same enum check as POST (R16), before any read: 'published' → 'pushed', anything else → 400.
    const checked = status ? normalizePlanStatus(status) : null;
    if (checked && !checked.ok) {
      return NextResponse.json({ error: checked.error, code: 'invalid_plan_status' }, { status: 400 });
    }

    const supabase = createServerClient();

    // A trainee's personal row is their coaches' and the manager's, exactly as POST gates
    // it (QA 23.11 #2): load the row's owner before any write.
    const { data: target, error: targetErr } = await supabase
      .from('weekly_plans').select('athlete_id, week_start_date, parsed_workouts, status').eq('id', plan_id).maybeSingle();
    if (targetErr) {
      return NextResponse.json({ error: 'Failed to load plan' }, { status: 500 });
    }
    if (!target) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
    const owner = (target as any).athlete_id as string | null;
    if (owner && (await academyTraineesNotYours(auth.user, [String(owner)])).length) {
      return NextResponse.json({ error: 'Not your trainee' }, { status: 403 });
    }
    const refused = await clubWeekDenied(auth.user, owner ? [String(owner)] : null, supabase);
    if (refused) return refused;

    const was = (target as { status?: unknown }).status;
    const goesUp = !!checked?.ok && checked.status !== 'draft' && was === 'draft' && !onlyWhileSent;
    if (parsed_workouts ? !onlyWhileDraft && (checked?.ok ? checked.status : was) !== 'draft' : goesUp) {
      const askedDay = askedDayBody(parsed_workouts || (target as { parsed_workouts?: unknown }).parsed_workouts, goesUp ? 'publish' : 'save');
      if (askedDay && (parsed_workouts || await planDelivered(supabase, plan_id) === false)) return NextResponse.json(askedDay, { status: 400 });
    }

    // A week that is up, or goes up with this save, cancels the timed one instead (recordLegacyPlanWrite).
    if (!owner && parsed_workouts && was === 'draft' && (checked?.ok ? checked.status : was) === 'draft' && typeof besideTimed === 'string') {
      const timed = await timedBeside(supabase, String((target as { week_start_date?: unknown }).week_start_date).slice(0, 10), parsed_workouts, besideTimed);
      if (timed) return NextResponse.json(timed, { status: 409 });
    }

    const updates: Record<string, unknown> = {};
    if (checked?.ok) updates.status = checked.status;
    if (onlyWhileSent) {
      const { data: still, error: stillErr } = await supabase.from('weekly_plans').update(updates).eq('id', plan_id).in('status', [...PLAN_STATUSES]).select('id');
      if (stillErr) return NextResponse.json({ error: 'Failed to update plan' }, { status: 500 });
      if (!still?.length) return NextResponse.json({ error: 'The week was taken back meanwhile', code: 'week_taken_back' }, { status: 409 });
    }
    // Same normalization as POST — an edit must not strip the matcher hints.
    // Nor the mark of a page that doesn't know it (lib/plans/marked-workout.ts).
    // And a workout that is saved keeps its key, whatever numbers came (lib/plans/keep-keys.ts).
    const noNumbers = !!parsed_workouts && hasDayWithoutNumbers(parsed_workouts);
    const keyed = async (stored: unknown) => normalizeParsedWorkouts(noNumbers && keysMayMove([stored], parsed_workouts)
      ? await keptKeys(supabase, String((target as { week_start_date?: unknown }).week_start_date).slice(0, 10), owner ?? null, parsed_workouts, undefined, { id: String(plan_id), parsed: stored }) : parsed_workouts);
    const before = (target as { parsed_workouts?: unknown }).parsed_workouts;
    if (parsed_workouts) updates.parsed_workouts = carryMark(before, await keyed(before));

    // onlyWhileSent is written above; what is left is to read the row. onlyWhileDraft is part of the write itself, so it comes after the version's check.
    const write = async () => {
      if (owner && updates.parsed_workouts) updates.parsed_workouts = await withTypedPaces(supabase, owner, week, updates.parsed_workouts, async () => [before]);
      return put();
    };
    const put = async () => onlyWhileSent ? supabase.from('weekly_plans').select().eq('id', plan_id).single()
      : onlyWhileDraft ? supabase.from('weekly_plans').update(updates).eq('id', plan_id).eq('status', 'draft').select().maybeSingle() : supabase
      .from('weekly_plans')
      .update(updates)
      .eq('id', plan_id)
      .select()
      .single();
    const week = String((target as { week_start_date?: unknown }).week_start_date).slice(0, 10);
    let done: Awaited<ReturnType<typeof write>>;
    if (typeof weekVersion === 'string') {
      // The check and the write in one step (lib/plans/week-guard.ts).
      const held = await holdWeeks(supabase, [owner ?? CLUB], week, async () => {
        const { data: now, error: nowError } = await supabase.from('weekly_plans').select('parsed_workouts').eq('id', plan_id).maybeSingle();
        if (nowError) throw nowError;
        const stored = (now as { parsed_workouts?: unknown } | null)?.parsed_workouts;
        updates.parsed_workouts = carryMark(stored, noNumbers ? carryMark(before, await keyed(stored)) : updates.parsed_workouts);
        if (!owner) {
          const days = clubDaysChanged(weekVersion, stored, updates.parsed_workouts);
          return days.length ? { stop: clubChangedBody(days, stored) } : { done: await write() };
        }
        const changed = changedSince(owner, weekVersion, stored, updates.parsed_workouts);
        return changed ? { stop: await weekChangedBody(supabase, [changed]) } : { done: await write() };
      });
      if (held.busy) return NextResponse.json(WEEK_BUSY, { status: 409 });
      if (held.value.stop) return NextResponse.json(held.value.stop, { status: 409 });
      done = held.value.done;
    } else if (parsed_workouts) {
      // No version: nothing says what the page saw, but what was written while this save waited for its turn is not written over.
      const turn = await inWeekTurn(supabase, owner ?? CLUB, week, async () => {
        const { data: now, error: nowError } = await supabase.from('weekly_plans').select('status, parsed_workouts').eq('id', plan_id).maybeSingle();
        if (nowError) throw nowError;
        const stored = (now as { parsed_workouts?: unknown } | null)?.parsed_workouts;
        updates.parsed_workouts = carryMark(stored, await keyed(stored));
        // Published meanwhile has its own answer below: week_sent, with the week.
        const published = onlyWhileDraft && (now as { status?: unknown } | null)?.status !== 'draft';
        const days = published ? [] : daysWrittenMeanwhile((target as { parsed_workouts?: unknown }).parsed_workouts, stored, updates.parsed_workouts);
        if (!days.length) return { done: await write() };
        return { stop: owner ? await weekChangedBody(supabase, [{ athleteId: owner, days, weekVersion: storedWeekVersion(stored) }]) : clubChangedBody(days, stored) };
      });
      if (turn.stop) return NextResponse.json(turn.stop, { status: 409 });
      done = turn.done;
    } else done = await write();
    const { data, error } = done;

    if (error) {
      console.error('Error updating plan:', errorCode(error));
      return NextResponse.json(
        { error: 'Failed to update plan' },
        { status: 500 }
      );
    }
    if (onlyWhileDraft && !data) {
      const { data: plan, error: planErr } = await supabase.from('weekly_plans').select().eq('id', plan_id).maybeSingle();
      if (planErr || !plan) return NextResponse.json({ error: 'Failed to update plan' }, { status: 500 });
      return NextResponse.json({ error: 'A plan for this week was sent meanwhile', code: 'week_sent', plan: withClubVersion(plan) }, { status: 409 });
    }

    revalidateWeeklyPlans();
    // Option C (2026-11-22): a sent save is also recorded as a plan-builder version.
    const row = data as any;
    const timedCancelled = !!row && await recordLegacyPlanWrite(supabase, { weekStart: String(row.week_start_date), athleteId: row.athlete_id ?? null, parsed: row.parsed_workouts, status: row.status, planId: String(row.id), by: auth.user.athleteId ?? null, kind: 'pwa' });
    // T122 (flag workout_library): an edit's workouts into the library too.
    if (row && updates.parsed_workouts) {
      await saveWorkoutsToLibrary(supabase, { planId: String(row.id), parsed: row.parsed_workouts, by: auth.user.athleteId ?? null, personal: !!row.athlete_id });
    }
    if (row && !owner) return NextResponse.json({ plan: withClubVersion(row), ...(timedCancelled ? { timedCancelled } : {}) });
    return NextResponse.json({ plan: row && weekVersion !== undefined ? { ...row, weekVersion: storedWeekVersion(row.parsed_workouts) } : data });
  } catch (error: any) {
    console.error('Update plan error:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to update plan' },
      { status: 500 }
    );
  }
}

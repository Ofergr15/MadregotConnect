import { after, NextRequest, NextResponse } from 'next/server';
import { logWeek, tellWeekAdmins } from '@/lib/week-setup/server';
import { weekPlanUploadedCopy } from '@/lib/notifications/catalog';
import { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { requireSession, authError } from '@/lib/auth-session';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { saveWeekPlanRow } from '@/lib/plans/save-week';
import { isManualPlan } from '@/lib/plans/scope-server';
import { academyTraineesNotYours } from '@/lib/academy/pairing-server';
import { COACH_ID } from '@/lib/constants';
import { recordLegacyPlanWrite } from '@/lib/plan-builder/server';
import { saveWorkoutsToLibrary } from '@/lib/workouts/library';
import { normalizePlanStatus } from '@/lib/plans/plan-status';

export const dynamic = 'force-dynamic';

/**
 * POST /api/plans - Create a new weekly plan
 * Body: { coach_id, week_start_date, original_input, parsed_workouts, status, athlete_id? }
 * athlete_id (optional) scopes the plan to a single academy athlete; omit for a
 * group-wide plan.
 * The club's week with status 'draft' (or ifWeekExists: 'refuseSent'): one that was sent already stays, 409 { code: 'week_sent', plan }.
 */
export async function POST(req: NextRequest) {
  const auth = await requireSession(req);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { coach_id, week_start_date, original_input, parsed_workouts, status = 'draft', athlete_id, ifWeekExists } = body;
    const refuseSent = ifWeekExists === 'refuseSent';
    if (refuseSent && athlete_id) {
      return NextResponse.json({ error: "ifWeekExists: 'refuseSent' is for the club's week", code: 'bad_request' }, { status: 400 });
    }

    if (!coach_id || !week_start_date || !parsed_workouts) {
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

    // A personal week for an academy trainee is their coaches' and the manager's
    // to write, not any staff account's (pairing-server.ts academyTraineesNotYours).
    if (athlete_id && (await academyTraineesNotYours(auth.user, [String(athlete_id)])).length) {
      return NextResponse.json({ error: 'Not your trainee' }, { status: 403 });
    }

    const supabase = createServerClient();

    // The coach save (normalize → check-then-update/insert → cache → version → workout library)
    // lives in lib/plans/save-week.ts so item 12's coach approve takes the same path.
    const { data, error, existed, sent } = await saveWeekPlanRow(supabase, {
      weekStart: String(week_start_date),
      parsed: parsed_workouts,
      status: checked.status,
      athleteId: athlete_id ? String(athlete_id) : null,
      originalInput: original_input || null,
      by: auth.user.athleteId ?? null,
      kind: 'pwa',
      // Asked for or not: a page opened before the planner learned to ask would take the week off every runner's phone.
      refuseSent: refuseSent || (!athlete_id && checked.status === 'draft'),
    });
    if (sent) return NextResponse.json({ error: 'A plan for this week was sent meanwhile', code: 'week_sent', plan: sent }, { status: 409 });

    if (error) {
      console.error('Error creating plan:', error);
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
        if (!isAdmin) await tellWeekAdmins(supabase, String(week_start_date), who.athleteId,
          (locale) => weekPlanUploadedCopy(locale, { week: String(week_start_date), name: who.name }));
      });
    }
    return NextResponse.json({ plan: data }, { status: 201 });
  } catch (error: any) {
    console.error('Create plan error:', error);
    return NextResponse.json(
      { error: 'Failed to create plan' },
      { status: 500 }
    );
  }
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
      console.error('Error fetching plans:', error);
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

    return NextResponse.json({ plans: data });
  } catch (error: any) {
    console.error('Fetch plans error:', error);
    return NextResponse.json(
      { error: 'Failed to fetch plans' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/plans - Delete a plan
 * Body: { plan_id }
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

    const { error } = await supabase
      .from('weekly_plans')
      .delete()
      .eq('id', plan_id);

    if (error) {
      console.error('Error deleting plan:', error);
      return NextResponse.json(
        { error: 'Failed to delete plan' },
        { status: 500 }
      );
    }

    revalidateWeeklyPlans();
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Delete plan error:', error);
    return NextResponse.json(
      { error: 'Failed to delete plan' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/plans - Update a plan's status and/or workouts
 * Body: { plan_id, status?, parsed_workouts?, onlyWhileDraft? }
 * onlyWhileDraft: true, with parsed_workouts alone: a new text for a draft. Published meanwhile: 409 { code: 'week_sent', plan }, nothing written.
 */
export async function PUT(req: NextRequest) {
  const auth = await requireSession(req);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { plan_id, status, parsed_workouts, onlyWhileDraft } = body;
    if (onlyWhileDraft !== undefined && (onlyWhileDraft !== true || status || !parsed_workouts)) {
      return NextResponse.json({ error: 'onlyWhileDraft: true goes with parsed_workouts alone', code: 'bad_request' }, { status: 400 });
    }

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
      .from('weekly_plans').select('athlete_id').eq('id', plan_id).maybeSingle();
    if (targetErr) {
      return NextResponse.json({ error: 'Failed to load plan' }, { status: 500 });
    }
    if (!target) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
    const owner = (target as any).athlete_id as string | null;
    if (owner && (await academyTraineesNotYours(auth.user, [String(owner)])).length) {
      return NextResponse.json({ error: 'Not your trainee' }, { status: 403 });
    }

    const updates: Record<string, unknown> = {};
    if (checked?.ok) updates.status = checked.status;
    // Same normalization as POST — an edit must not strip the matcher hints.
    if (parsed_workouts) updates.parsed_workouts = normalizeParsedWorkouts(parsed_workouts);

    const { data, error } = onlyWhileDraft
      ? await supabase.from('weekly_plans').update(updates).eq('id', plan_id).eq('status', 'draft').select().maybeSingle()
      : await supabase
        .from('weekly_plans')
        .update(updates)
        .eq('id', plan_id)
        .select()
        .single();

    if (error) {
      console.error('Error updating plan:', error);
      return NextResponse.json(
        { error: 'Failed to update plan' },
        { status: 500 }
      );
    }
    if (onlyWhileDraft && !data) {
      const { data: plan, error: planErr } = await supabase.from('weekly_plans').select().eq('id', plan_id).maybeSingle();
      if (planErr || !plan) return NextResponse.json({ error: 'Failed to update plan' }, { status: 500 });
      return NextResponse.json({ error: 'A plan for this week was sent meanwhile', code: 'week_sent', plan }, { status: 409 });
    }

    revalidateWeeklyPlans();
    // Option C (2026-11-22): a sent save is also recorded as a plan-builder version.
    const row = data as any;
    if (row) await recordLegacyPlanWrite(supabase, { weekStart: String(row.week_start_date), athleteId: row.athlete_id ?? null, parsed: row.parsed_workouts, status: row.status, planId: String(row.id), by: auth.user.athleteId ?? null, kind: 'pwa' });
    // T122 (flag workout_library): an edit's workouts into the library too.
    if (row && updates.parsed_workouts) {
      await saveWorkoutsToLibrary(supabase, { planId: String(row.id), parsed: row.parsed_workouts, by: auth.user.athleteId ?? null, personal: !!row.athlete_id });
    }
    return NextResponse.json({ plan: data });
  } catch (error: any) {
    console.error('Update plan error:', error);
    return NextResponse.json(
      { error: 'Failed to update plan' },
      { status: 500 }
    );
  }
}

import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { COACH_ID } from '@/lib/constants';
import { loadPlanDays, planWorkoutLists } from '@/lib/quality-session/server';
import { daysByMark } from '@/lib/quality-session/marked-days';
import { PLAN_DAYS_KEY, parsePlanDays, weekQuality } from '@/lib/quality-session/plan-days';
import { loadOwners, logWeek } from '@/lib/week-setup/server';
import { canEdit } from '@/lib/week-setup/model';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';
import { ChangedMeanwhile, changeSetting } from '@/lib/app-setting';

export const dynamic = 'force-dynamic';

const isSunday = (d: string) => isCalendarDate(d) && new Date(`${d}T12:00:00Z`).getUTCDay() === 0;

// GET /api/quality-session/plan-days?week=YYYY-MM-DD (the plan week's Sunday)
//   -> { auto, suggested, days, manual } — the week's quality days: what the
//      latest uploaded plan says, the days that look like one but were not
//      detected, and the ones that count (the pick when there is one).
// PUT { week, days: number[] | null } -> the same, after saving. null drops the
//   pick, so the week goes back to what the plan says.
// `seen: number[]` = the days this screen read. Others stand now, and not the ones sent: 409 `quality_changed` with what
//   stands, nothing written. Without it: not checked, as before.
//
// The week's quality owner (lib/week-setup canEdit: an admin, or the coach when the
// admin gave them the part) — it was the super user's alone, and the week screen's
// "save" failed for everyone else (10-24). The pick decides the 7:30 push and the feed
// row for every story editor, and the owners are the admin's to set.
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  const may = await mayEditQuality(auth.user).catch(() => null);
  if (may === null) return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  if (!may) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const week = new URL(request.url).searchParams.get('week') || '';
  if (!isSunday(week)) return NextResponse.json({ error: 'week must be a Sunday, YYYY-MM-DD' }, { status: 400 });

  try {
    return NextResponse.json(await load(createServerClient(), week));
  } catch (err) {
    console.error('[quality-session/plan-days] GET failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  const may = await mayEditQuality(auth.user).catch(() => null);
  if (may === null) return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  if (!may) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const body = await request.json().catch(() => ({}));
  const week = typeof body?.week === 'string' ? body.week : '';
  if (!isSunday(week)) return NextResponse.json({ error: 'week must be a Sunday, YYYY-MM-DD' }, { status: 400 });
  const days = body?.days === null ? null
    : Array.isArray(body?.days) && body.days.every((d: unknown) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6)
      ? [...new Set(body.days as number[])].sort() : undefined;
  if (days === undefined) return NextResponse.json({ error: 'days must be a list of 0–6, or null' }, { status: 400 });

  try {
    const supabase = createServerClient();
    // Kept to the last ten weeks: nothing reads a pick older than the screen's history.
    const floor = new Date(Date.now() - 70 * 86400000).toISOString().slice(0, 10);
    const seen = Array.isArray(body?.seen) ? daysKey(body.seen) : null;
    const before = seen === null ? null : await load(supabase, week);
    if (before && daysKey(before.days) !== seen && !(days && daysKey(before.days) === daysKey(days))) throw new ChangedMeanwhile(before);
    let checked: string | undefined;
    // Every week's pick is in this one row: another week saved at the same moment stays.
    await changeSetting<unknown>(supabase, PLAN_DAYS_KEY, {}, (raw) => {
      const all = parsePlanDays(JSON.stringify(raw));
      const pick = JSON.stringify(all[week] ?? null);
      if (seen !== null && checked !== undefined && checked !== pick) throw new ChangedMeanwhile();
      checked = pick;
      const kept = Object.fromEntries(Object.entries(all).filter(([w]) => w !== week && w >= floor));
      if (days) kept[week] = days;
      return kept;
    });
    const D = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
    await logWeek(supabase, week, { athleteId: auth.user.athleteId, name: auth.user.name }, 'quality', 'quality_saved', days ? days.map((d) => D[d]).join(' · ') || 'אין' : 'לפי התכנית');
    return NextResponse.json(await load(supabase, week));
  } catch (err) {
    if (err instanceof ChangedMeanwhile) {
      return NextResponse.json({ error: 'The quality days were changed meanwhile', code: 'quality_changed', ...(err.stands as object | undefined) }, { status: 409 });
    }
    console.error('[quality-session/plan-days] PUT failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}

const daysKey = (d: unknown[]) => JSON.stringify([...new Set(d)].sort());

async function mayEditQuality(u: { isSuperUser: boolean; isStaff: boolean; role: string; roles?: string[] }): Promise<boolean> {
  if (u.isSuperUser) return true;
  const owners = await loadOwners(createServerClient());
  return canEdit('quality', owners, { admin: u.role === 'admin' || !!u.roles?.includes('admin'), coach: u.isStaff });
}

async function load(supabase: ReturnType<typeof createServerClient>, week: string) {
  const [plan, picks] = await Promise.all([
    supabase.from('weekly_plans').select('parsed_workouts')
      .eq('coach_id', COACH_ID).eq('week_start_date', week)
      .is('athlete_id', null) // the club's week, never a trainee's
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    loadPlanDays(supabase),
  ]);
  if (plan.error) throw plan.error;
  const lists = planWorkoutLists(plan.data?.parsed_workouts ?? null);
  // With `important_workout_mark` on, a marked week is decided by its marks and a pick changes nothing.
  return weekQuality(lists, (await daysByMark(supabase, lists)) ?? picks[week]);
}

import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { hideWaiting } from '@/lib/admin/not-let-in';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { addDaysToDateStr, planWeekStartOf } from '@/lib/utils';
import {
  ANSWERS_TABLE, SEASONS_TABLE, featureOff, loadSeasons, parseDraft, pickNext, seasonOn, toSeason, unavailable,
  type SeasonAnswer, type SeasonRow,
} from '@/lib/season/change';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

type Db = ReturnType<typeof createServerClient>;
const noSeason = () => NextResponse.json({ error: 'No upcoming season', code: 'not_found' }, { status: 404 });

/** Every active member with a pack, their pack's name and their answer (null = not answered). */
async function runnersFor(db: Db, seasonId: string, caller: Parameters<typeof hideWaiting>[1]) {
  const [athletes, groups, answers, tests] = await Promise.all([
    fetchAllRows<{ id: string; name: string | null; group_id: string | null; status: string | null; approved: boolean | null }>((from, to) => db.from('athletes')
      .select('id, name, group_id, status, approved').not('group_id', 'is', null).order('id').range(from, to)),
    db.from('groups').select('id, name'),
    db.from(ANSWERS_TABLE).select('athlete_id, answer').eq('season_id', seasonId),
    testAccountIds(db),
  ]);
  const packName = new Map(((groups.data || []) as Array<{ id: string; name: string | null }>).map((g) => [g.id, g.name || '']));
  const answerOf = new Map(((answers.data || []) as Array<{ athlete_id: string; answer: SeasonAnswer }>).map((a) => [a.athlete_id, a.answer]));
  const runners = athletes
    .filter((a) => (a.status ?? 'active') === 'active' && !tests.has(a.id) && a.group_id && packName.has(a.group_id))
    .map((a) => ({ athleteId: a.id, name: a.name || '', pack: packName.get(a.group_id!) ?? null, answer: answerOf.get(a.id) ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name, 'he'));
  return athletes.some((a) => a.approved === false) ? hideWaiting(db, caller, runners, (r) => r.athleteId, 'by-name') : runners;
}

/** How many of the season's first two plan weeks have a published group plan, and whose. */
async function checklistFor(db: Db, season: SeasonRow) {
  const w1 = planWeekStartOf(season.starts_on);
  const weeks = [w1, addDaysToDateStr(w1, 7)];
  const { data, error } = await db.from('weekly_plans')
    .select('week_start_date, coach_id, created_at')
    .is('athlete_id', null).in('week_start_date', weeks).in('status', [...PLAN_STATUSES])
    .order('created_at', { ascending: false });
  if (error) throw error; // "0 of 2 weeks are ready" is an answer
  const plans = (data || []) as Array<{ week_start_date: string; coach_id: string | null }>;
  const planWeeks = new Set(plans.map((p) => p.week_start_date)).size;
  let planBy: string | null = null;
  const coachId = plans[0]?.coach_id;
  if (coachId) {
    const { data: c } = await db.from('coaches').select('name').eq('id', coachId).maybeSingle();
    planBy = (c as { name?: string | null } | null)?.name || null;
  }
  return { planWeeks, planBy, archiveOnOpen: true };
}

/**
 * GET /api/admin/season/next → { season, checklist: { planWeeks, planBy, archiveOnOpen }, runners: [{ athleteId, name, pack, answer }] }
 * PUT /api/admin/season/next { name, startDate, endDate? } → { season } — create or edit the draft season.
 * Staff (requireStaffCaller); flag `native_season_change` (off → 404 feature_off). 404 not_found = no
 * season prepared (and, for GET, before migration 413). Set 12.12 B5, contract docs/native-contracts/season-change.md.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await seasonOn(db, caller.athleteId))) return featureOff();
    const { rows } = await loadSeasons(db);
    const next = pickNext(rows);
    if (!next) return noSeason();
    const [checklist, runners] = await Promise.all([checklistFor(db, next), runnersFor(db, next.id, caller)]);
    return NextResponse.json({ season: toSeason(next), checklist, runners });
  } catch (err: unknown) {
    console.error('GET /api/admin/season/next error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load the season'), { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await seasonOn(db, caller.athleteId))) return featureOff();
    const parsed = parseDraft(await request.json().catch(() => null));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error, code: 'bad_request' }, { status: 400 });
    const { rows, missing } = await loadSeasons(db);
    if (missing) return unavailable();
    const draft = rows.find((r) => r.status === 'draft');
    const now = new Date().toISOString();
    const write = draft
      ? db.from(SEASONS_TABLE).update({ ...parsed.row, updated_at: now }).eq('id', draft.id).eq('status', 'draft')
      : db.from(SEASONS_TABLE).insert({ ...parsed.row, status: 'draft', created_by: caller.athleteId });
    const { data, error } = await write.select('id, name, starts_on, ends_on, status, opened_at').single();
    if (error) {
      if (isMissingTable(error)) return unavailable();
      console.error('PUT /api/admin/season/next write failed:', error.message);
      return NextResponse.json(internalErrorBody('Failed to save the season'), { status: 500 });
    }
    return NextResponse.json({ season: toSeason(data as SeasonRow) }, { status: draft ? 200 : 201 });
  } catch (err: unknown) {
    console.error('PUT /api/admin/season/next error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to save the season'), { status: 500 });
  }
}

import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { israelToday } from '@/lib/utils';
import {
  ANSWERS_TABLE, SEASONS_TABLE, featureOff, loadSeasons, mayOpen, seasonOn, toSeason, unavailable, type SeasonRow,
} from '@/lib/season/change';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * POST /api/admin/season/next/open → { season } — set 12.12 B5. Staff (requireStaffCaller); flag
 * `native_season_change`. Opens the draft season and moves the open one to the archive. Only
 * `seasons.status` changes: runs, records, plans and packs are untouched.
 * Same rule as the app (SCRules.mayOpen): every member with a pack answered, or the start date came —
 * else 409 not_ready. 404 not_found = no draft; 503 unavailable before migration 413.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await seasonOn(db, caller.athleteId))) return featureOff();
    const { rows, missing } = await loadSeasons(db);
    if (missing) return unavailable();
    const draft = rows.find((r) => r.status === 'draft');
    if (!draft) return NextResponse.json({ error: 'No season to open', code: 'not_found' }, { status: 404 });

    const today = israelToday();
    if (today < draft.starts_on) {
      const [members, answers, tests] = await Promise.all([
        fetchAllRows<{ id: string; status: string | null }>((from, to) => db.from('athletes')
          .select('id, status').not('group_id', 'is', null).order('id').range(from, to)),
        db.from(ANSWERS_TABLE).select('athlete_id').eq('season_id', draft.id),
        testAccountIds(db),
      ]);
      const answered = new Set(((answers.data || []) as Array<{ athlete_id: string }>).map((a) => a.athlete_id));
      const notAnswered = members.filter((m) => (m.status ?? 'active') === 'active' && !tests.has(m.id) && !answered.has(m.id)).length;
      if (!mayOpen(toSeason(draft), notAnswered, today)) {
        return NextResponse.json({ error: 'Not everyone answered yet', code: 'not_ready', notAnswered }, { status: 409 });
      }
    }

    const now = new Date().toISOString();
    // Archive first: at most one open season at a time (migration 413's unique index).
    const { error: archErr } = await db.from(SEASONS_TABLE)
      .update({ status: 'archived', archived_at: now, updated_at: now }).eq('status', 'open');
    if (archErr) throw new Error(`archive failed: ${archErr.message}`);
    const { data, error } = await db.from(SEASONS_TABLE)
      .update({ status: 'open', opened_at: now, opened_by: caller.athleteId, updated_at: now })
      .eq('id', draft.id).eq('status', 'draft')
      .select('id, name, starts_on, ends_on, status, opened_at').single();
    if (error) throw new Error(`open failed: ${error.message}`);
    return NextResponse.json({ season: toSeason(data as SeasonRow) });
  } catch (err: unknown) {
    console.error('POST /api/admin/season/next/open error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to open the season'), { status: 500 });
  }
}

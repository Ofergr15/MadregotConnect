import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { WEEKLY_PLANS_TAG } from '@/lib/plans/cache';
import { COACH_ID } from '@/lib/constants';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { planRowsFilter, withoutDraftsFor } from '@/lib/plans/scope';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * Distinct week_start_dates that have an AI-parsed `weekly_plans` row — used
 * by the Program page to add weeks to its picker that have structured plan
 * data but no `program_weeks` PDF row (the two tables are populated by
 * separate flows and can drift out of sync with each other).
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const staff = !!caller.isStaff || !!caller.isSuperUser;

    const supabase = createServerClient({ revalidateSeconds: 300, cacheTags: [WEEKLY_PLANS_TAG] });
    // Paged (task 194): one row per club week AND per academy trainee week, so the
    // coach's rows pass 1000 — and past the cap the OLDEST weeks vanished from the picker.
    // A runner's list is the weeks they can open (plans/week): the club's and their own, and never one that is still a draft. Staff have all of them.
    // Not read is an error, not an empty list.
    const data = withoutDraftsFor(await fetchAllRows<{ week_start_date: string; status: string | null; athlete_id: string | null }>((from, to) => {
      const rows = supabase.from('weekly_plans').select('week_start_date, status, athlete_id').eq('coach_id', COACH_ID);
      return (staff ? rows : rows.or(planRowsFilter(caller.athleteId)))
        .order('week_start_date', { ascending: false })
        .order('id')
        .range(from, to);
    }), staff);
    const weekStarts = [...new Set(data.map((r) => r.week_start_date))];
    // The weeks that are out, for "uploaded": to staff a draft, or a week of one trainee, is in the list and is not the plan being up.
    const publishedWeekStarts = [...new Set(data.filter((r) => r.status !== 'draft' && (!r.athlete_id || r.athlete_id === caller.athleteId)).map((r) => r.week_start_date))];
    return NextResponse.json({ weekStarts, publishedWeekStarts });
  } catch (error) {
    console.error('Plan weeks error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to fetch weeks' }, { status: 500 });
  }
}

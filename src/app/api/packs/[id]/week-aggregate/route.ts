import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled, enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { planWeekStartOf } from '@/lib/utils';
import { PACK_WEEK_FEATURE, loadPackWeekAggregate, readPackMembers } from '@/lib/club/pack-week';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/packs/:id/week-aggregate?week=YYYY-MM-DD — the feed v5 pack section: ONE pack's plan
 * week as pack-level numbers (sessions + km planned/done, ran this week / today, 6-week km trend).
 * Definitions and exposure: lib/club/pack-week.ts.
 *
 * Who: a member of THAT pack (athletes.group_id, the club-summary roster) or staff; anyone else
 * 403 (an unknown pack also answers 403 to a non-staff caller, so ids cannot be probed).
 * Numbers only, never a name or a per-athlete row; all null when the pack has < 4 members.
 * Flag `native_pack_week_aggregate`, resolved for the caller (off → 404 feature_off).
 * `week` = any day of the wanted plan week, normalised to its Sunday; absent = this week; a
 * future week → 400.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    const on = caller.athleteId
      ? await isFeatureEnabled(PACK_WEEK_FEATURE, caller.athleteId, db)
      : resolveClubScope(PACK_WEEK_FEATURE, (await enablementRows(PACK_WEEK_FEATURE, db)) ?? []);
    if (!on) return NextResponse.json({ error: 'not found', code: 'feature_off' }, { status: 404 });

    const raw = new URL(request.url).searchParams.get('week');
    if (raw && !isCalendarDate(raw)) return NextResponse.json({ error: 'week must be YYYY-MM-DD', code: 'bad_request' }, { status: 400 });
    if (raw && planWeekStartOf(raw) > planWeekStartOf()) {
      return NextResponse.json({ error: 'week is in the future', code: 'bad_request' }, { status: 400 });
    }

    const isStaff = caller.isStaff || caller.isSuperUser;
    const members = await readPackMembers(db, id);
    if (!isStaff && !(caller.athleteId && members.some((m) => m.id === caller.athleteId))) {
      return NextResponse.json({ error: 'forbidden', code: 'not_member' }, { status: 403 });
    }

    const aggregate = await loadPackWeekAggregate(db, id, { week: raw, members, drafts: isStaff });
    if (!aggregate) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    return NextResponse.json(aggregate);
  } catch (err: unknown) {
    console.error('GET /api/packs/[id]/week-aggregate error:', errorCode(err));
    return NextResponse.json(internalErrorBody('failed'), { status: 500 });
  }
}

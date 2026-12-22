import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { VIEW_AS_HEADER } from '@/lib/auth/view-as';
import { isFeatureEnabled, enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { planWeekStartOf } from '@/lib/utils';
import { isPartial } from '@/lib/packs/feed-summary';
import { loadPackFeedSummary, resolvePackAccess } from '@/lib/packs/feed-summary-server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const FEATURE = 'feed_v5_pack' as const;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail = (status: number, code: string, error: string) =>
  NextResponse.json({ error, code }, { status, headers: { 'Cache-Control': 'private, no-store' } });

/**
 * GET /api/packs/:id/feed-summary?week=YYYY-MM-DD — feed v5, pack first: everything the pack
 * card and its sheet draw, in one answer: the pack's workout per day, how many ran, attendance,
 * average accuracy, 6-week trend, km and runs, accuracy bands, and the caller's OWN accuracy.
 * Contract: docs/contracts/feed-v5-pack.md.
 *
 * Totals only: no name, id or value of anyone but the caller (lib/packs/feed-summary.ts says
 * how one runner is kept from being worked out by subtraction). A member reads their own pack,
 * another pack only while OTHER_PACKS_VISIBLE_TO_MEMBERS; staff any; a youth caller none.
 * Flag `feed_v5_pack` (off → 404 feature_off). `week` = any day of the wanted plan week.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    const on = caller.athleteId
      ? await isFeatureEnabled(FEATURE, caller.athleteId, db)
      : resolveClubScope(FEATURE, (await enablementRows(FEATURE, db)) ?? []);
    if (!on) return fail(404, 'feature_off', 'not found');

    const week = new URL(request.url).searchParams.get('week');
    if (week && !isCalendarDate(week)) return fail(400, 'bad_request', 'week must be YYYY-MM-DD');
    if (week && planWeekStartOf(week) > planWeekStartOf()) return fail(400, 'bad_request', 'week is in the future');

    if (!UUID.test(id)) return fail(404, 'not_found', 'not found');
    const access = await resolvePackAccess(db, id, caller);
    if (access === 'forbidden') return fail(403, 'not_member', 'forbidden');
    if (access === 'not_found') return fail(404, 'not_found', 'not found');
    const body = await loadPackFeedSummary(db, access, { week });
    return NextResponse.json(body, {
      headers: {
        // The caller's own cache only, and keyed on who is asking: a second account on the phone never reads the first's.
        'Cache-Control': isPartial(body) ? 'private, no-store' : 'private, max-age=60',
        Vary: `Authorization, ${VIEW_AS_HEADER}`,
      },
    });
  } catch (err: unknown) {
    console.error('GET /api/packs/[id]/feed-summary error:', err);
    return NextResponse.json(internalErrorBody('failed'), { status: 500 });
  }
}

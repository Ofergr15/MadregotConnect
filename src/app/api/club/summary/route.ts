import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { loadClubSummary } from '@/lib/club/summary';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

/**
 * GET /api/club/summary — Club v2 (Q-210), pack by pack.
 *
 * Member-gated: this is `requireMember` (any verified club member), resolved once
 * so the same session answers the staff question too — `isStaff || isSuperUser`
 * is exactly the `requireStaff` predicate. Pain-report reporter names (and the
 * attendance "missed" names) are only built for that staff caller; a runner gets
 * counts. Recorded exposure change, 2026-12-18.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const isStaff = caller.isSuperUser || caller.isStaff;
    const summary = await loadClubSummary(createServerClient(), { isStaff });
    return NextResponse.json(summary);
  } catch (err: any) {
    console.error('GET /api/club/summary error:', err);
    return NextResponse.json(internalErrorBody('failed'), { status: 500 });
  }
}

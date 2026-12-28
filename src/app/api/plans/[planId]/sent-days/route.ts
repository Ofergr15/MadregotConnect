import { NextResponse } from 'next/server';
import { requireSession, authError } from '@/lib/auth-session';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { sentDaysFrom } from '@/lib/plans/resend-warning';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * GET → per date of this plan: when it was last confirmed on Garmin, and for how
 * many athletes. The send sheet uses it to say, before a re-send close to the
 * session, that whoever already synced will have to sync again
 * (lib/plans/resend-warning). Staff only.
 */
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ planId: string }> }) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  const { planId } = await params;
  const db = createServerClient();
  try {
    // Paged: a row per runner per day per send, and `.limit(2000)` was cut at 1000 anyway.
    const rows = await fetchAllRows<{ workout_date: string; athlete_id: string; created_at: string }>((from, to) => db
      .from('workout_deliveries')
      .select('workout_date, athlete_id, created_at')
      .eq('plan_id', planId)
      .eq('status', 'success')
      .order('id')
      .range(from, to));
    return NextResponse.json({ days: sentDaysFrom(rows) });
  } catch (err) {
    console.error('[plans/sent-days] read failed:', errorCode(err));
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

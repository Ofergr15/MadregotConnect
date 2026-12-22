import { NextResponse } from 'next/server';
import { authError, requireAthlete } from '@/lib/auth-session';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { repushUpcomingWithPref } from '@/lib/academy/pace-alerts-repush';

export const dynamic = 'force-dynamic';
// Two plan weeks of upcoming workouts back onto Garmin: two calls per workout plus a read-back.
export const maxDuration = 120;

/**
 * POST /api/academy/me/pace-alerts { pref: true | false } → { pref, repushed }
 *
 * The academy trainee's own "beep on pace" answer (owner, 2026-12-22: the trainee decides,
 * not the coach). SELF ONLY: the session's own athlete row, never a body athlete id, so a
 * coach cannot answer for a trainee (the coach reads it, GET /api/academy/me paceAlertsPref).
 * Academy trainees only: a club runner gets 403 and pace stays info-only for them anyway.
 * An admin viewing as the trainee (view-as) is refused too: this is the trainee's choice.
 *
 * Storing the answer re-sends the trainee's upcoming workouts (this week and next, today
 * and later) with the new configuration — lib/academy/pace-alerts-repush.ts. `repushed`
 * is how many workouts went out again; 0 is normal (no watch, nothing upcoming).
 *
 * Before migration 457 the column is missing: 409 { error: 'migration-pending' }, nothing
 * written, and every push keeps today's behaviour.
 */
export async function POST(request: Request) {
  try {
    const auth = await requireAthlete(request);
    if (!auth.ok) return authError(auth);
    if (auth.user.viewingAsBy) return NextResponse.json({ error: 'self-only' }, { status: 403 });

    const body = await request.json().catch(() => ({}));
    const pref = (body as { pref?: unknown } | null)?.pref;
    if (typeof pref !== 'boolean') {
      return NextResponse.json({ error: 'pref must be true or false' }, { status: 400 });
    }

    const athleteId = auth.user.athleteId;
    const supabase = createServerClient();
    const { data: me, error: meError } = await supabase
      .from('athletes')
      .select('id, is_academy')
      .eq('id', athleteId)
      .eq('coach_id', COACH_ID)
      .maybeSingle();
    if (meError) return NextResponse.json({ error: 'Failed to read the athlete' }, { status: 500 });
    if (!(me as { is_academy?: boolean | null } | null)?.is_academy) {
      return NextResponse.json({ error: 'not-academy' }, { status: 403 });
    }

    const { error: writeError } = await supabase
      .from('athletes')
      .update({ pace_alerts_pref: pref } as never)
      .eq('id', athleteId)
      .eq('coach_id', COACH_ID);
    if (writeError) {
      // 42703 = undefined_column: migration 457 not pasted yet.
      if ((writeError as { code?: string }).code === '42703' || /pace_alerts_pref/.test(String(writeError.message || ''))) {
        return NextResponse.json({ error: 'migration-pending' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
    }

    const repushed = await repushUpcomingWithPref(supabase, athleteId, pref);
    return NextResponse.json({ pref, repushed });
  } catch (error) {
    console.error('academy pace-alerts error:', error);
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}

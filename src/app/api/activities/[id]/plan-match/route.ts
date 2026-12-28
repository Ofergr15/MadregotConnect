import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { planTargetForDate } from '@/lib/post-workout';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/activities/[id]/plan-match — how this one activity's distance compares
// to that day's planned target, for the ActivitySyncEditor's "plan match" card.
//
// Self-or-staff (hardening proposal, 2026-11-21). It was unauthenticated on the theory that
// it "only reads the club's plan" — but planTargetForDate(date, athlete_id) reads that
// athlete's OWN rows too (an academy trainee's personal plan), and the answer is a completion
// percentage on a named person's run: the class CLAUDE.md keeps self-or-staff. A caller who
// may not read it gets { matched: false } — the state the card already renders as "nothing
// to show" — never a 403, so nothing else on that sheet breaks. Unsigned callers get 401.
// A read that FAILED is a 500, never { matched: false }: "no plan that day" and "we could not
// look" are different answers, and the app has a line of its own for the second.
// Per-person answer: never cached by a browser, a CDN or the service worker — every
// response, the refusals included.
const NO_STORE = { 'Cache-Control': 'private, no-store' };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) { denied.headers.set('Cache-Control', NO_STORE['Cache-Control']); return denied; }
    const { id } = await params;
    const supabase = createServerClient();
    const { data: activity, error } = await supabase
      .from('athlete_activities')
      .select('start_time, distance, athlete_id')
      .eq('id', id)
      .maybeSingle();
    if (error?.code === '22P02') return reply({ matched: false }); // not a uuid: no such run
    if (error) throw error;
    if (!activity || !activity.start_time) return reply({ matched: false });
    if (!activity.athlete_id || !mayActFor(caller, activity.athlete_id)) return reply({ matched: false });

    const dateStr = activity.start_time.split('T')[0];
    const target = await planTargetForDate(dateStr, activity.athlete_id, { throwOnError: true });
    if (!target) return reply({ matched: false });

    const targetMidKm = (target.min + target.max) / 2;
    if (targetMidKm <= 0) return reply({ matched: false });

    const actualKm = (activity.distance || 0) / 1000;
    const pct = Math.round((actualKm / targetMidKm) * 100);

    return reply({
      matched: true,
      pct,
      actualKm: Math.round(actualKm * 10) / 10,
      targetKm: Math.round(targetMidKm * 10) / 10,
      // The coach's own range, when the day is one: inside it is the plan done, whatever `pct` of the middle says.
      ...(target.written ? { targetKmMin: target.min, targetKmMax: target.max } : {}),
      type: target.type,
    });
  } catch (e) {
    console.error('plan-match: read failed', errorCode(e));
    return reply({ error: 'plan-match-failed' }, 500);
  }
}

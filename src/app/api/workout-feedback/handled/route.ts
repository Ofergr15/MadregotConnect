import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { inScope, staffScopeSince } from '@/lib/academy/staff-scope';
import { openFrom } from '@/lib/academy/coach-cover';
import { readJsonObject } from '@/lib/api/parse-body';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * POST /api/workout-feedback/handled { ids: string[] }
 *
 * A coach marks feedback answered: after writing to the runner (one message for all
 * of it), or with no message at all — "טופל בלי הודעה", say after a phone call (mockup
 * coach-feedback-mockup.html). Stamped as coach_reply_at with no reply text, which
 * lib/feedback/waiting.ts reads as answered. A row that already holds a coach's written
 * reply keeps its signature (coach_reply_by is whose name the runner sees on those words)
 * and only moves its time up to the runner's last message. Only feedback the caller may see
 * (staffScopeSince: an academy coach, their own trainees).
 */
export async function POST(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !caller.isStaff) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const body = (await readJsonObject(request)) as { ids?: unknown };
  const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string').slice(0, 200) : [];
  if (!ids.length) return NextResponse.json({ error: 'ids required' }, { status: 400 });
  const supabase = createServerClient();
  const [reach, { data, error }] = await Promise.all([
    staffScopeSince(supabase, caller, { orThrow: true }).catch((err: unknown) => { console.error('[workout-feedback/handled] scope not read:', errorCode(err)); return 'unread' as const; }),
    supabase.from('workout_feedback').select('id, athlete_id, coach_reply, coach_reply_at, created_at').in('id', ids),
  ]);
  if (error || reach === 'unread') return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  type Row = { id: string; athlete_id: string; coach_reply?: string | null; coach_reply_at: string | null; created_at: string | null };
  // Whoever covers for a coach: only what was given since they do.
  const mine = inScope((data || []) as Row[], reach.scope, (r) => r.athlete_id).filter((r) => openFrom(reach.from.get(r.athlete_id), r.created_at));
  if (!mine.length) return NextResponse.json({ handled: 0 });
  const unsigned = mine.filter((r) => !r.coach_reply);
  const signed = mine.filter((r) => !!r.coach_reply);
  const results = await Promise.all([
    unsigned.length
      ? supabase.from('workout_feedback')
        .update({ coach_reply_at: new Date().toISOString(), coach_reply_by: caller.email || null })
        .in('id', unsigned.map((r) => r.id))
      : { error: null },
    ...signed.map(async (r) => {
      const { data: last, error: lastErr } = await supabase.from('workout_feedback_messages')
        .select('created_at').eq('feedback_id', r.id).eq('sender_athlete_id', r.athlete_id)
        .order('created_at', { ascending: false }).limit(1);
      const at = (last as Array<{ created_at: string }> | null)?.[0]?.created_at;
      if (lastErr || !at || (r.coach_reply_at && Date.parse(at) <= Date.parse(r.coach_reply_at))) return { error: lastErr };
      return supabase.from('workout_feedback').update({ coach_reply_at: at }).eq('id', r.id);
    }),
  ]);
  if (results.some((r) => r.error)) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  return NextResponse.json({ handled: mine.length });
}

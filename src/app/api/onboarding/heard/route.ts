import type { SupabaseClient } from '@supabase/supabase-js';
import { authError, requireSession } from '@/lib/auth-session';
import { HEARD_FROM } from '@/lib/join/intake';
import { answer, failed, joinFlowOn, refuse } from '@/lib/join-flow/http';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/onboarding/heard { heardFrom, heardWho? } — "how did you hear about us?", asked after the approval.
 * Flag native_join_flow. Kept with the caller's own join request; `saved: false` when they have none.
 */
export async function POST(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  try {
    const db = createServerClient() as unknown as SupabaseClient;
    if (!(await joinFlowOn(db))) return refuse('off', 404);
    const body = (await request.json().catch(() => null)) as { heardFrom?: unknown; heardWho?: unknown } | null;
    if (!(HEARD_FROM as readonly unknown[]).includes(body?.heardFrom)) return refuse('bad-choice', 400);
    const heardWho = typeof body?.heardWho === 'string' ? body.heardWho.trim().slice(0, 60) || null : null;
    if (!auth.user.athleteId) return answer({ ok: true, saved: false });
    const { data, error } = await db.from('signup_requests').select('id, intake').eq('athlete_id', auth.user.athleteId)
      .neq('status', 'member').order('created_at', { ascending: false }).limit(1);
    if (error) throw error;
    const own = data?.[0];
    if (!own) return answer({ ok: true, saved: false });
    // Merged: the other answers, and the private ones, stay.
    const before = own.intake && typeof own.intake === 'object' ? own.intake : {};
    const { error: writeError } = await db.from('signup_requests').update({ intake: { ...before, heardFrom: body!.heardFrom, heardWho } }).eq('id', own.id);
    if (writeError) throw writeError;
    return answer({ ok: true, saved: true });
  } catch (err) {
    return failed('onboarding/heard', err);
  }
}

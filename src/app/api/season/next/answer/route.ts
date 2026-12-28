import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { ANSWERS_TABLE, featureOff, loadPackOf, loadSeasons, parseAnswer, pickNext, seasonOn, unavailable } from '@/lib/season/change';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * POST /api/season/next/answer { answer: "continue" | "move" } → { me: { pack, answer } } — set 12.12 B5.
 * The caller's own answer (JWT identity; the body carries nothing else) for the draft season.
 * "move" is a request the staff handle in מעברי דבוקות — the pack is not changed here.
 * 404 feature_off / not_found (no season), 409 closed (already open) / no_pack, 400 bad_request,
 * 503 unavailable before migration 413.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await seasonOn(db, caller.athleteId))) return featureOff();
    const answer = parseAnswer(await request.json().catch(() => null));
    if (!answer) return NextResponse.json({ error: 'answer must be "continue" or "move"', code: 'bad_request' }, { status: 400 });
    if (!caller.athleteId) return NextResponse.json({ error: 'No athlete profile', code: 'no_pack' }, { status: 409 });

    const { rows, missing } = await loadSeasons(db);
    if (missing) return unavailable();
    const next = pickNext(rows);
    if (!next) return NextResponse.json({ error: 'No upcoming season', code: 'not_found' }, { status: 404 });
    if (next.status !== 'draft') return NextResponse.json({ error: 'The season is already open', code: 'closed' }, { status: 409 });
    const pack = await loadPackOf(db, caller.athleteId);
    if (!pack) return NextResponse.json({ error: 'No pack to continue in', code: 'no_pack' }, { status: 409 });

    const { error } = await db.from(ANSWERS_TABLE).upsert(
      { season_id: next.id, athlete_id: caller.athleteId, answer, answered_at: new Date().toISOString() },
      { onConflict: 'season_id,athlete_id' },
    );
    if (error) {
      if (isMissingTable(error)) return unavailable();
      console.error('POST /api/season/next/answer write failed:', error.message);
      return NextResponse.json(internalErrorBody('Failed to save the answer'), { status: 500 });
    }
    return NextResponse.json({ me: { pack, answer } });
  } catch (err: unknown) {
    console.error('POST /api/season/next/answer error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to save the answer'), { status: 500 });
  }
}

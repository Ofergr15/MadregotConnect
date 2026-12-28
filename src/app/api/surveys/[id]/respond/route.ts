import { trackIfAsked } from '@/lib/academy/track-audience-server';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { nextAnswers } from '@/lib/publish/pin';
import { surveyAudienceAllows } from '@/lib/survey-audience';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// POST /api/surveys/[id]/respond  { athleteId, optionIndex, on? } -> { success, answers }
// One answer: the tap replaces the athlete's answer. A survey with more than one
// answer (surveys.multi_answer, migration 161): the tap adds or removes that option.
// `on` (optional, true or false): how that option should be after the tap. A tap sent again
// after a lost reply then changes nothing and gets the current answers. Without it, as above.
// Written as delete-the-dropped + insert-the-new, which is right under both the old
// unique (survey, athlete) and 160's (survey, athlete, option).
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return NextResponse.json({ error: 'invalid body' }, { status: 400 });
    const { athleteId, optionIndex, on: asked } = body as { athleteId?: unknown; optionIndex?: unknown; on?: unknown };
    const on = typeof asked === 'boolean' ? asked : undefined;

    if (!athleteId || typeof athleteId !== 'string') return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });
    // An integer: option_index is an INT column, so 1.5 used to reach the insert and come back as a 500.
    if (typeof optionIndex !== 'number' || !Number.isInteger(optionIndex) || optionIndex < 0) {
      return NextResponse.json({ error: 'optionIndex is required' }, { status: 400 });
    }

    // Verified session, so a response can't be stuffed into the poll under
    // another athlete's id by forging a header.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!mayActFor(caller, athleteId)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const supabase = createServerClient();
    const { data: survey, error: surveyError } = await supabase.from('surveys').select('*').eq('id', id).maybeSingle();
    if (surveyError) throw surveyError;
    if (!survey) return NextResponse.json({ error: 'Survey not found' }, { status: 404 });
    if (optionIndex >= survey.options_he.length) {
      return NextResponse.json({ error: 'Invalid option' }, { status: 400 });
    }
    if (survey.closes_at && new Date(survey.closes_at) < new Date()) {
      return NextResponse.json({ error: 'This survey is closed' }, { status: 400 });
    }
    // Only the poll's own audience votes (lib/survey-audience.ts). Staff answering on a
    // runner's behalf are held to the runner's audience too, so the count stays the group's.
    const { data: voter } = await supabase.from('athletes').select('id, group_id, is_academy').eq('id', athleteId).maybeSingle();
    if (!voter || !surveyAudienceAllows(survey, { ...(voter as { id: string; group_id: string | null; is_academy: boolean | null }), track: await trackIfAsked(supabase, athleteId, [survey.audience_type]) })) {
      return NextResponse.json({ error: 'not in this survey\'s audience' }, { status: 403 });
    }

    const { data: mine, error: mineError } = await supabase
      .from('survey_responses').select('option_index').eq('survey_id', id).eq('athlete_id', athleteId);
    if (mineError) throw mineError;
    const current = ((mine || []) as Array<{ option_index: number }>).map((r) => r.option_index);
    const next = nextAnswers(current, optionIndex, survey.multi_answer === true, on);
    const drop = current.filter((x) => !next.includes(x));
    const add = next.filter((x) => !current.includes(x));
    if (drop.length) {
      const { error } = await supabase.from('survey_responses').delete().eq('survey_id', id).eq('athlete_id', athleteId).in('option_index', drop);
      if (error) throw error;
    }
    if (add.length) {
      const { error } = await supabase.from('survey_responses').insert(add.map((i) => ({ survey_id: id, athlete_id: athleteId, option_index: i })));
      // The same answer landed at the same instant (its first try): it is there, as asked.
      const already = on === true && survey.multi_answer === true && error?.code === '23505';
      if (error && !already) throw error;
    }

    return NextResponse.json({ success: true, answers: next });
  } catch (err: unknown) {
    console.error('[surveys/respond] failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to save the answer' }, { status: 500 });
  }
}

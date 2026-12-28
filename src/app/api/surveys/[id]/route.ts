import { trackIfAsked } from '@/lib/academy/track-audience-server';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { surveyAudienceAllows } from '@/lib/survey-audience';

export const dynamic = 'force-dynamic';

interface SurveyResult {
  optionIndex: number;
  /** In the order they answered. */
  people: Array<{ id: string; name: string }>;
}

// GET /api/surveys/[id]?athleteId=… — the survey's question/options plus
// whether this athlete already answered (and what they picked, so the
// answer screen can show their existing choice instead of re-asking).
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const athleteId = request.nextUrl.searchParams.get('athleteId');

    const supabase = createServerClient();
    const { data: surveyRow, error } = await supabase.from('surveys').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!surveyRow) return NextResponse.json({ error: 'Survey not found' }, { status: 404 });
    // Never the author (2026-12-02, docs/security/unauthenticated-writes-2026-12-02.md):
    // `created_by` holds the creating staff member's EMAIL, and this route answers
    // callers with no session. No client reads it here; staff get it from admin/content.
    const { created_by: _author, ...survey } = surveyRow;
    void _author;

    let myResponse: number | null = null;
    // Every answer of mine: one, or several on a survey with more than one answer (160).
    let myResponses: number[] = [];
    let results: SurveyResult[] | null = null;
    if (athleteId) {
      // Identity from the verified session, not the `x-user-email` header this
      // used to trust. A caller with no valid session still gets the survey
      // itself — the page is opened straight from a push notification, and a
      // stale session shouldn't make it look like the survey doesn't exist —
      // they just don't get anybody's answer back. A caller who IS signed in
      // but is asking about someone else is refused outright.
      const { denied, caller } = await resolveVerifiedCaller(request);
      if (denied) return NextResponse.json({ survey, myResponse: null });
      if (!mayActFor(caller, athleteId)) {
        return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      }
      const { data: resp, error: respError } = await supabase
        .from('survey_responses')
        .select('option_index')
        .eq('survey_id', id)
        .eq('athlete_id', athleteId)
        .order('option_index');
      // Not read is not "no answer": the next tap on it would take a real one off.
      if (respError) throw respError;
      myResponses = ((resp || []) as Array<{ option_index: number }>).map((r) => r.option_index);
      myResponse = myResponses[0] ?? null;

      // Outside the poll's audience (another group's "who is coming"), a member gets the
      // question but not who answered what — they can't vote in it either (respond route).
      const staffView = caller.isStaff || caller.isSuperUser;
      const { data: viewer } = staffView ? { data: null } : await supabase.from('athletes').select('id, group_id, is_academy').eq('id', athleteId).maybeSingle();
      const inAudience = staffView || (!!viewer && surveyAudienceAllows(survey, { ...(viewer as { id: string; group_id: string | null; is_academy: boolean | null }), track: await trackIfAsked(supabase, athleteId, [survey.audience_type]) }));
      // WHO PICKED WHAT (feedback #91: "who is coming tomorrow and in which pack —
      // it'd be nice to see the results and who voted for which pack"). A signed-in
      // caller only, never the no-session path above — any signed-in member since
      // 2026-10-16 (the super user only before): the survey goes to the whole club
      // and asks who is coming, so the answer is the club's. Active athletes only, so
      // a runner the club hasn't approved yet isn't listed (#77).
      if (inAudience) {
        const { data: rows } = await supabase
          .from('survey_responses')
          .select('option_index, created_at, athletes!inner(id, name, status)')
          .eq('survey_id', id)
          .eq('athletes.status', 'active')
          .order('created_at');
        // An anonymous poll (164): everyone gets the counts, never who — the ids are
        // replaced, not only the names, since an id opens a profile. Staff and the super
        // user too (round 8, task 212: "never return voter names, for every caller").
        // One stand-in per voter, so a multi-answer poll still counts people right.
        // Test accounts (migration 201): out of the counts and names for other members.
        const hiddenTest = (await callerVisibility(supabase, caller)).hidden;
        const hide = survey.anonymous === true;
        const stand = new Map<string, string>();
        const anonId = (id: string) => { if (!stand.has(id)) stand.set(id, `anon-${stand.size}`); return stand.get(id)!; };
        results = (survey.options_he as string[]).map((_, i) => ({
          optionIndex: i,
          people: (rows || [])
            .filter((r: any) => r.option_index === i && !hiddenTest.has(r.athletes.id))
            .map((r: any) => (hide
              ? { id: r.athletes.id === athleteId ? athleteId : anonId(r.athletes.id as string), name: '' }
              : { id: r.athletes.id as string, name: (r.athletes.name as string) || '' })),
        }));
      }
    }

    return NextResponse.json({ survey, myResponse, myResponses, results });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

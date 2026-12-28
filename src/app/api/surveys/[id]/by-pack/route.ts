import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth/self-or-staff';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { selectKnownColumns } from '@/lib/supabase/schema-drift';
import { internalErrorBody } from '@/lib/api-error';
import { surveyAudienceIds } from '@/lib/surveys';
import { SURVEY_BY_PACK_FEATURE, surveyByPack } from '@/lib/survey-by-pack';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/surveys/:id/by-pack
//   -> { surveyId, options, anonymous, minPackSize, packs: [{ groupId, name, lane, members, answered, counts }],
//        other: { packs, members, answered|null, counts|null, suppressed } | null,
//        totals: { audience, answered, seen: null }, seenAvailable: false }
//
// Gap 7 (night review 22.12): the feed's survey card shows vote counts only; coaches want them
// per pack and how many of the audience answered. STAFF ONLY (requireStaff: admin / coach /
// academy_coach / super user) — members are refused (403). Flag `survey_by_pack` (club scope,
// default off): off answers 404. Counts only: no name and no athlete id is ever in the answer,
// and a pack with fewer than 4 members in the audience is folded into `other` (lib/survey-by-pack.ts).
//
// `seen` is null and `seenAvailable` false: no per-survey read signal exists. push_deliveries.shown_at
// is web-push only and keyed by the push's nid, not the survey; athletes.notifications_seen_at and
// notification_read_state are inbox-wide cutoffs. Adding one needs a migration (not in this route).
const notFound = () => NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });

async function flagOn(db: ReturnType<typeof createServerClient>): Promise<boolean> {
  try {
    const { rows, failed } = await readEnablementRows([SURVEY_BY_PACK_FEATURE], db as never);
    if (failed) return false;
    return resolveClubScope(SURVEY_BY_PACK_FEATURE, rows ?? []);
  } catch {
    return false;
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireStaff(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await flagOn(db))) return notFound();
  try {
    const { id } = await params;
    // anonymous is migration 164: a database without it retries on `*`.
    const { data: s, error } = await selectKnownColumns((cols) => db.from('surveys').select(cols).eq('id', id).maybeSingle(),
      'id, options_he, audience_type, audience_id, anonymous');
    if (error) throw error;
    if (!s) return notFound();
    const survey = s as unknown as { id: string; options_he: string[] | null; audience_type: string | null; audience_id: string | null; anonymous?: boolean | null };
    const options = survey.options_he || [];
    const asked = await surveyAudienceIds(db, survey.audience_type || 'all', survey.audience_id, { orThrow: true });
    const responses = await fetchAllRows<{ athlete_id: string; option_index: number }>((from, to) => db.from('survey_responses')
      .select('athlete_id, option_index').eq('survey_id', id).order('id').range(from, to));
    // Current pack of everyone asked, plus anyone who answered from outside the audience now.
    const ids = [...new Set([...asked, ...responses.map((r) => r.athlete_id)])];
    const groupOf = new Map<string, string | null>();
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error: e } = await db.from('athletes').select('id, group_id').in('id', ids.slice(i, i + 100));
      if (e) throw e;
      for (const a of (data || []) as Array<{ id: string; group_id: string | null }>) groupOf.set(a.id, a.group_id);
    }
    const { data: groups, error: ge } = await db.from('groups').select('id, name');
    if (ge) throw ge;
    const result = surveyByPack({
      optionCount: options.length,
      asked,
      responses,
      groupOf: (athleteId) => groupOf.get(athleteId) ?? null,
      groups: (groups || []) as Array<{ id: string; name: string | null }>,
    });
    return NextResponse.json({ surveyId: survey.id, options, anonymous: survey.anonymous === true, ...result, seenAvailable: false });
  } catch (err) {
    console.error('[api/surveys/id/by-pack] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load the survey by pack'), { status: 500 });
  }
}

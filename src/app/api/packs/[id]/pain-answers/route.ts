import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { hasRole } from '@/lib/auth/roles';
import { leaderReadsFrom, leadsPack, momentOf, painAnswersOpenSince, painRelations } from '@/lib/feedback/pain-relations';
import { loadPack, packMembers } from '@/lib/packs/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const DAYS = 7;
const NO_STORE = { 'Cache-Control': 'private, no-store' };
const refuse = (status: number, code: string) => NextResponse.json({ error: code, code }, { status, headers: NO_STORE });

interface AnswerRow { id: string; athlete_id: string; pain: boolean | null; created_at: string; withdrawn_at?: string | null }

/**
 * GET /api/packs/:id/pain-answers: the yes / no each runner of the pack gave to "did anything hurt" after a run, in the
 * last 7 days, newest first. HEALTH DATA for a pack leader, who is a runner and not staff (owner, 25.12, flag
 * `pain_answers_to_leaders`): the leader of THIS pack, when it is pack 1-3, and an admin; any other coach is refused.
 *
 * Only `pain`: never the words about it, the comment, the effort, the thread or a pain report. This is the one leader
 * answer that does not go through `forLeader` (it strips `pain`), so it is built field by field here.
 *
 * A leader gets nothing from before: only answers given after the switch opened for them AND after the runner joined this
 * pack. `since` says from when the list of a runner is. An admin and the reader's own answers are not cut: both could
 * read them already.
 *
 * `painHidden: true` = not this reader's to know (an academy trainee: their coach's), or there is no reliable date of
 * joining the pack (leaderReadsFrom). `pain: null` = the question was left open. `answers: []` = no answer to a run since
 * `since`. None of the three is "no pain", and a read that failed is a 503, never an empty list. A U21 member is not in
 * the list at all for a leader.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const { id } = await params;
  const db = createServerClient();
  const me = caller.athleteId;
  const opened = await painAnswersOpenSince(db, me);
  if (!me || opened === null) return refuse(404, 'feature_off');
  try {
    const admin = caller.isSuperUser || hasRole(caller, 'admin');
    if (!admin && !(await leadsPack(db, me, id))) return refuse(403, 'forbidden');
    const pack = await loadPack(db, id);
    if (!pack) return refuse(404, 'not_found');

    // A leader who is also staff reads this as the leader they are here: no U21 and nobody waiting for approval.
    const members = await packMembers(db, id, { athleteId: me, isStaff: admin });
    const ids = members.map((m) => m.athleteId);
    const relations = admin ? null : await painRelations(db, { athleteId: me, isStaff: false }, ids);
    const today = israelToday();
    const since = `${addDaysToDateStr(today, -(DAYS - 1))}T00:00:00Z`;
    const joined = relations ? await leaderReadsFrom(db, id, ids.filter((x) => relations.get(x) === 'leader')) : null;
    /** Whom this reader reads, and from when. */
    const from = new Map(ids.flatMap((x): Array<[string, number]> => {
      if (viewingOwnOf(caller, x)) return []; // "view as": their own answers are not the reader's
      if (x === me || !joined) return [[x, Date.parse(since)]];
      const at = joined.get(x);
      return at === undefined ? [] : [[x, Math.max(Date.parse(since), opened, at)]];
    }));
    const mine = [...from.keys()];

    const read = (cols: string) => fetchAllRows<AnswerRow>((a, b) => db.from('workout_feedback').select(cols)
      .in('athlete_id', mine).not('garmin_activity_id', 'is', null).gte('created_at', since).order('id').range(a, b) as never);
    const rows = !mine.length ? [] : await read('id, athlete_id, pain, created_at, withdrawn_at')
      .catch((err) => { if (isMissingColumn(err)) return read('id, athlete_id, pain, created_at'); throw err; });
    const answers = new Map<string, Array<{ at: string; pain: boolean | null }>>();
    for (const r of rows.sort((a, b) => b.created_at.localeCompare(a.created_at))) {
      if (r.withdrawn_at || (momentOf(r.created_at) ?? -Infinity) < (from.get(r.athlete_id) ?? Infinity)) continue;
      answers.set(r.athlete_id, [...(answers.get(r.athlete_id) ?? []), { at: r.created_at, pain: r.pain ?? null }]);
    }
    return NextResponse.json({
      pack: { id: pack.id, name: pack.name },
      days: DAYS,
      members: members.map((m) => {
        const at = from.get(m.athleteId);
        return at === undefined
          ? { athleteId: m.athleteId, name: m.name, painHidden: true }
          : { athleteId: m.athleteId, name: m.name, since: new Date(at).toISOString(), answers: answers.get(m.athleteId) ?? [] };
      }),
    }, { headers: NO_STORE });
  } catch (err) {
    console.error('GET /api/packs/[id]/pain-answers:', (err as { code?: string } | null)?.code ?? (err as Error)?.name);
    return refuse(503, 'not_read');
  }
}

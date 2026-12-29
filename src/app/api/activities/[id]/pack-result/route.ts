import { keptCopies, type TwinCandidate } from '@/lib/academy/twins';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { no, say, withSwitch } from '@/lib/packs/pace-view-route';
import { hideResult, showResult } from '@/lib/packs/result-hidden';
import { paceHiddenOn } from '@/lib/packs/run-pace';
import { addDaysToDateStr } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PUT /api/activities/:id/pack-result { hidden }: "hide my result from the pack" and "show again", for one run. The runner alone, staff not either.
 * The run's pace is hidden with it, for others and everywhere; showing again takes back only what this hid. Switch `pack_pace_view` (off: 404). docs/contracts/pack-pace-view.md.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  return withSwitch(caller, 'PUT /api/activities/[id]/pack-result', { write: true, failed: 'not_saved' }, async (db) => {
    const { id } = await params;
    const body = await request.json().catch(() => null) as { hidden?: unknown } | null;
    if (typeof body?.hidden !== 'boolean') return no(400, 'bad_body', 'hidden must be true or false');
    const none = () => no(404, 'not_found', 'not found');
    if (!caller.athleteId || !UUID.test(id)) return none();
    const me = caller.athleteId;
    const run = await db.from('athlete_activities').select('id, start_time').eq('id', id).eq('athlete_id', me).maybeSingle();
    if (run.error) throw run.error;
    if (!run.data) return none();
    const day = String(run.data.start_time).slice(0, 10);
    const { data, error } = await db.from('athlete_activities').select('id, start_time, distance, duration, source').eq('athlete_id', me)
      .gte('start_time', `${day}T00:00:00Z`).lt('start_time', `${addDaysToDateStr(day, 1)}T00:00:00Z`);
    if (error) throw error;
    const runs = (data ?? []) as TwinCandidate[];
    const copies = keptCopies(runs);
    const kept = (r: string) => copies.get(r) ?? r;
    const recordings = [...new Set([run.data.id as string, ...runs.map((r) => r.id).filter((r) => kept(r) === kept(run.data!.id))])];
    if (body.hidden) await hideResult(db, me, run.data.id, recordings);
    // One hidden run takes out the whole day, a second copy of the recording too: all of the day's marks go.
    else await showResult(db, me, [...new Set([run.data.id as string, ...runs.map((r) => r.id)])]);
    return say({ activityId: run.data.id, hidden: body.hidden, paceHidden: await paceHiddenOn(db, me, recordings) });
  });
}

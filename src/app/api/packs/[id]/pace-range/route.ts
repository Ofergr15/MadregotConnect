import { clubPacks } from '@/lib/groups/pack-manage-right';
import { mayWritePackBand } from '@/lib/pace-band/resolve';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { readPaceRange, savePaceRange } from '@/lib/packs/pace-range';
import { isRange } from '@/lib/packs/pace-range-model';
import { no, say, withSwitch, type Db } from '@/lib/packs/pace-view-route';
import { packLeaderIds } from '@/lib/packs/server';

export const dynamic = 'force-dynamic';

/** A leader of THAT pack, or staff: the rule of the pack's pace band. An id that is not one of packs 1-3 is nobody's. */
async function mayNot(db: Db, caller: VerifiedCaller, packId: string): Promise<Response | null> {
  const isPack = (await clubPacks(db)).some((p) => p.id === packId);
  const leaders = isPack && !caller.isSuperUser && !caller.isStaff ? await packLeaderIds(db, packId, { strict: true }) : [];
  return isPack && mayWritePackBand(caller, leaders) ? null : no(403, 'forbidden', 'only this pack\'s leader or staff');
}

/**
 * GET /api/packs/:id/pace-range: how far from the target counts as in range on the pack's card: today's, and the one that starts tomorrow.
 * For a leader of that pack, or staff. Switch `pack_pace_view` (off: 404). docs/contracts/pack-pace-view.md, "The range".
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  return withSwitch(caller, 'GET /api/packs/[id]/pace-range', { write: false, failed: 'not_read' }, async (db) => {
    const { id } = await params;
    return await mayNot(db, caller, id) ?? say(await readPaceRange(db, id));
  });
}

/** PUT { steady, repeats, version }: from tomorrow on, never for today or before. 409 `changed` when somebody saved since that version. */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  return withSwitch(caller, 'PUT /api/packs/[id]/pace-range', { write: true, failed: 'not_saved' }, async (db) => {
    const { id } = await params;
    const refused = await mayNot(db, caller, id);
    if (refused) return refused;
    const body = await request.json().catch(() => null) as { version?: unknown } | null;
    if (!isRange(body)) return no(400, 'invalid_range', 'steady and repeats must be whole numbers inside the limits');
    const { version } = body as { version?: unknown };
    if (version !== null && typeof version !== 'string') return no(400, 'version_required', 'send the version that was read, null when it was null');
    const saved = await savePaceRange(db, id, body, version, caller.athleteId);
    return saved ? say(saved) : no(409, 'changed', 'somebody saved another range since', { current: await readPaceRange(db, id) });
  });
}

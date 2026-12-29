import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { cheerPack, uncheerPack } from '@/lib/packs/pack-cheer';
import { packCheerCards } from '@/lib/packs/pace-view';
import { forMember, no, say, withSwitch } from '@/lib/packs/pace-view-route';

export const dynamic = 'force-dynamic';

const bodyOf = async (request: Request) => {
  const body: unknown = await request.json().catch(() => null);
  return body && typeof body === 'object' ? body as Record<string, unknown> : {};
};
const isPress = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && !Number.isNaN(Date.parse(v));

/**
 * POST /api/packs/:id/cheer { date }: the feed's ordinary cheer to one run of everybody of the pack who ran that day and whose run the caller finds in the feed.
 * Once each, also when it is pressed twice. Switch `pack_pace_view` (off: 404). docs/contracts/pack-pace-view.md, "Cheer the pack".
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  return withSwitch(caller, 'POST /api/packs/[id]/cheer', { write: true, failed: 'not_saved' }, async (db) => {
    const { id } = await params;
    return forMember(db, caller, id, (await bodyOf(request)).date, async (me, date, entry) => say(await cheerPack(db, me, await packCheerCards(db, id, date, me, entry))));
  });
}

/** DELETE { date, presses }: takes off what those presses of the caller added, and no cheer that was there before. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  return withSwitch(caller, 'DELETE /api/packs/[id]/cheer', { write: true, failed: 'not_saved' }, async (db) => {
    const { id } = await params;
    const { date, presses } = await bodyOf(request);
    return forMember(db, caller, id, date, async (me, day, entry) => {
      if (!Array.isArray(presses) || !presses.length || presses.length > 5 || !presses.every(isPress)) return no(400, 'bad_body', 'presses must be 1 to 5 of the times that POST gave');
      return say(await uncheerPack(db, me, presses, await packCheerCards(db, id, day, me, entry)));
    });
  });
}

import { NextResponse } from 'next/server';
import { addToPack, isId, packAsks, readPack } from '@/lib/academy/open-packs';
import { packGate, packNo } from '@/lib/academy/open-packs-gate';

export const dynamic = 'force-dynamic';

/**
 * POST /api/academy/packs/:id/people { people: [{ athleteId, from }] }: several trainees at once into a pack or a level that is open
 * (requireStaffCaller inside packGate; a coach only their own trainees). `from` = the level they were shown in, or null.
 *   → { people: [{ athleteId, ok, code? }] }. Nobody is told.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return packGate(request, async (db, caller) => {
    const b = await request.json().catch(() => null) as { people?: unknown } | null;
    const people = packAsks(b?.people);
    if (!people?.length) return packNo(400, 'bad_request', 'people is a list of { athleteId, from }');
    const row = isId(id) ? await readPack(db, id) : null;
    if (!row || row.active === false) return packNo(404, 'no_such_pack', 'No such pack');
    return NextResponse.json({ people: await addToPack(db, caller, row.id, people) });
  });
}

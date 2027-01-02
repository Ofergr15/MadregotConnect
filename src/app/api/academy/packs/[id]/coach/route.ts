import { NextResponse } from 'next/server';
import { isId, PACK_PEOPLE_MAX } from '@/lib/academy/open-packs';
import { packGate, packNo } from '@/lib/academy/open-packs-gate';
import { setPackCoach } from '@/lib/academy/pack-coach';
import { isAcademyManager } from '@/lib/academy/pairing-server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * PUT /api/academy/packs/:id/coach { coachId | null, from?, people? }: who coaches this pack or level, by whoever runs the academy
 * (requireStaffCaller inside packGate). `people`: the trainees of the pack who move to that coach with it, as the screen showed them.
 *   → { coach: { id, name } | null, people: [{ athleteId, ok }] }
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return packGate(request, async (db, caller) => {
    if (!isAcademyManager(caller)) return packNo(403, 'academy_manager_required', 'Only whoever runs the academy');
    const b = await request.json().catch(() => null) as { coachId?: unknown; from?: unknown; people?: unknown } | null;
    const idOrNull = (v: unknown): v is string | null => v === null || isId(v);
    const people = b?.people === undefined ? [] : b.people;
    if (!b || !idOrNull(b.coachId) || !(b.from === undefined || idOrNull(b.from)) || !Array.isArray(people) || people.length > PACK_PEOPLE_MAX || !people.every(isId)) {
      return packNo(400, 'bad_request', 'coachId is a coach or null, people is a list of trainees');
    }
    if (!isId(id)) return packNo(404, 'no_such_pack', 'No such pack');
    const said = await setPackCoach(db, caller, id, { coachId: b.coachId, from: b.from, people: [...new Set(people as string[])] });
    return 'code' in said ? packNo(said.status, said.code, said.error, said.more) : NextResponse.json(said);
  });
}

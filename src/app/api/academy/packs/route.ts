import { NextResponse } from 'next/server';
import { addToPack, isFailure, isId, openPack, PACK_NAME_MAX, PACK_PURPOSE_MAX, packAsks, packLine, packOut } from '@/lib/academy/open-packs';
import { packGate, packNo, packSaid } from '@/lib/academy/open-packs-gate';
import { standingCoaches } from '@/lib/academy/pack-coach';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { hasRole } from '@/lib/auth/roles';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * POST /api/academy/packs { name, purpose?, likeId?, injured?, people?: [{ athleteId, from }], coachId? }: a coach or whoever runs the academy opens a pack and puts
 * people in it (docs/native-contracts/academy-packs.md). 404 while `academy_open_packs` is off. `requireStaffCaller` is asked inside packGate.
 * `coachId`: who coaches it, said by whoever runs the academy; the people who come in get that coach. Without it: no coach yet.
 *   → { pack: { id, bandNumber, name, purpose }, people: [{ athleteId, ok, code? }] }. The pack is open whatever the people's answers are;
 *     `people: null` = they were not added, and the pack is there, empty.
 */
export async function POST(request: Request) {
  return packGate(request, async (db, caller) => {
    const b = await request.json().catch(() => null) as { name?: unknown; purpose?: unknown; likeId?: unknown; people?: unknown; injured?: unknown; coachId?: unknown } | null;
    const name = packLine(b?.name, PACK_NAME_MAX);
    if (!name) return packNo(400, 'bad_name', `name must be a line of 1 to ${PACK_NAME_MAX} characters`);
    const purpose = b?.purpose === undefined || b.purpose === null ? null : packLine(b.purpose, PACK_PURPOSE_MAX);
    if (purpose === undefined) return packNo(400, 'bad_purpose', `purpose must be a line of 1 to ${PACK_PURPOSE_MAX} characters, or null`);
    const likeId = b?.likeId ?? null;
    const people = packAsks(b?.people);
    if (!(likeId === null || isId(likeId)) || !people) return packNo(400, 'bad_request', 'likeId is a level or null, people is a list of { athleteId, from }');
    // A coach who opens a pack is its coach. Whoever runs the academy says who, here or in PUT /api/academy/packs/:id/coach.
    const asked = isAcademyManager(caller) ? b?.coachId ?? null : null;
    if (asked !== null && !isId(asked)) return packNo(400, 'bad_request', 'coachId is a coach of the academy, or null');
    if (asked && !(await standingCoaches(db, [asked])).has(asked)) return packNo(400, 'coach_invalid', 'Not a coach of the academy');
    const made = await openPack(db, caller.athleteId!, { name, purpose, likeId, injured: b?.injured === true,
      coachId: isAcademyManager(caller) ? asked : hasRole(caller, 'academy_coach') ? caller.athleteId : null });
    if (isFailure(made)) return packSaid(made);
    const added = people.length ? await addToPack(db, caller, made.id, people).catch((err: unknown) => {
      console.error('[academy/packs] opened, people not added:', errorCode(err));
      return null;
    }) : [];
    return NextResponse.json({ pack: packOut(made), people: added });
  });
}

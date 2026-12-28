import { NextResponse } from 'next/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { behindAfterMove, sendBehindAfterMove } from '@/lib/groups/pack-move';
import { refuseClubPerson } from '@/lib/groups/pack-manage-right';
import { inAcademyNow, packMoveRight } from '@/lib/groups/pack-move-right';
import { packsBothOn } from '@/lib/groups/packs-both';
import { createServerClient } from '@/lib/supabase/server';
import { israelToday } from '@/lib/utils';

export const dynamic = 'force-dynamic';

type Db = ReturnType<typeof createServerClient>;
const no = (status: number, code: string, error: string) => NextResponse.json({ error, code }, { status });

/** Whoever could move this person to the pack they are in. */
async function gate(db: Db, caller: VerifiedCaller, athleteId: unknown): Promise<{ refused: Response; person?: undefined } | { refused?: undefined; person: { id: string; group_id: string | null } }> {
  if (!(await packsBothOn(db, caller.athleteId))) return { refused: no(404, 'not_found', 'Not found') };
  const right = packMoveRight(caller);
  if (right === 'none') return { refused: no(403, 'staff_required', 'Not open to this account') };
  if (typeof athleteId !== 'string' || !athleteId) return { refused: no(400, 'bad_request', 'athleteId is required') };
  const { data, error } = await db.from('athletes').select('id, status, approved, is_academy, group_id').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (error) throw error;
  if (right === 'academy' && !inAcademyNow(data)) {
    const refused = await refuseClubPerson(db, caller, athleteId, (data?.group_id as string | null) ?? null, 'Not open to this account');
    if (refused) return { refused: NextResponse.json(refused.body, { status: refused.status }) };
  }
  if (!data || data.status === 'removed') return { refused: no(404, 'not_found', 'Athlete not in this club') };
  return { person: { id: data.id as string, group_id: (data.group_id as string | null) ?? null } };
}

/**
 * After a move (item 160): which of this week's days the watch doesn't have as the pack they are in. Days of the week, 0 = Sunday.
 *   GET ?athleteId=   → { behind, notUpdated, known }        nothing is sent
 *   POST { athleteId } → { sent, behind, notUpdated, known }  sends `behind` alone, to this person alone, as the move itself does
 * `behind` can be sent again; `notUpdated` differs too and can't be. `known: false` = of a day it is not known what the watch has:
 * empty lists then don't mean that it is right. Sent again when nothing is behind: nothing goes. 503 `unread` = nothing is known. 404 while `packs_both` is off.
 */
async function answer(request: Request, athleteId: unknown, send: boolean) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  try {
    const { refused, person } = await gate(db, caller, athleteId);
    if (refused) return refused;
    const at = { athleteId: person.id, toGroupId: person.group_id, fromDate: israelToday() };
    if (send) return NextResponse.json(await sendBehindAfterMove(db, at));
    const { behind, notUpdated, known } = await behindAfterMove(db, at);
    return NextResponse.json({ behind, notUpdated, known });
  } catch (err) {
    console.error('[packs-both/watch]', errorCode(err));
    return no(503, 'unread', 'Not known');
  }
}

export const GET = (request: Request) => answer(request, new URL(request.url).searchParams.get('athleteId'), false);
export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { athleteId?: unknown } | null;
  return answer(request, body?.athleteId, true);
}

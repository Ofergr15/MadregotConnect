import type { createServerClient } from '@/lib/supabase/server';
import type { SessionUser } from '@/lib/auth-session';
import { mayWriteClubPlan } from '@/lib/auth/roles';
import { academyTraineesNotYours } from '@/lib/academy/pairing-server';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { youthCoachSeat } from '@/lib/youth/coach-role';
import { youthAthleteIds } from '@/lib/youth/world';

/**
 * The one send to watches that belongs to no stored plan: a library workout to a whole pack
 * (POST /api/coach/packs/overview), where the server chose the workout and the people.
 *
 * It is known by the very Request object that route built in this process. Nothing in a body, a header or an address can
 * say it: `packWorkout: true` in the body used to, and any staff account could write it with any workout and any people.
 */
const packSends = new WeakMap<Request, { key?: string; pack?: string[] }>();
/**
 * `key`: what the send's delivery rows are known by (lib/watch/pack-row.ts packSendKey). `pack`: everybody in the pack, when
 * only some of them are sent to: who may send is decided for the whole pack.
 */
export const markPackSend = <T extends Request>(request: T, key?: string, pack?: string[]): T => { packSends.set(request, { key, pack }); return request; };
export const isPackSend = (request: Request): boolean => packSends.has(request);
export const packSendKeyOf = (request: Request): string | undefined => packSends.get(request)?.key;
export const packSendAll = (request: Request): Array<{ id: string }> | undefined => packSends.get(request)?.pack?.map((id) => ({ id }));

/** Does a pack send leave its record for a Garmin watch, and so replace its own first copy when sent again? Not read = off. */
export async function packSendRecordOn(db: ReturnType<typeof createServerClient>): Promise<boolean> {
  try {
    const { rows, failed } = await readClubEnablementRows(['pack_send_record'], db);
    return !failed && resolveClubScope('pack_send_record', rows ?? []);
  } catch {
    return false;
  }
}

/**
 * How many of a pack send's people this caller may not send to. A club coach and an admin send to a whole pack, trainees
 * and under-21 included (Ofer). Anybody else on staff: an academy trainee only as one of their coaches or the academy
 * manager, and somebody under 21 only as the youth coach (lib/youth/coach-role.ts). Club runners are nobody's business
 * here. Throws when it could not be read.
 */
export async function packSendRefused(
  db: ReturnType<typeof createServerClient>, caller: SessionUser, athletes: Array<{ id: string; is_academy?: boolean | null }>,
): Promise<number> {
  if (mayWriteClubPlan(caller)) return 0;
  const refused = new Set(await academyTraineesNotYours(caller, athletes.filter((a) => a.is_academy !== false).map((a) => a.id)));
  const youth = await youthAthleteIds(db as never);
  if (youth.failed) throw new Error('youth not read');
  const young = athletes.filter((a) => youth.ids.has(a.id));
  if (young.length && !(await youthCoachSeat(db as never, caller))) for (const a of young) refused.add(a.id);
  return refused.size;
}

/**
 * Y4 — the server side of the youth coach's registration queue (pure rules: ./coach-queue.ts).
 * Contract: docs/native-contracts/youth-coach-queue.md.
 */
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { assertU21ServerEnv } from '@/lib/u21/env-guard';
import { youthErr, youthU21On } from './messages-server';
import { youthAthleteIds } from './world';
import { youthCoachSeat, type YouthCoachSeat } from './coach-role';

type Db = ReturnType<typeof createServerClient>;

export type CoachQueueGate = { denied: Response } | { denied: null; caller: VerifiedCaller; db: Db; seat: YouthCoachSeat };

/**
 * 503 (Supabase env refused) → 401 no session → 404 `feature_off` (`youth_u21` off) → 403 `view_as` (a write
 * while viewing as someone) → 403 `forbidden` for anyone who is not the youth coach or an admin (Y8,
 * lib/youth/coach-role.ts: a staff account leading a youth group; the super user too). A youth row never
 * passes, even with a staff role, and a failed read refuses (the queue holds minors' health answers).
 */
export async function coachQueueGate(request: Request, write: boolean): Promise<CoachQueueGate> {
  const env = assertU21ServerEnv();
  if (env.denied) return { denied: env.denied };
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  const db = createServerClient();
  if (!(await youthU21On(db))) return { denied: youthErr(404, 'feature_off', 'not found') };
  if (write && caller.viewingAsBy) return { denied: youthErr(403, 'view_as', 'Read-only while viewing as someone else') };
  if (!caller.isStaff && !caller.isSuperUser) return { denied: youthErr(403, 'forbidden') };
  if (caller.athleteId && !caller.isSuperUser) {
    const youth = await youthAthleteIds(db);
    if (youth.failed || youth.ids.has(caller.athleteId)) return { denied: youthErr(403, 'forbidden') };
  }
  const seat = await youthCoachSeat(db, caller);
  if (!seat) return { denied: youthErr(403, 'forbidden', 'Youth coach or admin only') };
  return { denied: null, caller, db, seat };
}

/** No cache anywhere: the answer carries a minor's health answers (spec rule 5: not into the phone's SWR cache). */
export const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

/** Migration 199 not applied: the table is missing. */
export const tableMissing = (e: { code?: string } | null | undefined) => !!e && (e.code === '42P01' || e.code === 'PGRST205');

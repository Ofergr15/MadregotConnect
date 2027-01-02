/** The server side of the U21 contact requests (rules: ./contact.ts; table: supabase/drafts/u21_contact_requests.NOT-RUN.sql). */
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { errorCode } from '@/lib/errors/swallowed';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { youthAthleteIds } from '@/lib/youth/world';
import { assertU21ServerEnv } from './env-guard';

type Db = ReturnType<typeof createServerClient>;

export const CONTACT_TABLE = 'u21_contact_requests';
export const CONTACT_COLUMNS = 'id, full_name, phone, birth_date, parent_phone, status, created_at, status_at';
/** Minors' names and phones: kept nowhere on the way. */
export const CONTACT_NO_STORE = { 'Cache-Control': 'private, no-store' } as const;
export const CONTACT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type U21ContactSwitch = 'on' | 'off' | 'unread';
/**
 * The switch `u21_contact_only`, club-wide. 'unread' (an error, a time limit) is neither: taken for off, the long form with its health
 * questions could open while the switch is on. Whoever asks closes. No table of switches = off, as by default.
 */
export async function u21ContactSwitch(db: Db): Promise<U21ContactSwitch> {
  try {
    const { rows, failed } = await readClubEnablementRows(['u21_contact_only'], db);
    if (failed) return 'unread';
    return resolveClubScope('u21_contact_only', rows ?? []) ? 'on' : 'off';
  } catch {
    return 'unread';
  }
}
/** What a route that needs the switch answers without it; null = it is on. */
export const contactClosed = (s: U21ContactSwitch): Response | null =>
  (s === 'on' ? null : s === 'off' ? contactErr(404, 'feature_off') : contactErr(503, 'unavailable'));

export const contactErr = (status: number, code: string): Response =>
  NextResponse.json({ error: code, code }, { status, headers: CONTACT_NO_STORE });

/** For the log and the error report: the code and the name alone. A database's message and details repeat what was typed. */
export function contactErrorCode(e: unknown): string {
  const { code, name } = (e && typeof e === 'object' ? e : {}) as { code?: unknown; name?: unknown };
  return errorCode({ code, name });
}
/** No answer in time: the row may be there. */
export const contactUnsure = (e: { code?: string } | null | undefined): boolean => e?.code === 'ABORT_ERR';

/** The draft was not run: there is no table. */
export const contactTableMissing = (e: { code?: string } | null | undefined): boolean => e?.code === '42P01' || e?.code === 'PGRST205';
/** supabase/drafts/u21_joined_and_moves.NOT-RUN.sql was not run: the older CHECK, a column that is not there, or one that is still required. */
export const contactRulesOld = (e: { code?: string } | null | undefined): boolean =>
  contactTableMissing(e) || ['23514', '23502', '42703', 'PGRST204'].includes(e?.code ?? '');

/**
 * Who may read, mark and erase the requests: an admin or the super user, as in GET /api/u21/registrations. Nobody else: not a coach, an
 * academy manager, a youth coach or a pack leader. An account marked as youth never passes, whatever its role, and a failed read of that
 * mark refuses. While viewing the app as somebody, refused for reading too. The switch does not close it (`sw`): what was left stays
 * readable and can be erased after it is off. Marking asks for it to be on.
 */
export async function u21ContactGate(request: Request): Promise<{ denied: Response } | { denied: null; caller: VerifiedCaller; db: Db; sw: U21ContactSwitch }> {
  const env = assertU21ServerEnv();
  if (env.denied) return { denied: env.denied };
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (caller.viewingAsBy || !(caller.isSuperUser || hasRole(caller, 'admin'))) return { denied: contactErr(403, 'forbidden') };
  const db = createServerClient();
  if (caller.athleteId && !caller.isSuperUser) {
    const youth = await youthAthleteIds(db);
    if (youth.failed || youth.ids.has(caller.athleteId)) return { denied: contactErr(403, 'forbidden') };
  }
  return { denied: null, caller, db, sw: await u21ContactSwitch(db) };
}

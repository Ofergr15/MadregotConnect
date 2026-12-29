import { NextResponse } from 'next/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';
import { PackLaneUnknownError } from '@/lib/groups/pack-lane';
import { DAYS_BACK, paceViewEntry, paceViewOn, type Entry } from '@/lib/packs/pace-view';
import { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

/** What the routes of the pack's card have in common: the order of the questions, and the words of the answers. docs/contracts/pack-pace-view.md */
export type Db = ReturnType<typeof createServerClient>;
const NO_STORE = { 'Cache-Control': 'private, no-store' };
export const say = (body: object) => NextResponse.json(body, { headers: NO_STORE });
export const no = (status: number, code: string, error: string, more: object = {}) => NextResponse.json({ error, code, ...more }, { status, headers: NO_STORE });

/** After the session: the switch, then (for a write) not while viewing as somebody. A failure anywhere is a 503 with `failed`. */
export async function withSwitch(
  caller: VerifiedCaller, where: string, opts: { write: boolean; failed: 'not_read' | 'not_saved' }, run: (db: Db) => Promise<Response>,
): Promise<Response> {
  try {
    const db = createServerClient();
    if (!(await paceViewOn(db))) return no(404, 'feature_off', 'not found');
    if (opts.write && caller.viewingAsBy) return no(403, 'view_as', 'read-only while viewing as someone else');
    return await run(db);
  } catch (err) {
    if (err instanceof PackLaneUnknownError) return no(409, 'pack_unclear', 'which week is this pack\'s is not known');
    console.error(`${where}:`, errorCode(err));
    return no(503, opts.failed, 'try again');
  }
}

/** A member of that pack today, 21 or more, and one of the last seven days. */
export async function forMember(
  db: Db, caller: VerifiedCaller, packId: string, asked: unknown, run: (callerId: string, date: string, entry: Extract<Entry, { ok: true }>) => Promise<Response>,
): Promise<Response> {
  const entry = await paceViewEntry(db, packId, caller);
  if (!entry.ok) return no(403, entry.code, 'forbidden');
  const today = israelToday();
  const date = asked ?? today;
  if (typeof date !== 'string' || !isCalendarDate(date) || date > today || date < addDaysToDateStr(today, -DAYS_BACK)) return no(400, 'bad_date', 'date must be one of the last 7 days');
  return run(caller.athleteId!, date, entry);
}

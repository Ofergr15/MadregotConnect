/** What every route of one programme asks first, and how it refuses (docs/contracts/academy-one-programme.md). */
import { NextResponse } from 'next/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { staff } from '@/lib/plan-builder/route-helpers';
import { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { readDraft, type Db, type DraftRow } from './draft';
import { loadScope, mayUse, type Scope } from './people';
import { stateOf } from './state';

export const ACADEMY_ONE_PROGRAMME_FEATURE = 'academy_one_programme' as const;
const WEEKS_AHEAD = 4;

export const refuse = (status: number, code: string, more: object = {}) => NextResponse.json({ error: code, code, ...more }, { status, headers: { 'Cache-Control': 'no-store' } });
export const isWeek = (v: unknown): v is string => {
  if (!isCalendarDate(v) || planWeekStartOf(v) !== v) return false;
  const now = planWeekStartOf(israelToday());
  return v >= now && v <= addDaysToDateStr(now, 7 * WEEKS_AHEAD);
};

export type Gate = { denied: Response } | { denied: null; db: Db; me: string; caller: VerifiedCaller };
/** The switch comes first: with it off nobody is told more than that. */
export async function programmeGate(req: Request): Promise<Gate> {
  const { denied, me, caller } = await staff(req);
  if (denied) return { denied };
  const db = createServerClient();
  if (!(await isFeatureEnabled(ACADEMY_ONE_PROGRAMME_FEATURE, me, db).catch(() => false))) return { denied: refuse(404, 'feature_off') };
  try { if (!(await mayUse(db, caller))) return { denied: refuse(403, 'no_trainees') }; } catch (e) { return { denied: notRead(e) }; }
  return { denied: null, db, me, caller };
}

export function notRead(e: unknown): Response {
  console.error('[academy/programme] not read:', errorCode(e));
  return refuse(503, 'not_read');
}

/** The draft and the people as they are now. Throws when either was not read. */
export async function load(g: Extract<Gate, { denied: null }>, week: string): Promise<{ row: DraftRow | null; scope: Scope }> {
  const [row, scope] = await Promise.all([readDraft(g.db, g.me, week), loadScope(g.db, g.caller, week)]);
  return { row, scope };
}
export const show = async (week: string, row: DraftRow | null, scope: Scope) => stateOf(week, row, scope, await messageApproval(false));
export const answer = async (week: string, row: DraftRow | null, scope: Scope, status = 200) => NextResponse.json(await show(week, row, scope), { status, headers: { 'Cache-Control': 'no-store' } });

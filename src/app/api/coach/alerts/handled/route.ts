import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { isCalendarDate } from '@/lib/calendar-date';
import { newestRunDay } from '@/lib/coach/quiet';
import { handledSwitch, holds, mark, shown, unmark, type HandledMark } from '@/lib/coach/no-run-handled';
import { apiError } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';
import { israelToday } from '@/lib/utils';

export const dynamic = 'force-dynamic';

/**
 * POST   /api/coach/alerts/handled { athleteId, lastRun } → { athleteId, handled }: "being handled", on somebody's alert of days without a run
 * DELETE /api/coach/alerts/handled?athleteId=&at=         → { athleteId, handled: null }: undone, by whoever may handle it
 *
 * Who: staff, for the people GET /api/coach/alerts shows them. 404 while `no_run_alert_handled` is off for the caller, 403 while viewing
 * as somebody else. Nothing is sent to anybody. What was not read = 503, and nothing was changed.
 * Rules: lib/coach/no-run-handled.ts. Contract: docs/native-contracts/no-run-handled.md.
 */
type Db = ReturnType<typeof createServerClient>;
const refuse = (status: number, error: string, code: string, extra: Record<string, unknown> = {}) => NextResponse.json({ ...extra, error, code }, { status });
const unavailable = () => apiError(503, 'Something could not be read. Nothing was changed.');

/** The answer to refuse with, or whose hands it is in. */
async function gate(request: Request, db: Db): Promise<{ no: Response } | { no: null; caller: VerifiedCaller; me: string }> {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { no: denied };
  if (caller.viewingAsBy) return { no: refuse(403, 'Read-only while viewing as someone else', 'view_as') };
  const on = await handledSwitch(db, caller.athleteId);
  if (on === null) return { no: unavailable() };
  if (!on || !caller.athleteId) return { no: apiError(404, 'not found', 'not_found') };
  return { no: null, caller, me: caller.athleteId };
}
async function mayHandle(db: Db, caller: VerifiedCaller, athleteId: string): Promise<boolean> {
  const scope = await staffAthleteScope(db, caller, { orThrow: true, cover: true });
  return !scope || scope.has(athleteId);
}
const view = async (db: Db, athleteId: string, m: HandledMark, me: string) => (await shown(db, new Map([[athleteId, m]]), me)).get(athleteId)!;

export async function POST(request: Request) {
  try {
    const db = createServerClient();
    const g = await gate(request, db);
    if (g.no) return g.no;
    const body = (await request.json().catch(() => null)) as { athleteId?: unknown; lastRun?: unknown } | null;
    const athleteId = typeof body?.athleteId === 'string' ? body.athleteId.trim().toLowerCase() : '';
    const lastRun = body?.lastRun;
    if (!athleteId || (lastRun !== null && !isCalendarDate(lastRun))) return apiError(400, 'athleteId and lastRun (a day, or null) are required', 'bad_request');
    if (!(await mayHandle(db, g.caller, athleteId))) return refuse(403, 'Not in your scope', 'not_your_trainee');

    // By the run that is there now: a screen from before it must not take a new gap's alert away.
    const newest = await newestRunDay(db, athleteId, israelToday());
    if ((newest ?? '') > ((lastRun as string | null) ?? '')) return refuse(409, 'There is a newer run', 'ran_since', { athleteId, lastRun: newest });
    const r = await mark(db, athleteId, g.me, newest);
    const handled = await view(db, athleteId, r.mark, g.me);
    if (r.is === 'taken') return refuse(409, 'Somebody is already handling it', 'already_handled', { athleteId, handled });
    return NextResponse.json({ athleteId, handled });
  } catch (err) {
    console.error('POST /api/coach/alerts/handled:', errorCode(err));
    return unavailable();
  }
}

export async function DELETE(request: Request) {
  try {
    const db = createServerClient();
    const g = await gate(request, db);
    if (g.no) return g.no;
    const q = new URL(request.url).searchParams;
    const athleteId = (q.get('athleteId') ?? '').trim().toLowerCase();
    const at = q.get('at') ?? '';
    if (!athleteId || !Number.isFinite(Date.parse(at))) return apiError(400, 'athleteId and at are required', 'bad_request');
    if (!(await mayHandle(db, g.caller, athleteId))) return refuse(403, 'Not in your scope', 'not_your_trainee');
    const other = await unmark(db, athleteId, at);
    // Another mark that is over by itself hides nothing, so the alert is back either way.
    if (other && holds(other, other.run, new Date())) return refuse(409, 'It was marked again since', 'changed', { athleteId, handled: await view(db, athleteId, other, g.me) });
    return NextResponse.json({ athleteId, handled: null });
  } catch (err) {
    console.error('DELETE /api/coach/alerts/handled:', errorCode(err));
    return unavailable();
  }
}

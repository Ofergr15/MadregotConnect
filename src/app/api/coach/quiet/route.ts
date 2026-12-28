import { NextResponse } from 'next/server';
import { unstable_cache } from 'next/cache';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { handledSwitch, quietWithHandled } from '@/lib/coach/no-run-handled';
import { weekChoiceOf } from '@/lib/week-choice';
import { computeQuiet, QUIET_DEFAULT_DAYS, QUIET_MAX_DAYS } from '@/lib/coach/quiet';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/coach/quiet?days=3[&week=plan]
//
// "שקטים 3+ ימים": active roster members whose last activity is `days`+ days before today
// in Israel, or who never logged one; injured / paused never (lib/coach/quiet.ts). Staff-only
// (requireStaffCaller, from the verified session). The answer is club-wide and the same for every
// staff member, so it is cached for two minutes per `days`, like /api/coach/roster.
// `week=plan` adds `lastRunDay` to each row (its own cache key); who is on the list is the same.
// With `no_run_alert_handled` on for the caller: on the rows of their own scope, who is being handled, and apart, who is out
// (lib/coach/no-run-handled.ts). The marks and the scope are read for each request, only the list is cached. Off = as before.
const cached = unstable_cache(
  (days: number) => computeQuiet(createServerClient(), { days }),
  ['coach-quiet-v1'],
  { revalidate: 120 },
);
const cachedRunDay = unstable_cache(
  (days: number) => computeQuiet(createServerClient(), { days, runDay: true }),
  ['coach-quiet-v1', 'week-plan'],
  { revalidate: 120 },
);

const cachedAway = unstable_cache(
  (days: number, runDay: boolean) => computeQuiet(createServerClient(), { days, runDay, away: true }),
  ['coach-quiet-v1', 'away'],
  { revalidate: 120 },
);

async function quiet(days: number, runDay: boolean, away: boolean) {
  try {
    return await (away ? cachedAway(days, runDay) : runDay ? cachedRunDay(days) : cached(days));
  } catch (err) {
    if (err instanceof Error && /incrementalCache missing/.test(err.message)) {
      return computeQuiet(createServerClient(), { days, ...(runDay ? { runDay } : {}), ...(away ? { away } : {}) });
    }
    throw err;
  }
}

export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  try {
    const raw = new URL(request.url).searchParams.get('days');
    const days = raw == null || raw === '' ? QUIET_DEFAULT_DAYS : Number(raw);
    if (!Number.isInteger(days) || days < 1 || days > QUIET_MAX_DAYS) {
      return NextResponse.json({ error: `days must be an integer 1–${QUIET_MAX_DAYS}`, code: 'bad_request' }, { status: 400 });
    }
    const choice = weekChoiceOf(request);
    const db = createServerClient();
    if (!(await handledSwitch(db, caller.athleteId).catch(() => null))) return NextResponse.json({ ...(await quiet(days, choice.plan, false)), ...choice.echo });
    const [body, scope] = await Promise.all([
      quiet(days, choice.plan, true),
      staffAthleteScope(db, caller, { orThrow: true, cover: true }).catch((err: unknown) => { console.error('[coach/quiet] scope not read:', errorCode(err)); return undefined; }),
    ]);
    return NextResponse.json({ ...(await quietWithHandled(db, caller, body, scope)), ...choice.echo });
  } catch (error) {
    console.error('[coach/quiet] failed:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the quiet list', code: 'internal' }, { status: 500 });
  }
}

import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { isFeatureEnabled } from '@/lib/features/server';
import { handledSwitch, withHandled } from '@/lib/coach/no-run-handled';
import type { QuietRunner } from '@/lib/coach/quiet';
import { computeCoachAlerts, HEALTH_ALERTS_ON, NO_RUN_DEFAULT_DAYS, NO_RUN_MAX_DAYS } from '@/lib/coach/alerts';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/coach/alerts?days=3
//
// TP-VS-MADREGOT §2 rank 6: the alerts column (lib/coach/alerts.ts) — no run in `days`+
// days, the next session not confirmed on a connected Garmin, last night's sleep or this
// morning's resting HR outside the runner's own normal range.
//
// Sleep and resting HR alerts are OFF for every role (HEALTH_ALERTS_ON in lib/coach/alerts.ts): not read, not sent.
// Staff only (requireStaffCaller), runners in the caller's `staffAthleteScope`. If turned on, sleep and
// resting HR are health data and follow GET /api/academy/body (`mayCoach`): an academy
// manager / admin / the owner read them for everyone in scope, an academy coach for their own
// trainees, anyone else not at all. The run and watch facts are ones staff already read
// (/api/coach/quiet, the send sheet's deliveries). `Cache-Control: private, no-store`.
// With `no_run_alert_handled` on for the caller: who is being handled is apart from the alerts, and so is who is out
// (lib/coach/no-run-handled.ts, docs/native-contracts/no-run-handled.md). Off, or the switch not read: every alert, as before.
// Behind `coach_alerts` (on by default, a row can switch it off): 404 while it is off for the caller.
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('coach_alerts', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const raw = new URL(request.url).searchParams.get('days');
  const days = raw == null || raw === '' ? NO_RUN_DEFAULT_DAYS : Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > NO_RUN_MAX_DAYS) {
    return NextResponse.json({ error: `days must be an integer 1–${NO_RUN_MAX_DAYS}`, code: 'bad_request' }, { status: 400 });
  }
  try {
    const db = createServerClient();
    const [scope, handling] = await Promise.all([staffAthleteScope(db, caller, { orThrow: true, cover: true }), handledSwitch(db, caller.athleteId).catch(() => null)]);
    let health: 'all' | 'trainees' | 'none' = 'none';
    let healthIds: Set<string> | null = new Set();
    // Off for everybody (HEALTH_ALERTS_ON): then nobody's sleep or resting HR is read or sent.
    if (!HEALTH_ALERTS_ON) {
      health = 'none';
    } else if (isAcademyManager(caller)) {
      health = 'all';
      healthIds = null;
    } else if (caller.athleteId) {
      const mine = await traineeIdsOfCoach(db as never, caller.athleteId, { orThrow: true });
      if (mine.length) {
        health = 'trainees';
        healthIds = new Set(mine);
      }
    }
    let away: QuietRunner[] = [];
    const body = await computeCoachAlerts(db, { scope, healthIds, health, noRunDays: days, ...(handling ? { onAway: (a: QuietRunner[]) => { away = a; } } : {}) });
    return NextResponse.json(handling ? await withHandled(db, caller, body, away) : body, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/alerts] failed:', errorCode(error));
    reportRouteError('coach/alerts', error);
    return NextResponse.json(internalErrorBody('Failed to load alerts'), { status: 500 });
  }
}

import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireSelfOrTraineeAccess } from '@/lib/academy/pairing-server';
import { readPaceAlerts, savePaceAlertsChoice } from '@/lib/academy/pace-alerts';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const notOffered = () => NextResponse.json({ error: 'not-available', code: 'not_available' }, { status: 404, headers: NO_STORE });

/**
 * "התראות קצב בשעון": does my watch beep when I leave the pace range (lib/academy/pace-alerts.ts).
 *
 * GET [?athleteId=] → { pref: true|false|null, allowed, on }. `pref` null = never asked, and that is "off"; `allowed`
 *   false = the academy stopped the beeps for everybody, null = its setting was not read (then `on` is false).
 *   Mine, or a trainee of mine for their coach: to read only.
 * POST { pref: true|false } → the same, with `repushed: 0`. The signed-in runner's own answer and nobody else's: there is
 *   no way to name another person, and it is refused while viewing as somebody. It sends nothing: it is on the watch
 *   from the next send.
 *
 * 404 while `native_pace_alerts_pref` is off for that runner; 503 when it could not be read, and then nothing is said.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const athleteId = new URL(request.url).searchParams.get('athleteId')?.trim() || caller.athleteId;
  if (!athleteId) return notOffered();
  if (athleteId !== caller.athleteId) {
    const access = await requireSelfOrTraineeAccess(request, athleteId);
    if (access.denied) return access.denied;
  }
  try {
    const own = await readPaceAlerts(athleteId);
    return own ? NextResponse.json(own, { headers: NO_STORE }) : notOffered();
  } catch (error) {
    console.error('[pace-alerts] not read:', errorCode(error));
    return apiError(503, 'Could not read the pace alerts choice');
  }
}

export async function POST(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 });
  if (!caller.athleteId) return notOffered();
  const body = await request.json().catch(() => null);
  if (typeof body?.pref !== 'boolean') return NextResponse.json({ error: 'pref must be true or false', code: 'bad_request' }, { status: 400 });
  const pref: boolean = body.pref;
  try {
    const before = await readPaceAlerts(caller.athleteId);
    if (!before) return notOffered();
    await savePaceAlertsChoice(caller.athleteId, pref, before.pref);
    return NextResponse.json({ pref, allowed: before.allowed, on: before.allowed === true && pref, repushed: 0 }, { headers: NO_STORE });
  } catch (error) {
    console.error('[pace-alerts] not saved:', errorCode(error));
    return apiError(503, 'The choice was not saved');
  }
}

import { NextResponse } from 'next/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { mayCoach } from '@/lib/academy/pairing-server';
import { apiError } from '@/lib/api-error';
import { parseTime } from '@/lib/academy/benchmark';
import { proposedZones, repaceOffset } from '@/lib/academy/benchmark-zones';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/benchmark-zones?athleteId=&time=7:41&prev=7:58 — PROPOSED zones from a
 * 2000 m result. Read-only arithmetic (nothing is written; applying is the existing
 * pace-update flow). Gated like the trainee's record: self, their coaches, the manager.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const sp = new URL(request.url).searchParams;
  const athleteId = sp.get('athleteId') || '';
  if (!athleteId) return NextResponse.json({ error: 'athleteId required' }, { status: 400 });
  // mayCoach throws when the pairing could not be read: said as our own error, not a bare 500.
  const mine = await mayCoach(caller, athleteId).catch((err: unknown) => { console.error('[academy/benchmark-zones] pairing not read:', errorCode(err)); return null; });
  if (mine === null) return apiError(503, 'Could not read whose trainee this is.');
  if (!mine) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const t = parseTime(sp.get('time') || '');
  const zones = t == null ? null : proposedZones(t);
  if (!zones) return NextResponse.json({ error: 'implausible time' }, { status: 400 });
  const prev = parseTime(sp.get('prev') || '');
  return NextResponse.json({ zones, offsetSec: repaceOffset(prev, t!) });
}

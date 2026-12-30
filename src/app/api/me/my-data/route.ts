import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { loadMyData, MAX_HR_MAX, MAX_HR_MIN } from '@/lib/me/my-data';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * "הנתונים שלי" — the athlete's own max heart rate, five HR zones, VO2max series and pace ranges.
 *
 * GET   /api/me/my-data[?athleteId=…]  → lib/me/my-data MyData. Self, or staff for another athlete (`mayActFor`, JWT identity).
 * PATCH /api/me/my-data { maxHrBpm: 120..230 | null [, athleteId] } → { maxHr } — sets `athletes.max_hr_bpm` (null clears it back
 *   to the observed figure). Same gate; refused in "view as". Health data: never cached.
 */
async function target(request: Request, bodyId?: unknown) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (caller.viewingAsBy) return { denied: NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 }) };
  const asked = bodyId ?? new URL(request.url).searchParams.get('athleteId');
  const id = typeof asked === 'string' && asked ? asked : caller.athleteId;
  if (!id) return { denied: NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 }) };
  if (!mayActFor(caller, id)) return { denied: NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 }) };
  return { denied: null, id };
}

export async function GET(request: Request) {
  const t = await target(request);
  if (t.denied) return t.denied;
  try {
    return NextResponse.json(await loadMyData(createServerClient(), t.id!), { headers: NO_STORE });
  } catch (error) {
    console.error('[my-data] failed:', errorCode(error));
    reportRouteError('me/my-data', error);
    return NextResponse.json(internalErrorBody('Failed to load the numbers'), { status: 500 });
  }
}

export async function PATCH(request: Request) {
  let body: { maxHrBpm?: unknown; athleteId?: unknown } | null = null;
  try { body = await request.json(); } catch { /* handled below */ }
  const t = await target(request, body?.athleteId);
  if (t.denied) return t.denied;
  const v = body?.maxHrBpm;
  if (v !== null && !(typeof v === 'number' && Number.isInteger(v) && v >= MAX_HR_MIN && v <= MAX_HR_MAX)) {
    return NextResponse.json({ error: `maxHrBpm must be a whole number from ${MAX_HR_MIN} to ${MAX_HR_MAX}, or null`, code: 'bad_max_hr' }, { status: 400 });
  }
  try {
    const db = createServerClient();
    const { error } = await db.from('athletes').update({ max_hr_bpm: v }).eq('id', t.id!);
    if (error) {
      if (isMissingColumn(error)) return NextResponse.json({ error: 'Not available yet', code: 'unavailable' }, { status: 503 });
      throw error;
    }
    const { maxHr } = await loadMyData(db, t.id!);
    return NextResponse.json({ maxHr }, { headers: NO_STORE });
  } catch (error) {
    console.error('[my-data] save failed:', errorCode(error));
    reportRouteError('me/my-data', error);
    return NextResponse.json(internalErrorBody('Failed to save'), { status: 500 });
  }
}

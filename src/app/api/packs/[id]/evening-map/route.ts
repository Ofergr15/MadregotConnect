import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';
import { eveningMapOn, loadEveningMap } from '@/lib/evening-map/server';

export const dynamic = 'force-dynamic';

const off = () => NextResponse.json({ error: 'not found', code: 'feature_off' }, { status: 404 });

/**
 * GET /api/packs/:id/evening-map — where the pack ran this evening, on one map, and who ran (R52). lib/evening-map/server.ts.
 *
 * Who: a member of THAT pack, or staff, who get the same answer. Anyone else 403 `not_member`, also for an unknown pack.
 * 404 `feature_off`: `native_pack_evening_map` is not on for the whole club, `route_area_cut` or its setting is off, or the viewer
 * (staff too) is not known to be 21 or is a test account.
 * The server picks the evening: from 16:00 today's, before that yesterday's. No other day can be asked for.
 * The tick makes it once, at 21:30, and nothing is added to it afterwards. This route only reads what is stored.
 * `lines` = pieces of line in one mixed list, with no name, number or hour. `runners` = names and whole km, by name.
 * Before 21:30, under 4 people, or before migration 469: both are empty. Something not read: 503 `unavailable`, no name and no line.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await eveningMapOn(db))) return off();
    if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'forbidden', code: 'not_member' }, { status: 403 });
    const answer = await loadEveningMap(db, id, { athleteId: caller.athleteId ?? null, isStaff: !!(caller.isStaff || caller.isSuperUser), lookOnly: !!caller.viewingAsBy });
    if (answer.status === 'off') return off();
    if (answer.status === 'not_member') return NextResponse.json({ error: 'forbidden', code: 'not_member' }, { status: 403 });
    return NextResponse.json(answer.map, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    console.error('GET /api/packs/[id]/evening-map error:', errorCode(err));
    return NextResponse.json({ error: 'not read', code: 'unavailable' }, { status: 503 });
  }
}

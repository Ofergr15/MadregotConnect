import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err, onlineStaffGate } from '@/lib/academy/online-server';
import { ACADEMY_ONLINE_SEASON_KEY, parseSeason, validSeasonInput } from '@/lib/academy/online';
import { israelToday } from '@/lib/utils';
import type { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

// GET /api/academy/online/season → { season }        staff: what is set now (null = nothing yet)
// PUT /api/academy/online/season { name?, zoomLink, zoomFirstDate, zoomTime?, zoomEveryDays? } → { season }
//
// The season's one Zoom link (app_settings `academy_online_season`, the row GET /me reads). Staff only;
// writes refused while viewing-as. A bad field is a 400 naming it. `season` is the same shape /me returns
// (with zoomNextDate). Flag native_academy_online (off → 404). Contract: docs/native-contracts/academy-online.md.

async function readSeason(db: ReturnType<typeof createServerClient>) {
  const { data, error } = await db.from('app_settings').select('value').eq('key', ACADEMY_ONLINE_SEASON_KEY).maybeSingle();
  if (error) throw error;
  return parseSeason((data as { value: string | null } | null)?.value ?? null, israelToday());
}

export async function GET(request: Request) {
  const g = await onlineStaffGate(request, 'staff');
  if (g.denied) return g.denied;
  try {
    return NextResponse.json({ season: await readSeason(g.db) });
  } catch (error) {
    console.error('[academy/online/season] GET failed:', error);
    return NextResponse.json(internalErrorBody('Failed to load the season'), { status: 500 });
  }
}

export async function PUT(request: Request) {
  const g = await onlineStaffGate(request, 'staff');
  if (g.denied) return g.denied;
  const v = validSeasonInput(await request.json().catch(() => null));
  if (!v.ok) return NextResponse.json({ error: 'Invalid season', code: 'bad_request', fields: v.fields }, { status: 400 });
  try {
    const { error } = await g.db.from('app_settings')
      .upsert({ key: ACADEMY_ONLINE_SEASON_KEY, value: JSON.stringify(v.value) }, { onConflict: 'key' });
    if (error) throw error;
    return NextResponse.json({ season: parseSeason(JSON.stringify(v.value), israelToday()) });
  } catch (error) {
    console.error('[academy/online/season] PUT failed:', error);
    return NextResponse.json(internalErrorBody('Failed to save the season'), { status: 500 });
  }
}

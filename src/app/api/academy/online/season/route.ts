import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err, onlineStaffGate } from '@/lib/academy/online-server';
import { ACADEMY_ONLINE_SEASON_KEY, parseSeason, validSeasonInput } from '@/lib/academy/online';
import { israelToday } from '@/lib/utils';
import type { createServerClient } from '@/lib/supabase/server';
import { ChangedMeanwhile, changeSetting } from '@/lib/app-setting';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/academy/online/season → { season }        staff: what is set now (null = nothing yet)
// PUT /api/academy/online/season { name?, zoomLink, zoomFirstDate, zoomTime?, zoomEveryDays?, seen? } → { season }
//
// `seen` = the season as this screen read it (an empty one = there was none). Another one stands now, and not the one sent:
// 409 `season_changed` with it, nothing written. Without `seen`: not checked, as before.
// The season's one Zoom link (app_settings `academy_online_season`, the row GET /me reads). Staff only;
// writes refused while viewing-as. A bad field is a 400 naming it. `season` is the same shape /me returns
// (with zoomNextDate). Flag native_academy_online (off → 404). Contract: docs/native-contracts/academy-online.md.

async function readSeason(db: ReturnType<typeof createServerClient>) {
  const { data, error } = await db.from('app_settings').select('value').eq('key', ACADEMY_ONLINE_SEASON_KEY).maybeSingle();
  if (error) throw error;
  return parseSeason((data as { value: string | null } | null)?.value ?? null, israelToday());
}

/** The five fields as one string; no season and an empty one are the same. */
function saidOf(raw: unknown): string {
  const s = parseSeason(raw ?? {}, israelToday());
  return JSON.stringify([s?.name ?? null, s?.zoomLink ?? null, s?.zoomFirstDate ?? null, s?.zoomTime ?? null, s?.zoomEveryDays ?? 14]);
}

export async function GET(request: Request) {
  const g = await onlineStaffGate(request, 'staff');
  if (g.denied) return g.denied;
  try {
    return NextResponse.json({ season: await readSeason(g.db) });
  } catch (error) {
    console.error('[academy/online/season] GET failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to load the season'), { status: 500 });
  }
}

export async function PUT(request: Request) {
  const g = await onlineStaffGate(request, 'staff');
  if (g.denied) return g.denied;
  const body = await request.json().catch(() => null);
  const v = validSeasonInput(body);
  if (!v.ok) return NextResponse.json({ error: 'Invalid season', code: 'bad_request', fields: v.fields }, { status: 400 });
  try {
    if (body.seen && typeof body.seen === 'object') {
      await changeSetting<unknown>(g.db, ACADEMY_ONLINE_SEASON_KEY, null, (now) => {
        const stands = saidOf(now);
        if (stands !== saidOf(body.seen) && stands !== saidOf(v.value)) throw new ChangedMeanwhile(parseSeason(now, israelToday()));
        return v.value;
      });
    } else {
      const { error } = await g.db.from('app_settings')
        .upsert({ key: ACADEMY_ONLINE_SEASON_KEY, value: JSON.stringify(v.value), updated_at: new Date().toISOString() }, { onConflict: 'key' });
      if (error) throw error;
    }
    return NextResponse.json({ season: parseSeason(JSON.stringify(v.value), israelToday()) });
  } catch (error) {
    if (error instanceof ChangedMeanwhile) {
      return NextResponse.json({ error: 'The season was changed meanwhile', code: 'season_changed', season: error.stands ?? null }, { status: 409 });
    }
    console.error('[academy/online/season] PUT failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to save the season'), { status: 500 });
  }
}

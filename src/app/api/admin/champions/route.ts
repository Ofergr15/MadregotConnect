import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireContentStaff } from '@/lib/auth/require-content-staff';
import { israelToday } from '@/lib/utils';
import { isCalendarDate } from '@/lib/academy/test-input';
import { gateChampions, postChampionCard, type ChampionsGate } from '@/lib/champions/approval';
import { raceKey } from '@/lib/result-approval/rule';
import { decideHeld, settleLater, tableMode } from '@/lib/result-approval/tables';
import { isMissing163, readResults, readSuggestions } from '@/lib/champions/server';
import { CHAMP_DISTANCES, type ChampDistance } from '@/lib/champions/table';

export const dynamic = 'force-dynamic';

/**
 * Staff side of אלופי המדרגות.
 * GET    → { results, suggestions }: what counts, and race-day runs that could.
 * POST   { athleteId, distance, seconds, raceName?, raceDate, activityId? } → an official
 *        result. Landing in the top 10 posts "X נכנס/ה למקום N" to the feed and the
 *        circles (a celebration, 3 days).
 * POST   { bulk: [...] } → many at once ("לאשר הכל"), quietly: no feed cards. An item with
 *        rejected:true is stored removed — a suggestion turned down stays down.
 * PATCH  { id, seconds?, distance?, raceName?, raceDate? } → the admin's edit.
 * DELETE ?id → off the table (soft).
 *
 * With `club_result_approval` (off) a result that would enter a top 10 waits. An admin who types it for somebody else has
 * approved it by that; a coach's entry, and anybody's own, waits for an admin, with no place and no card until then.
 */
export async function GET(request: Request) {
  const { denied, athleteId: me, isAdmin } = await requireContentStaff(request);
  if (denied) return denied;
  const db = createServerClient();
  const modeRead = isAdmin ? null : tableMode(db, 'champions');
  const read = await readResults(db);
  const { ready } = read;
  let rows = read.rows;
  if (modeRead) {
    // A result that waits, or was turned down, is for the admins. Staff keep their own and what they typed, so a typo can be corrected.
    const gate = await gateChampions(db, read, { readOnly: true, mode: modeRead });
    if (gate.mode === 'unknown') return NextResponse.json({ error: 'Results are not available right now', code: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
    if (gate.mode === 'on') rows = gate.all.filter((r) => !gate.held.has(raceKey(r.id)) || (!!me && (r.athleteId === me || gate.meta?.get(r.id)?.createdBy === me)));
  }
  const { data: used } = ready ? await db.from('race_results').select('activity_id').not('activity_id', 'is', null) : { data: [] };
  const taken = new Set(((used || []) as { activity_id: string }[]).map((r) => r.activity_id));
  const suggestions = await readSuggestions(db, taken).catch(() => []);
  return NextResponse.json({ ready, results: rows.sort((a, b) => b.raceDate.localeCompare(a.raceDate)), suggestions });
}

export async function POST(request: Request) {
  const { denied, athleteId: by, isAdmin } = await requireContentStaff(request);
  if (denied) return denied;
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (Array.isArray(b.bulk)) return bulk(b.bulk as Array<Record<string, unknown>>, by, isAdmin);
  const distance = b.distance as ChampDistance;
  const seconds = Number(b.seconds);
  const raceDate = String(b.raceDate || '');
  if (typeof b.athleteId !== 'string' || !CHAMP_DISTANCES.includes(distance) || !Number.isInteger(seconds) || seconds <= 0 || !validRaceDate(raceDate)) {
    return NextResponse.json({ error: 'bad result' }, { status: 400 });
  }
  const db = createServerClient();
  const { data, error } = await db.from('race_results').insert({
    athlete_id: b.athleteId, distance, seconds, race_date: raceDate,
    race_name: typeof b.raceName === 'string' && b.raceName.trim() ? b.raceName.trim().slice(0, 80) : null,
    activity_id: typeof b.activityId === 'string' ? b.activityId : null, created_by: by,
  }).select('id').single();
  if (error) return NextResponse.json({ error: isMissing163(error) ? 'migration 163' : 'save failed' }, { status: isMissing163(error) ? 409 : 500 });
  const id = (data as { id: string }).id;
  // Where it landed — and a card when it's the top 10. Held, or not known whether it is: no place and no card.
  const gate = await typedByStaff(db, [id], by, isAdmin);
  const { place, posted } = await postChampionCard(db, gate ? gate.rows : (await readResults(db)).rows, id);
  return NextResponse.json({ ok: true, id, place, posted });
}

export async function DELETE(request: Request) {
  const { denied } = await requireContentStaff(request);
  if (denied) return denied;
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id' }, { status: 400 });
  const { error } = await createServerClient().from('race_results').update({ deleted_at: new Date().toISOString() }).eq('id', id);
  return error ? NextResponse.json({ error: 'failed' }, { status: 500 }) : NextResponse.json({ ok: true });
}

type Db = ReturnType<typeof createServerClient>;

/** The table under the approval rule, with every result beside it. Null: the switch is off. */
async function gateNow(db: Db): Promise<ChampionsGate | null> {
  const mode = await tableMode(db, 'champions');
  if (mode === 'off') return null;
  return gateChampions(db, await readResults(db), { mode: Promise.resolve(mode) });
}

/** After results were typed: an admin's word about somebody else's is the approval, the rest is asked about. Returns the table as it is now. */
async function typedByStaff(db: Db, ids: string[], by: string | null, isAdmin: boolean): Promise<ChampionsGate | null> {
  if (!ids.length) return null;
  let gate = await gateNow(db);
  if (gate?.mode !== 'on') return gate;
  if (isAdmin) {
    let decided = false;
    for (const id of ids) {
      if (!gate.held.has(raceKey(id)) || gate.all.find((r) => r.id === id)?.athleteId === by) continue;
      decided = (await decideHeld(db, gate, raceKey(id), 'approve', by)) || decided;
    }
    if (decided) gate = await gateNow(db);
  }
  if (gate) settleLater(gate);
  return gate;
}

const valid = (x: Record<string, unknown>) =>
  typeof x.athleteId === 'string' && CHAMP_DISTANCES.includes(x.distance as ChampDistance)
  && Number.isInteger(Number(x.seconds)) && Number(x.seconds) > 0 && validRaceDate(x.raceDate);

async function bulk(items: Array<Record<string, unknown>>, by: string | null, isAdmin: boolean) {
  const db = createServerClient();
  const rows = items.filter(valid).slice(0, 500).map((x) => ({
    athlete_id: x.athleteId, distance: x.distance, seconds: Number(x.seconds), race_date: x.raceDate,
    race_name: typeof x.raceName === 'string' && x.raceName.trim() ? x.raceName.trim().slice(0, 80) : null,
    activity_id: typeof x.activityId === 'string' ? x.activityId : null, created_by: by,
    // "לא" on a suggestion: kept as a removed row, so that run never comes back as one.
    ...(x.rejected === true ? { deleted_at: new Date().toISOString() } : {}),
  }));
  if (!rows.length) return NextResponse.json({ error: 'nothing to add' }, { status: 400 });
  // One by one, so a run already in the table (the unique activity index) skips instead of failing the rest.
  let added = 0;
  const typed: string[] = [];
  const approvals = isAdmin && (await tableMode(db, 'champions')) === 'on';
  for (const row of rows) {
    const add = db.from('race_results').insert(row);
    const { data, error } = approvals ? await add.select('id').single() : await add;
    if (data) typed.push((data as { id: string }).id);
    if (!error) added++;
    else if (isMissing163(error)) return NextResponse.json({ error: 'migration 163' }, { status: 409 });
  }
  await typedByStaff(db, typed, by, approvals);
  return NextResponse.json({ ok: true, added });
}

export async function PATCH(request: Request) {
  const { denied, athleteId: by, isAdmin } = await requireContentStaff(request);
  if (denied) return denied;
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof b.id !== 'string') return NextResponse.json({ error: 'id' }, { status: 400 });
  const patch: Record<string, unknown> = {};
  if ('seconds' in b) { const n = Number(b.seconds); if (!Number.isInteger(n) || n <= 0) return NextResponse.json({ error: 'bad time' }, { status: 400 }); patch.seconds = n; }
  if ('distance' in b) { if (!CHAMP_DISTANCES.includes(b.distance as ChampDistance)) return NextResponse.json({ error: 'bad distance' }, { status: 400 }); patch.distance = b.distance; }
  if ('raceDate' in b) { if (!validRaceDate(b.raceDate)) return NextResponse.json({ error: 'bad date' }, { status: 400 }); patch.race_date = b.raceDate; }
  if ('raceName' in b) patch.race_name = typeof b.raceName === 'string' && b.raceName.trim() ? b.raceName.trim().slice(0, 80) : null;
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'nothing to change' }, { status: 400 });
  const db = createServerClient();
  // Read before the change: what stood there when the switch went on is approved at the time it had then.
  const before = 'seconds' in patch || 'distance' in patch ? await gateNow(db) : null;
  const { error } = await db.from('race_results').update(patch).eq('id', b.id).is('deleted_at', null);
  if (error) return NextResponse.json({ error: 'failed' }, { status: 500 });
  const was = before?.all.find((r) => r.id === b.id);
  if (was && ((patch.seconds ?? was.seconds) !== was.seconds || (patch.distance ?? was.distance) !== was.distance)) await typedByStaff(db, [was.id], by, isAdmin);
  return NextResponse.json({ ok: true });
}

/**
 * A race date: a real calendar day, not after today (Israel). "2026-02-30" used to pass the
 * shape check and fail in Postgres as a 500 ("save failed"); a future date put a result on
 * the board before the race was run (round 8 bug hunt).
 */
function validRaceDate(v: unknown, today = israelToday()): v is string {
  return typeof v === 'string' && isCalendarDate(v) && v <= today;
}

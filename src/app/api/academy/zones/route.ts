import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { loadDecisions, loadTestBasis, recordDecision } from '@/lib/academy/coach-tools-server';
import { activeAdjust, adjustInWeek, cleanAdjust, cleanZones, lapsedZones, ZONES_ACTION, type ActiveAdjust } from '@/lib/academy/coach-tools';
import { kindShift, type PaceAdjust } from '@/lib/academy/pace-kinds';
import { loadTrainees } from '@/lib/academy/book-server';
import { resolveThreshold } from '@/lib/academy/day-send';
import { ZONE_INTENSITY, zoneCentrePace } from '@/lib/academy/library';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * The trainee's pace zones as the coach sees them (Ofer, 2026-10-20, mockups/coach-baseline):
 * every zone of ZONE_INTENSITY with its SUGGESTED pace — from the approved test, else the
 * coach's baseline, else the band — and the coach's manual pace where one is set.
 *
 *   GET ?athleteId=          → { basis, thresholdSec, zones: [{ zone, suggested, set }], lapsed, update? }
 *   PUT { athleteId, zones } → { ok, zones, followsUpdate? }: the whole manual set (a zone left out = back to suggested)
 *
 * `update`, only while a pace update is in force: { changes, fromWeek, zones: { [zone]: sec } }, the pace each zone that is not set by
 * hand is run at with it. With `fromWeek` still ahead, `update.thisWeek` has the paces the updates before it give this week; a zone
 * that is not in either is at `suggested`. `suggested` stays the pace without it, as the apps know it (46.25 to 48 do not read `update`).
 *
 * A zone sent at the very pace GET gave for it was not edited: it is not a pace set by hand, which would go before the update. The
 * apps up to 48 send a zone that was opened and saved that way. Nothing else in the set either: no row is written.
 * `followsUpdate` names the zones that were left out this way and that the update moves, so the screen can say so.
 *
 * Stored as an academy_coach_decisions row (migration 141): kind 'pace', action 'zones',
 * changes { zones } in absolute sec/km, against the current basis's date. A new approved test is
 * a new basis, so the manual zones lapse with it and `lapsed` tells the coach once.
 *
 * A test or a pace set by hand that could not be read is an error, never "none": a save here writes the whole set, so
 * a screen that showed none would take the coach's paces away.
 *
 * WHO: `requireTraineeAccess` — the trainee's own coach or a manager; never the trainee.
 */
async function read(athleteId: string) {
  const db = createServerClient();
  const [basisMap, decided, trainees] = await Promise.all([
    loadTestBasis(db, [athleteId], { orThrow: true }),
    loadDecisions(db, [athleteId], { orThrow: true }),
    loadTrainees(db, [athleteId], { orThrow: true }),
  ]);
  const b = basisMap[athleteId];
  const priced = resolveThreshold(b?.thresholdSec, trainees[0]?.bandThresholdSec, b?.source);
  const basisDate = b?.testDate ?? null;
  const active = activeAdjust(decided.rows, basisDate);
  return { db, b, priced, basisDate, set: active.adjust.zones ?? {}, lapsed: lapsedZones(decided.rows, basisDate), stored: decided.stored, active, thisWeek: adjustInWeek(decided.rows, basisDate, planWeekStartOf(israelToday())) };
}

const suggestedPace = (thresholdSec: number | null, zone: string) => (thresholdSec ? zoneCentrePace(thresholdSec, zone) : null);

/** The pace update the coach approved against this basis, and what it makes of each zone. `fromWeek` may still be ahead. Null = none. */
function updateOf({ active: { adjust, last }, thisWeek }: { active: ActiveAdjust; thisWeek: PaceAdjust }, thresholdSec: number | null) {
  const changes = cleanAdjust(adjust), before = cleanAdjust(thisWeek);
  if (!last || !thresholdSec || !(Object.keys(changes).length || Object.keys(before).length)) return null;
  const paces = (by: PaceAdjust): Record<string, number> => Object.fromEntries(Object.keys(ZONE_INTENSITY).flatMap((zone) => {
    const pace = suggestedPace(thresholdSec, zone);
    const moved = pace && adjust.zones?.[zone] == null ? kindShift(pace, thresholdSec, by) : 0;
    return moved ? [[zone, pace! + moved] as const] : [];
  }));
  const ahead = !!last.weekStart && last.weekStart > planWeekStartOf(israelToday());
  return { changes, fromWeek: last.weekStart, zones: paces(changes), ...(ahead ? { thisWeek: paces(before) } : {}) };
}

export async function GET(request: Request) {
  const athleteId = new URL(request.url).searchParams.get('athleteId') || '';
  const { denied, caller } = await requireTraineeAccess(request, athleteId);
  if (denied) return denied;
  if (caller.athleteId === athleteId) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  try {
    const r = await read(athleteId);
    const thr = r.priced.sec, update = updateOf(r, thr);
    return NextResponse.json({
      basis: r.priced.basis,
      basisDate: r.basisDate,
      thresholdSec: thr,
      stored: r.stored,
      zones: Object.keys(ZONE_INTENSITY).map((zone) => ({
        zone,
        suggested: suggestedPace(thr, zone),
        set: r.set[zone] ?? null,
      })),
      lapsed: r.lapsed,
      ...(update ? { update } : {}),
    });
  } catch (err) {
    console.error('[academy/zones] read failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const body = (await request.json().catch(() => null)) as { athleteId?: unknown; zones?: unknown } | null;
  const athleteId = typeof body?.athleteId === 'string' ? body.athleteId : '';
  const { denied, caller } = await requireTraineeAccess(request, athleteId);
  if (denied) return denied;
  if (!athleteId || caller.athleteId === athleteId) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  try {
    const r = await read(athleteId);
    if (!r.priced.sec || !r.basisDate) return NextResponse.json({ error: 'No paces to set yet' }, { status: 409 });
    const sent = cleanZones(body?.zones);
    const zones = Object.fromEntries(Object.entries(sent)
      .filter(([zone, sec]) => r.set[zone] != null || sec !== suggestedPace(r.priced.sec, zone)));
    const update = updateOf(r, r.priced.sec);
    const follows = Object.keys(sent).filter((zone) => zones[zone] == null && (update?.zones[zone] ?? update?.thisWeek?.[zone]) != null);
    const answer = { ok: true, zones, ...(follows.length ? { followsUpdate: follows } : {}) };
    const same = Object.keys(zones).length === Object.keys(r.set).length && Object.entries(zones).every(([zone, sec]) => r.set[zone] === sec);
    if (same) return NextResponse.json(answer);
    const ok = await recordDecision(r.db, {
      athleteId,
      coachId: caller.athleteId ?? null,
      kind: 'pace',
      action: ZONES_ACTION,
      basisTestDate: r.basisDate,
      // From this plan week: sessions sent from now on carry the manual paces.
      weekStart: planWeekStartOf(israelToday()),
      changes: { zones },
    });
    if (!ok) return NextResponse.json({ error: 'Not set up' }, { status: 503 });
    return NextResponse.json(answer);
  } catch (err) {
    console.error('[academy/zones] save failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}

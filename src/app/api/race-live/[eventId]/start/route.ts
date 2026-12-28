import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { createRateLimiter } from '@/lib/academy/intake';
import { clockIn, parseZonedIso, validateRaceSettings } from '@/lib/race-live/settings';
import { isValenciaMarathon } from '@/lib/race-live/official-results';
import { RACE_TIME_ZONE, localDate } from '@/lib/race-live/official-manual';
import { audit } from '@/lib/race-live/official-manual-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * Race day, staff only (verified JWT): the gun time — race_live_config.race_start_at (migration 320), which opens
 * the official results window (race_start_at + 2:45 → + 7:45) and anchors the live board.
 *   GET → { eventId, eventDate, startAt, local: { israel, spain } }
 *   PUT { raceStartAt } — ISO-8601 WITH an offset. Its Madrid calendar date must be the event's date; when the race
 *       window (poll_from / poll_to, PUT …/settings, admin) is set, the new start must still fit it. Only
 *       race_start_at is written. Audited (migration 399).
 * Errors (stable `code`): bad_request 400, staff_required 403, not_found 404, not_valencia_marathon 409,
 * start_not_on_event_date 422, window_conflict 422, rate_limited 429, internal 500, unavailable 503 (320 not applied).
 */
const allow = createRateLimiter(20, 60_000);
const isMissingColumn = (e: { code?: string } | null) => e?.code === '42703' || e?.code === 'PGRST204';
const notApplied = () => NextResponse.json({ error: 'migration 320 not applied (race_live_config.race_start_at)', code: 'unavailable' }, { status: 503 });
const iso = (v: string | null | undefined) => (v ? new Date(v).toISOString() : null);

const view = (eventId: string, eventDate: string | null, startAt: string | null) => ({
  eventId,
  eventDate,
  startAt,
  local: { israel: clockIn(startAt, 'Asia/Jerusalem'), spain: clockIn(startAt, RACE_TIME_ZONE) },
});

async function loadEvent(eventId: string) {
  const db = createServerClient();
  const { data: ev, error } = await db.from('events').select('id, name, location, race_class, date').eq('id', eventId).maybeSingle();
  if (error) throw new Error(`events: ${error.message}`);
  return { db, ev: ev as { id: string; date: string | null; name?: string | null; location?: string | null; race_class?: string | null } | null };
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied } = await requireStaffCaller(request);
  if (denied) return denied;
  try {
    const { db, ev } = await loadEvent(eventId);
    if (!ev) return NextResponse.json({ error: 'event not found', code: 'not_found' }, { status: 404 });
    const { data, error } = await db.from('race_live_config').select('race_start_at').eq('event_id', eventId).maybeSingle();
    if (isMissingColumn(error)) return notApplied();
    if (error) throw new Error(`race_live_config: ${error.message}`);
    return NextResponse.json(view(eventId, ev.date ?? null, iso((data as { race_start_at?: string | null } | null)?.race_start_at)));
  } catch (error: unknown) {
    console.error('race start read failed', eventId, errorCode(error));
    return NextResponse.json(internalErrorBody('read failed'), { status: 500 });
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!allow(`start:${caller.athleteId ?? caller.email}`)) {
    return NextResponse.json({ error: 'too many requests, try again in a minute', code: 'rate_limited' }, { status: 429 });
  }
  const body = (await request.json().catch(() => null)) as { raceStartAt?: unknown } | null;
  const startAt = parseZonedIso(body?.raceStartAt);
  if (!startAt) return NextResponse.json({ error: 'raceStartAt: ISO-8601 with an offset required', code: 'bad_request' }, { status: 400 });
  try {
    const { db, ev } = await loadEvent(eventId);
    if (!ev) return NextResponse.json({ error: 'event not found', code: 'not_found' }, { status: 404 });
    if (!isValenciaMarathon(ev)) return NextResponse.json({ error: 'the gun is set here for the Valencia marathon event only', code: 'not_valencia_marathon' }, { status: 409 });
    if (!ev.date || localDate(startAt, RACE_TIME_ZONE) !== ev.date) {
      return NextResponse.json({ error: `the start must be on the event's date in Valencia time (${ev.date ?? 'no date'})`, code: 'start_not_on_event_date', eventDate: ev.date ?? null }, { status: 422 });
    }
    const { data: cur, error: curErr } = await db.from('race_live_config').select('race_start_at, poll_from, poll_to').eq('event_id', eventId).maybeSingle();
    if (isMissingColumn(curErr)) return notApplied();
    if (curErr) throw new Error(`race_live_config: ${curErr.message}`);
    const c = (cur ?? null) as { race_start_at?: string | null; poll_from?: string | null; poll_to?: string | null } | null;
    // The admin's race window, when set, must still hold the new gun (the same rule PUT …/settings enforces).
    if (c?.poll_from && c?.poll_to) {
      const invalid = validateRaceSettings({ startAt, pollFrom: iso(c.poll_from), pollTo: iso(c.poll_to) }, ev.date);
      if (invalid) return NextResponse.json({ error: 'the race window (set by an admin) does not fit this start', code: 'window_conflict', reason: invalid.error }, { status: 422 });
    }
    const previous = iso(c?.race_start_at);
    if (previous !== startAt) {
      const { error } = await db.from('race_live_config').upsert({ event_id: eventId, race_start_at: startAt, updated_at: new Date().toISOString() }, { onConflict: 'event_id' });
      if (isMissingColumn(error)) return notApplied();
      // 23514 = migration 320's CHECK (poll_to ≥ start + 6:30) — the window, not a server fault.
      if (error?.code === '23514') return NextResponse.json({ error: 'the race window (set by an admin) does not fit this start', code: 'window_conflict', reason: 'poll-to-too-soon' }, { status: 422 });
      if (error) throw new Error(`race_live_config: ${error.message}`);
      await audit(db, { event_id: eventId, kind: 'start', start_at: startAt, previous_start_at: previous, changed_by: caller.athleteId });
    }
    return NextResponse.json({ ok: true, changed: previous !== startAt, ...view(eventId, ev.date, startAt) });
  } catch (error: unknown) {
    console.error('race start save failed', eventId, errorCode(error));
    return NextResponse.json(internalErrorBody('save failed'), { status: 500 });
  }
}

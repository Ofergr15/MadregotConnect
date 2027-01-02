import { EXISTING_SOURCE } from '@/lib/academy/funnel';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { mayCoach } from '@/lib/academy/pairing-server';
import { followPack, packOfAnother } from '@/lib/academy/pack-coach';
import { keptOutOf, ONLINE_NO_PACK } from '@/lib/academy/injured-band';
import { apiError } from '@/lib/api-error';
import { COACH_ID } from '@/lib/constants';
import { isCoachingType, setupMissing } from '@/lib/academy/trainee-setup';
import { setupTrack } from '@/lib/academy/setup-track';
import { israelToday } from '@/lib/utils';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import {
  BASELINE_DISTANCES, BASELINE_PROTOCOL, baselineNotes, baselineTestRow, isBaselineDistance, parseBaselineNotes,
  readSheetResults, suggestFromSheet, thresholdFromRace, validResult, type BaselineSource,
} from '@/lib/academy/coach-baseline';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/trainee-setup?athleteId=  — the coach's "טופס התאמה": the coaching type,
 *     the band (and the bands to pick from), the trainee's funnel card (whose characterization
 *     holds goal and days), and what is still missing.
 * PUT { athleteId, coachingType?, bandId?, baseline? } — the trainee's own coach or a manager;
 *     never the trainee (these are the coach's calls — Ofer, 2026-10-19). `baseline`
 *     { distance, km?, sec, origin } is the pace baseline instead of a test (coach-baseline.ts):
 *     one `academy_tests` row per trainee, protocol 'coach_baseline', written as its 30-minute
 *     equivalent; `baseline: null` removes it.
 *     `fromBandId` (id or null), only with `bandId` alone: the level the coach was shown. Somebody changed it since, or the
 *     trainee is no longer in the academy: 409 `level_changed` / `not_in_academy`, and nothing is written. It may be a level that is
 *     no longer active; `bandId` may not (400 `level_inactive`), so out of such a level there is no way back. The page of the
 *     people by level sends it, for a move and for its undo (app switch `academy_level_people`). Nobody is notified.
 */
async function gate(request: Request, athleteId: string) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller: null, callerId: null, viewing: false };
  const refused = () => ({ denied: NextResponse.json({ error: 'Not allowed' }, { status: 403 }), caller: null, callerId: null, viewing: false });
  if (!athleteId || caller.athleteId === athleteId) return refused();
  // mayCoach throws when the pairing could not be read: said as our own error, not a bare 500.
  const mine = await mayCoach(caller, athleteId).catch((err: unknown) => { console.error('[academy/trainee-setup] pairing not read:', errorCode(err)); return null; });
  if (mine === null) return { denied: apiError(503, 'Could not read whose trainee this is. Nothing was changed.'), caller: null, callerId: null, viewing: false };
  if (!mine) return refused();
  return { denied: null as null, caller, callerId: caller.athleteId ?? null, viewing: !!caller.viewingAsBy };
}

/**
 * The coach's pace baseline: one row per trainee, today's date, approved on arrival like any
 * staff entry. Null clears it. A response only on a bad request or a failure.
 *
 * Checked, then stored, and only then does the one before it go: a refused or failed save leaves
 * the trainee's paces standing on the baseline they had. Today's own row is replaced in place
 * (the table holds one per trainee, day and protocol). Between the two writes, or if the second
 * one fails, an older row is still there: every reader takes the newest day, which is the new one.
 */
async function saveBaseline(db: ReturnType<typeof createServerClient>, athleteId: string, raw: unknown, authorId: string | null): Promise<NextResponse | null> {
  if (raw === null) {
    const { error } = await db.from('academy_tests').delete().eq('athlete_id', athleteId).eq('protocol', BASELINE_PROTOCOL);
    if (!error) return null;
    console.error('[academy/trainee-setup] baseline clear failed:', errorCode(error));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
  const v = raw as { distance?: unknown; km?: unknown; sec?: unknown; origin?: unknown } | null;
  const distance = isBaselineDistance(v?.distance) ? v!.distance : 'other';
  const km = distance === 'other' ? Number(v?.km) : BASELINE_DISTANCES[distance].km;
  const sec = Math.round(Number(v?.sec));
  if (!validResult(km, sec) || !thresholdFromRace(km, sec)) return NextResponse.json({ error: 'bad baseline' }, { status: 400 });
  const origin: BaselineSource['origin'] = v?.origin === 'sheet' || v?.origin === 'race' ? v.origin : 'estimate';
  const row = baselineTestRow(km, sec)!;
  const today = israelToday();
  const { error } = await db.from('academy_tests').upsert({
    athlete_id: athleteId,
    test_date: today,
    protocol: BASELINE_PROTOCOL,
    ...row,
    notes: baselineNotes({ distance, km, sec, origin }),
    author_id: authorId,
    status: 'approved',
    approved_by: authorId,
    approved_at: new Date().toISOString(),
    excluded_reason: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'athlete_id,test_date,protocol' });
  if (error) {
    console.error('[academy/trainee-setup] baseline save failed:', errorCode(error));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
  const old = await db.from('academy_tests').delete().eq('athlete_id', athleteId).eq('protocol', BASELINE_PROTOCOL).neq('test_date', today);
  if (old.error) console.error('[academy/trainee-setup] older baseline not removed, the new one is in force:', errorCode(old.error));
  return null;
}

/**
 * A part of the form that was not read is an error, not an empty field (R119-07): the coach would be told that the
 * goal, the days or the test are still missing. A table that is not there yet has nothing in it, as before.
 */
function notRead(...errors: unknown[]): Response | null {
  const error = errors.find((e) => e && !isSchemaMissing(e));
  if (!error) return null;
  console.error('[academy/trainee-setup] form not read:', (error as { code?: string }).code);
  return apiError(503, 'Could not read the form. Nothing was changed.');
}

/** The level, only while it is still the one that was shown: the check and the write are one statement. */
async function moveLevel(db: ReturnType<typeof createServerClient>, caller: VerifiedCaller, athleteId: string, from: string | null, to: string | null): Promise<NextResponse> {
  const failed = (step: string, error: unknown) => {
    console.error(`[academy/trainee-setup] level ${step} failed:`, errorCode(error));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  };
  const write = db.from('athletes').update({ academy_band_id: to }).eq('id', athleteId).eq('coach_id', COACH_ID).eq('is_academy', true);
  const { data, error } = await (from === null ? write.is('academy_band_id', null) : write.eq('academy_band_id', from)).select('id');
  if (error) return failed('save', error);
  if (data?.length) {
    const coach = from === to ? undefined : (await followPack(db, caller, to, [{ id: athleteId }])).get(athleteId);
    return NextResponse.json({ ok: true, bandId: to, ...(coach ? { coach } : {}) });
  }
  const now = await db.from('athletes').select('is_academy, academy_band_id').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (now.error) return failed('re-read', now.error);
  const row = now.data as { is_academy: boolean | null; academy_band_id: string | null } | null;
  if (!row?.is_academy) return NextResponse.json({ error: 'Not in the academy', code: 'not_in_academy' }, { status: 409 });
  // The same press twice (the first answer was lost): it is where it was asked to be.
  if ((row.academy_band_id ?? null) === to) return NextResponse.json({ ok: true, bandId: to });
  return NextResponse.json({ error: 'The level was changed since', code: 'level_changed', bandId: row.academy_band_id ?? null }, { status: 409 });
}

export async function GET(request: Request) {
  const athleteId = new URL(request.url).searchParams.get('athleteId') || '';
  const g = await gate(request, athleteId);
  if (g.denied) return g.denied;
  const db = createServerClient();
  const [{ data: a, error: aErr }, { data: bands, error: bandsErr }, { data: card, error: cardErr }, { data: tests, error: testsErr }] = await Promise.all([
    db.from('athletes').select('id, name, academy_intake, academy_band_id').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle(),
    db.from('academy_bands').select('id, name, active, pace_profile').eq('active', true).order('band_number'),
    db.from('academy_candidates').select('id').eq('athlete_id', athleteId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('academy_tests').select('test_date, protocol, status, excluded_reason, duration_sec, distance_m, notes').eq('athlete_id', athleteId).order('test_date', { ascending: false }).limit(20),
  ]);
  // Before the card below is created: an unread one is not a missing one.
  const unread = notRead(aErr, bandsErr, cardErr, testsErr);
  if (unread) return unread;
  if (!a) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const row = a as { name: string | null; academy_intake: Record<string, unknown> | null; academy_band_id: string | null };
  let candidateId = (card as { id: string } | null)?.id ?? null;
  // A trainee who joined before the candidate funnel has no card, and the characterization
  // (goal, days, km, limits) is keyed on one — so the coach's form could not save it ("אין
  // למתאמן כרטיס במשפך", academy E2E F4). Give them the same 'existing' card the trainee's own
  // form (characterization/self) and the manager's add (manage-server) already create.
  // An admin viewing as the coach only reads: no card is made.
  if (!candidateId && !g.viewing) {
    const ins = await db.from('academy_candidates')
      .insert({ name: row.name || '—', source: EXISTING_SOURCE, athlete_id: athleteId, accepted_at: new Date().toISOString() })
      .select('id').single();
    if (!ins.error) candidateId = (ins.data as { id: string }).id;
    else {
      // Two opens at once: the other one's insert won the unique (athlete_id) index — use its card.
      const { data: again, error: againErr } = await db.from('academy_candidates').select('id').eq('athlete_id', athleteId).limit(1).maybeSingle();
      const againUnread = notRead(againErr);
      if (againUnread) return againUnread;
      candidateId = (again as { id: string } | null)?.id ?? null;
      if (!candidateId) console.warn('[academy/trainee-setup] existing card not created:', errorCode(ins.error));
    }
  }
  let goalType: string | null = null;
  let availableDays: number[] = [];
  if (candidateId) {
    const { data: c, error: cErr } = await db.from('academy_characterizations').select('goal_type, available_days').eq('candidate_id', candidateId).maybeSingle();
    const goalUnread = notRead(cErr);
    if (goalUnread) return goalUnread;
    const ch = c as { goal_type?: string | null; available_days?: number[] | null } | null;
    goalType = ch?.goal_type ?? null;
    availableDays = Array.isArray(ch?.available_days) ? ch!.available_days! : [];
  }
  const coachingType = typeof row.academy_intake?.focus === 'string' ? (row.academy_intake.focus as string) : null;
  const intake = row.academy_intake || {};
  type TestLite = { test_date: string; protocol: string | null; status: string | null; excluded_reason: string | null; duration_sec: number; distance_m: number; notes: string | null };
  const rows = ((tests || []) as TestLite[]).filter((t) => !t.excluded_reason && (t.status ?? 'approved') === 'approved');
  const tested = rows.some((t) => (t.protocol ?? '30min') === '30min');
  const baseRow = rows.find((t) => t.protocol === BASELINE_PROTOCOL);
  const baseline = baseRow ? {
    date: String(baseRow.test_date).slice(0, 10),
    thresholdSec: Math.round(Number(baseRow.duration_sec) / (Number(baseRow.distance_m) / 1000)),
    source: parseBaselineNotes(baseRow.notes),
  } : null;
  const sheetResults = readSheetResults(intake);
  const track = await setupTrack(db, g.caller, athleteId);
  return NextResponse.json({
    name: row.name,
    coachingType,
    // Beside the form's answer, the track the staff chose (`academy_track_from_form`; absent while off).
    ...(track ? { track } : {}),
    bandId: row.academy_band_id,
    bands: ((bands || []) as Array<{ id: string; name: string; pace_profile?: { description?: unknown } | null }>).map((b) => ({
      id: b.id, name: b.name,
      description: typeof b.pace_profile?.description === 'string' ? b.pace_profile.description : null,
    })),
    // The pace basis: an approved 30-minute test makes the baseline unnecessary (and wins over it).
    tested,
    baseline,
    sheetResults,
    suggestion: suggestFromSheet(sheetResults),
    candidateId,
    // What the trainee answered in their form, for the coach to read first.
    fromTrainee: {
      medicalHistory: typeof intake.medicalHistory === 'string' ? intake.medicalHistory : null,
      medicalDetails: typeof intake.medicalDetails === 'string' ? intake.medicalDetails : null,
    },
    missing: setupMissing({ coachingType, bandId: row.academy_band_id, goalType, availableDays, hasPaceBasis: tested || !!baseline }),
  });
}

export async function PUT(request: Request) {
  const b = (await request.json().catch(() => null)) as { athleteId?: unknown; coachingType?: unknown; bandId?: unknown; baseline?: unknown } | null;
  const athleteId = typeof b?.athleteId === 'string' ? b.athleteId : '';
  const g = await gate(request, athleteId);
  if (g.denied) return g.denied;
  const db = createServerClient();
  const patch: Record<string, unknown> = {};
  const shown = b && 'fromBandId' in b ? { level: b.fromBandId as unknown } : null;
  if (shown && ((shown.level !== null && !(typeof shown.level === 'string' && shown.level)) || !('bandId' in b!) || 'coachingType' in b! || 'baseline' in b!)) {
    return NextResponse.json({ error: 'fromBandId is a level or null, with bandId alone', code: 'bad_request' }, { status: 400 });
  }
  if (b && 'coachingType' in b) {
    if (b.coachingType !== null && !isCoachingType(b.coachingType)) return NextResponse.json({ error: 'bad coaching type' }, { status: 400 });
    // Into the same answers the form writes, so every screen that shows "מה מדבר אליו" agrees.
    const { data: a, error: readError } = await db.from('athletes').select('academy_intake').eq('id', athleteId).maybeSingle();
    // Written back whole below: unread answers would be replaced by the coaching type alone.
    if (readError) {
      console.error('[academy/trainee-setup] answers read failed:', errorCode(readError));
      return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
    }
    const intake = { ...((a as { academy_intake?: Record<string, unknown> | null } | null)?.academy_intake || {}) };
    if (b.coachingType === null) delete intake.focus; else intake.focus = b.coachingType;
    patch.academy_intake = intake;
  }
  if (b && 'bandId' in b) {
    if (b.bandId !== null) {
      if (typeof b.bandId !== 'string') return NextResponse.json({ error: 'bad band' }, { status: 400 });
      const { data: band, error: bandError } = await db.from('academy_bands').select('id, active').eq('id', b.bandId).maybeSingle();
      // `level_inactive` is an answer about the level, so a read that failed is not said as one.
      if (bandError && shown) {
        console.error('[academy/trainee-setup] level read failed:', errorCode(bandError));
        return NextResponse.json({ error: 'Failed to save' }, { status: 503 });
      }
      if (!band || (band as { active?: boolean }).active === false) return NextResponse.json({ error: 'No such band', ...(shown ? { code: 'level_inactive' } : {}) }, { status: 400 });
    }
    const kept = await keptOutOf(db, b.bandId as string | null, [athleteId]).catch((err: unknown) => {
      console.error('[academy/trainee-setup] track read failed:', errorCode(err));
      return null;
    });
    if (!kept) return NextResponse.json({ error: 'Failed to save' }, { status: 503 });
    if (kept.size) return NextResponse.json({ error: 'A trainee of ONLINE is in no pack: they move to TEAMS first', code: ONLINE_NO_PACK }, { status: 409 });
    if (b.bandId !== shown?.level && await packOfAnother(db, g.caller, b.bandId as string | null)) return NextResponse.json({ error: 'This pack is another coach’s', code: 'pack_not_yours' }, { status: 403 });
    patch.academy_band_id = b.bandId;
  }
  if (b && 'baseline' in b) {
    const res = await saveBaseline(db, athleteId, b.baseline, g.callerId);
    if (res) return res;
  }
  if (!Object.keys(patch).length) return NextResponse.json({ ok: true });
  if (shown) return moveLevel(db, g.caller, athleteId, shown.level as string | null, b!.bandId as string | null);
  const { error } = await db.from('athletes').update(patch).eq('id', athleteId).eq('coach_id', COACH_ID);
  if (error) {
    console.error('[academy/trainee-setup] save failed:', errorCode(error));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
  if (typeof patch.academy_band_id === 'string') await followPack(db, g.caller, patch.academy_band_id, [{ id: athleteId }]);
  return NextResponse.json({ ok: true });
}

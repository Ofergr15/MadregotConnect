import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { isMissingColumn, isMissingTable, withoutColumns } from '@/lib/supabase/schema-drift';
import { readAllRows } from '@/lib/supabase/paginate';
import { israelToday } from '@/lib/utils';
import { settleInvitationForTest } from '@/lib/academy/settle-invitation-server';
import { scheduleReprice } from '@/lib/academy/reprice-server';
import { MAX_PAST, checkTestInput, readAvgHr } from '@/lib/academy/test-input';
import {
  buildRegistry,
  buildTrend,
  paceLooksImplausible,
  thresholdPaceSec,
  type RegistryAthlete,
  type RegistrySummary,
  type TestRow,
} from '@/lib/academy/tests';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { coachIdsByTrainee, coachIdsOf, coachesTrainee } from '@/lib/academy/trainee-coaches';
import { isRosterTrainee } from '@/lib/academy/report';
import { notifyTestApproved, notifyTestRejected, notifyTestSubmitted, testPrices } from '@/lib/academy/loop-notify';
import { changeMessagesOn } from '@/lib/notifications/change-messages';
import { contentKey } from '@/lib/notifications/told';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * The academy's test registry and improvement trend.
 *
 *   GET  /api/academy/tests?protocol=30min              → the registry (who is overdue)
 *   GET  /api/academy/tests?protocol=30min&athleteId=x  → that athlete's trend
 *   POST /api/academy/tests                             → record a result
 *
 * STAFF ONLY on the registry, and scoped like every other academy staff route: a manager
 * sees the roster, a coach sees their own trainees. An athlete may read their OWN trend —
 * it is their improvement graph, and the mockup shows it to them ("השיפור שלך").
 *
 * `protocol` is required and never defaulted across reads for the reason
 * `lib/academy/tests.ts` opens with: a 2000m and a 30-minute effort produce different
 * paces at identical fitness, so mixing them draws a graph in which switching protocol
 * looks like a breakthrough.
 */

const DEFAULT_PROTOCOL = '30min';

/** The row shape, mapped once so the pure lib never sees snake_case. */
const TEST_COLUMNS =
  'id, athlete_id, test_date, protocol, duration_sec, distance_m, avg_hr, activity_id, excluded_reason, notes';

/**
 * The same row plus migration 108's approval columns.
 *
 * Two lists rather than one because 108 is pasted in by hand like every migration here, so
 * there is a window where this code is deployed and the columns are not there. Selecting
 * them then fails the whole read with 42703 — an empty graph, not a degraded one — so the
 * read falls back to `TEST_COLUMNS` and treats everything as approved, which is exactly
 * what every row in the table is before 108 runs.
 */
const TEST_COLUMNS_WITH_STATUS = `${TEST_COLUMNS}, status, submitted_by, submitted_at`;

/** A test as stored: the pure row, plus whether it is allowed to count yet. */
type StoredTest = TestRow & {
  status: 'approved' | 'pending';
  submittedBy: string | null;
  submittedAt: string | null;
  /** The watch run it was read from ("מהשעון"), or null when it was typed. */
  activityId: string | null;
};

/** One academy_tests row; the 108 columns are absent on the pre-108 fallback read. */
interface TestDbRow {
  id: string;
  athlete_id: string;
  test_date: string;
  protocol: string | null;
  duration_sec: number | string;
  distance_m: number | string;
  avg_hr: number | string | null;
  excluded_reason?: string | null;
  activity_id?: string | number | null;
  status?: string | null;
  submitted_by?: string | null;
  submitted_at?: string | null;
}

/** The roster read: academy athletes with their band's number embedded. */
interface RosterDbRow {
  id: string;
  name: string | null;
  is_academy: boolean | null;
  approved: boolean | null;
  status: string | null;
  academy_coach_id: string | null;
  academy_band_id: string | null;
  academy_bands: { band_number: number | null } | null;
}

function toStoredTest(row: TestDbRow): StoredTest {
  return {
    ...toTestRow(row),
    // Absent column, absent value, or a value this code does not know: approved. A row
    // whose status cannot be read is one of the club's own historical tests, and the
    // failure mode of guessing 'pending' is erasing the entire trend.
    status: row.status === 'pending' ? 'pending' : 'approved',
    submittedBy: row.submitted_by ?? null,
    submittedAt: row.submitted_at ?? null,
    activityId: row.activity_id ? String(row.activity_id) : null,
  };
}

function toTestRow(row: TestDbRow): TestRow {
  return {
    id: String(row.id),
    athleteId: String(row.athlete_id),
    date: String(row.test_date).slice(0, 10),
    protocol: String(row.protocol || DEFAULT_PROTOCOL),
    durationSec: Number(row.duration_sec),
    distanceM: Number(row.distance_m),
    avgHr: row.avg_hr == null ? null : Number(row.avg_hr),
    excludedReason: row.excluded_reason ?? null,
  };
}

/**
 * The academy roster this caller may see, with the band each athlete trains in.
 *
 * `academy_bands` is joined rather than counted here because the per-band rollup is the
 * manager's actual question — "does the method work, and does it work the same at every
 * level" — and a rollup keyed on a UUID answers nobody.
 *
 * `everyone` keeps people who were removed or are not approved yet: for opening one person's
 * tests and for deciding on a result already sent. The list is the trainees of now.
 */
async function roster(supabase: ReturnType<typeof createServerClient>, callerAthleteId: string | null, isManager: boolean, everyone: boolean) {
  const { data, error } = await supabase
    .from('athletes')
    .select('id, name, is_academy, approved, status, academy_coach_id, academy_band_id, academy_bands(band_number)')
    .eq('coach_id', COACH_ID);
  if (error) return { error };
  // The embedded band is many-to-one, so one object at runtime (the inferred type says array).
  const academyRows = ((data || []) as unknown as RosterDbRow[]).filter((a) => (everyone ? a.is_academy : isRosterTrainee(a)));
  const coachMap = isManager ? null : await coachIdsByTrainee(supabase, undefined, academyRows, { orThrow: true });
  const athletes: RegistryAthlete[] = academyRows
    .filter((a) => !coachMap || coachesTrainee(coachMap, a.id, callerAthleteId))
    .map((a) => ({
      id: a.id,
      name: a.name || a.id,
      bandNumber: a.academy_bands?.band_number ?? null,
    }));
  return { athletes };
}

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const url = new URL(request.url);
    const protocol = url.searchParams.get('protocol') || DEFAULT_PROTOCOL;
    const athleteId = url.searchParams.get('athleteId');
    // `?scope=coach` narrows a manager in their coach view to their own trainees (launch N19).
    const isManager = isAcademyManager(caller) && url.searchParams.get('scope') !== 'coach';
    const isStaff = caller.isSuperUser || caller.isStaff;

    // An athlete asking for their own graph is the trainee-facing case and is allowed.
    // Anyone asking about somebody ELSE must be staff, and a coach only about their own.
    const ownGraph = !!athleteId && athleteId === caller.athleteId;
    if (!ownGraph && !isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const supabase = createServerClient();

    let ids: string[];
    let athletes: RegistryAthlete[] = [];
    if (ownGraph) {
      ids = [athleteId!];
    } else {
      const result = await roster(supabase, caller.athleteId, isManager, !!athleteId);
      if (result.error) return NextResponse.json({ error: 'Failed to read the roster' }, { status: 500 });
      athletes = result.athletes!;
      if (athleteId) {
        // A coach may not read a trainee who is not theirs, and must not learn from the
        // response whether that trainee exists.
        if (!athletes.some(a => a.id === athleteId)) {
          return NextResponse.json({ error: 'Not found' }, { status: 404 });
        }
        ids = [athleteId];
      } else {
        ids = athletes.map(a => a.id);
      }
    }

    if (ids.length === 0) {
      return NextResponse.json({ protocol, rows: [], summary: emptySummary(), byBand: [], pending: [] });
    }

    // Migration 108's columns first, falling back to the pre-108 shape. See
    // `TEST_COLUMNS_WITH_STATUS`.
    // Typed loosely on purpose: the two selects return different shapes, and the whole
    // point of the fallback is that the second one is the first minus three columns.
    let data: TestDbRow[] | null = null;
    let error: unknown = null;
    ({ data, error } = await readAllRows<TestDbRow>((from, to) => supabase
      .from('academy_tests')
      .select(TEST_COLUMNS_WITH_STATUS)
      .in('athlete_id', ids)
      .eq('protocol', protocol)
      .order('test_date', { ascending: true }).order('id').range(from, to)));
    if (error && isMissingColumn(error)) {
      ({ data, error } = await readAllRows<TestDbRow>((from, to) => supabase
        .from('academy_tests')
        .select(TEST_COLUMNS)
        .in('athlete_id', ids)
        .eq('protocol', protocol)
        .order('test_date', { ascending: true }).order('id').range(from, to)));
    }

    if (error) {
      // Migration 105 is applied by hand and may not be in yet. An empty registry that
      // SAYS it is not set up is a truthful screen; a 500 reads like a bug in the code.
      if (isMissingTable(error)) {
        return NextResponse.json({
          protocol,
          tableMissing: true,
          pending: [],
          ...(athleteId ? { trend: buildTrend([], protocol) } : { rows: [], summary: emptySummary(), byBand: [] }),
        });
      }
      return NextResponse.json({ error: 'Failed to read the tests' }, { status: 500 });
    }

    const stored = (data || []).map(toStoredTest);

    // ── Pending counts toward nothing ──────────────────────────────────────────
    //
    // A submission the coach has not approved must not reach the threshold, the trend, or
    // the staleness clock — that is the whole promise of the approval step. Filtered here
    // rather than inside `lib/academy/tests.ts`, which stays a pure function of the tests
    // it is handed: "which rows are allowed to count" is an authorisation question, and
    // the lib has no business knowing the answer.
    //
    // It also means an unapproved submission leaves the athlete showing as overdue, which
    // is correct and deliberate: until somebody checks the number, the plan really is
    // running on the old threshold.
    const tests = stored.filter(t => t.status === 'approved');
    const pending = stored
      .filter(t => t.status === 'pending')
      .map(t => ({
        testId: t.id,
        athleteId: t.athleteId,
        name: athletes.find(a => a.id === t.athleteId)?.name ?? null,
        date: t.date,
        protocol: t.protocol,
        durationSec: t.durationSec,
        distanceM: t.distanceM,
        avgHr: t.avgHr ?? null,
        paceSec: thresholdPaceSec(t),
        submittedAt: t.submittedAt,
        source: t.activityId ? 'watch' : 'typed',
        // Flags a submission the coach should look at twice before it prices a plan.
        implausible: paceLooksImplausible(thresholdPaceSec(t)),
      }))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

    if (athleteId) {
      return NextResponse.json({ protocol, athleteId, trend: buildTrend(tests, protocol), pending });
    }

    return NextResponse.json({
      protocol,
      ...buildRegistry({ athletes, tests, protocol, today: israelToday() }),
      pending,
      scope: isManager ? 'academy' : 'coach',
    });
  } catch (err: unknown) {
    console.error('GET /api/academy/tests error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/**
 * Every key of `RegistrySummary`, and typed as one so it cannot drift.
 *
 * It already did: `noDelta` was added to the summary and this literal kept returning four
 * keys, so an empty roster would have rendered a KPI the screen expects as `undefined`.
 * The annotation is the whole fix — an untyped object literal here is invisible to tsc.
 */
function emptySummary(): RegistrySummary {
  return { improved: 0, same: 0, regressed: 0, noDelta: 0, overdue: 0, neverTested: 0 };
}

/**
 * Record a test.
 *
 * Staff entry is immediate. An academy trainee may submit their OWN test, and it waits as
 * `status='pending'` until staff approve it — the shape `benchmark_results` already uses,
 * for the reason migration 108's header gives: this number prices every workout in that
 * athlete's plan, so "the runner types it" must not mean "the runner sets their own paces".
 *
 * Three things make the self-submission safe, and all three are enforced here rather than
 * in the client:
 *
 *   · The `athleteId` in the body is IGNORED for a non-staff caller. It is not validated
 *     against the session and then used — it is replaced by the session's own athlete, so
 *     there is no version of this request that writes to somebody else's history.
 *   · A submission cannot overwrite an APPROVED test. The upsert's whole purpose is that
 *     re-recording a day is a correction, which is right for a coach and wrong here: it
 *     would let a trainee replace the coach's measured number with their own and flip it
 *     back to pending. Same day, already approved → 409, and the screen says to talk to
 *     their coach.
 *   · `excludedReason` is staff-only. Throwing a test out of the trend is a coaching
 *     judgement; accepting it from the athlete would let anyone delete their own bad day.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const isStaff = caller.isSuperUser || caller.isStaff;

    const body = await request.json().catch(() => ({}));
    // Self-submission: the session decides who this is for, never the request body.
    const requestedId = String(body.athleteId || '');
    const athleteId = isStaff ? requestedId : String(caller.athleteId || '');
    if (!isStaff && requestedId && requestedId !== athleteId) {
      return NextResponse.json({ error: 'You can only submit your own test' }, { status: 403 });
    }
    const date = String(body.date || '');
    const protocol = String(body.protocol || DEFAULT_PROTOCOL);
    const durationSec = Number(body.durationSec);
    const distanceM = Number(body.distanceM);
    const avgHr = readAvgHr(body.avgHr);

    if (!athleteId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json({ error: 'athleteId and date=YYYY-MM-DD are required' }, { status: 400 });
    }
    // Both, always: the threshold is duration/distance for every protocol, so a row
    // missing either one is a test whose whole purpose cannot be computed.
    if (!(durationSec > 0) || !(distanceM > 0)) {
      return NextResponse.json({ error: 'durationSec and distanceM must both be positive' }, { status: 400 });
    }
    // A real day, not after today, a known protocol, an HR the table's check allows, and from a
    // trainee a pace a runner runs (lib/academy/test-input.ts) — a 400 naming the field, never
    // the database's 500.
    const today = israelToday();
    const checked = checkTestInput({ date, protocol, durationSec, distanceM, avgHr }, today, { staff: isStaff });
    if (!checked.ok) return NextResponse.json({ error: checked.error, field: checked.field }, { status: 400 });

    const supabase = createServerClient();

    // A coach may only record for their own trainees; the manager for anyone in the academy.
    const isManager = isAcademyManager(caller);
    // A coach who also trains in the academy, entering their OWN test, is a trainee here: the
    // number prices their own plan, so it waits for another coach like anybody's. Only the
    // manager's own entry is final.
    const approves = isStaff && (athleteId !== caller.athleteId || isManager);
    const { data: target, error: targetError } = await supabase
      .from('athletes')
      .select('id, is_academy, academy_coach_id')
      .eq('id', athleteId)
      .eq('coach_id', COACH_ID)
      .maybeSingle();
    if (targetError) throw targetError;
    if (!target?.is_academy) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    // A coach is confined to their own trainees. A trainee submitting for themselves is
    // neither — their `academy_coach_id` points at their coach, not at them, so the coach
    // check would reject the one person who is unambiguously entitled to this row.
    if (approves && !isManager
      && !(await coachIdsOf(supabase, target.id, target.academy_coach_id ?? null, { orThrow: true, unless: caller.athleteId })).includes(caller.athleteId ?? '')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    // Already measured for that day? A trainee may correct their own pending submission and
    // nothing else. See the header.
    if (!approves) {
      let existing = await supabase
        .from('academy_tests')
        .select('id, status')
        .eq('athlete_id', athleteId).eq('test_date', date).eq('protocol', protocol)
        .maybeSingle();
      if (existing.error && isMissingColumn(existing.error)) {
        // Pre-108 there is no status column and therefore no pending row anywhere, so any
        // row that exists is the coach's.
        existing = await supabase
          .from('academy_tests')
          .select('id')
          .eq('athlete_id', athleteId).eq('test_date', date).eq('protocol', protocol)
          .maybeSingle();
      }
      if (existing.data && (existing.data as { status?: string | null }).status !== 'pending') {
        return NextResponse.json(
          { error: 'A test for that day is already recorded. Ask your coach to change it.' },
          { status: 409 },
        );
      }
    }

    // "מהשעון": the run this test was read from (lib/academy/test-finder.ts). Kept only when it
    // is that athlete's own run — it is what the approval card shows as the source, and a
    // pointer at somebody else's activity would be a claim about a run they never ran.
    let activityId: string | null = typeof body.activityId === 'string' && body.activityId ? body.activityId : null;
    if (activityId) {
      const { data: run, error: runError } = await supabase
        .from('athlete_activities')
        .select('id')
        .eq('id', activityId)
        .eq('athlete_id', athleteId)
        .maybeSingle();
      // Not read is not "somebody else's run": the test would be saved without the run it came from.
      if (runError) throw runError;
      if (!run) activityId = null;
    }

    // What is recorded for that day already. The same numbers again (a second tap, a resend) are saved as before and told only to
    // whoever was not told the first time. Not read = as a first one.
    const { data: held } = await supabase.from('academy_tests').select(TEST_COLUMNS_WITH_STATUS)
      .eq('athlete_id', athleteId).eq('test_date', date).eq('protocol', protocol).maybeSingle();

    const now = new Date().toISOString();
    const row = {
      athlete_id: athleteId,
      test_date: date,
      protocol,
      duration_sec: durationSec,
      distance_m: distanceM,
      avg_hr: avgHr,
      activity_id: activityId,
      // Empty string is not a reason. Trimmed to null so a blank field cannot silently
      // exclude a test from the trend it was recorded for. Staff only — see the header.
      excluded_reason: approves ? String(body.excludedReason || '').trim() || null : null,
      notes: String(body.notes || '').trim() || null,
      author_id: caller.athleteId || null,
      // Migration 108. Staff entry arrives approved, and is stamped so the row can say who
      // let this number start pricing a plan.
      status: approves ? 'approved' : 'pending',
      submitted_by: approves ? null : caller.athleteId || null,
      submitted_at: approves ? null : now,
      approved_by: approves ? caller.athleteId || null : null,
      approved_at: approves ? now : null,
      updated_at: now,
    };
    const was = held as unknown as Record<string, unknown> | null;
    const SAME = ['status', 'duration_sec', 'distance_m', 'avg_hr', 'activity_id', 'excluded_reason', 'notes'] as const;
    const again = !!was && SAME.every((k) => String(was[k] ?? '') === String(row[k] ?? ''));
    const APPROVAL_COLUMNS = ['status', 'submitted_by', 'submitted_at', 'approved_by', 'approved_at'];

    // Re-recording the same protocol on the same day is a correction, not a second test —
    // migration 105's unique index says so, and upserting is what the coach means.
    let { data, error } = await supabase
      .from('academy_tests')
      .upsert(row, { onConflict: 'athlete_id,test_date,protocol' })
      .select(TEST_COLUMNS)
      .maybeSingle();

    // Pre-108, the approval columns do not exist. A COACH's row is approved either way, so
    // dropping them and saving is right. A trainee's submission is not: stored without a
    // status it would read as approved and start pricing their plan unreviewed, which is
    // the exact thing the queue exists to prevent. Refuse instead, and name the migration.
    if (error && isMissingColumn(error)) {
      if (!approves) {
        return NextResponse.json(
          { error: 'Athlete submissions are not set up yet (migration 108)' },
          { status: 503 },
        );
      }
      ({ data, error } = await supabase
        .from('academy_tests')
        .upsert(withoutColumns([row], APPROVAL_COLUMNS)[0], { onConflict: 'athlete_id,test_date,protocol' })
        .select(TEST_COLUMNS)
        .maybeSingle());
    }

    if (error) {
      if (isMissingTable(error)) {
        return NextResponse.json(
          { error: 'academy_tests is not set up yet (migration 105)' },
          { status: 503 },
        );
      }
      console.error('POST /api/academy/tests failed:', errorCode(error));
      return NextResponse.json({ error: 'Failed to save the test' }, { status: 500 });
    }

    // ── The invitation this number answers ─────────────────────────────────────
    //
    // An intention and a measurement meet at `test_id`, and this is one of the two places
    // they can meet (the other is approval below). A staff entry settles the invitation
    // outright; a trainee's submission only silences the two reminders and leaves it open,
    // because `done` claims a measurement exists and nobody has looked at this one yet.
    // See `lib/academy/settleInvitation.ts`. It cannot fail this response.
    const settlement = data
      ? await settleInvitationForTest(supabase, athleteId, {
        id: String(data.id),
        protocol,
        date,
        approved: approves,
        enteredByStaff: approves,
      })
      : null;

    // "לתקן" on a trainee's submission: the coach saved the corrected numbers, so the pending row
    // they replace goes — unless the correction landed on the same day and protocol, in which
    // case the upsert above already overwrote it. Staff only, that trainee's own pending row only.
    const replaces = approves && typeof body.replacesTestId === 'string' ? body.replacesTestId : '';
    if (data && replaces && replaces !== String(data.id)) {
      const { error: dropErr } = await supabase
        .from('academy_tests')
        .delete()
        .eq('id', replaces)
        .eq('athlete_id', athleteId)
        .eq('status', 'pending');
      if (dropErr) console.error('POST /api/academy/tests: dropping the corrected submission failed:', errorCode(dropErr));
    }

    // "Also save the older ones" (mockup academy-existing-trainees, phone 3): the watch's older
    // test-like runs, as past tests, in the same request so the trainee is repriced once.
    // Staff only — a trainee's would each be one more card in the coach's queue. And only into
    // days with nothing on record: ON CONFLICT DO NOTHING, never the correction upsert above,
    // because the row already there may be the coach's measured number or one excluded from
    // the trend on purpose, and a watch estimate must not replace either.
    const pastSaved = data && approves ? await savePast(supabase, athleteId, body.past, today, row) : 0;

    // A staff entry counts from now, so the loads priced on the old basis (or on heart rate,
    // without any test) are stale: repriced after the response (lib/academy/reprice-server.ts).
    // A trainee's submission counts toward nothing until it is approved — that is PATCH's job.
    const repricing = !!data && approves;
    if (repricing) scheduleReprice(athleteId);

    // Who hears about it (launch BL8): a trainee's submission reaches their coaches (it waits
    // for their approval); a coach's entry for the trainee is an approved test, and the
    // trainee is told what it changes (E-04). Best-effort.
    const told = { objectId: `${data ? String(data.id) : ''}:${contentKey(...SAME.map((k) => row[k]))}`, again, byLast: true as const };
    if (data && !approves) await notifyTestSubmitted(supabase, { athleteId, told });
    else if (data && athleteId !== caller.athleteId) await notifyTestApproved({ athleteId, actorId: caller.athleteId || null, prices: testPrices(protocol, row.excluded_reason), told });

    return NextResponse.json({
      test: data ? toTestRow(data) : null,
      pastSaved,
      // Staff only (a trainee's implausible pace is a 400): saved, but worth a second look.
      implausible: checked.implausible,
      repricing,
      // The screen must not say "saved, here is your new pace" for something nobody has
      // looked at yet.
      pending: !approves,
      // So the trainee's screen can stop showing the invitation card without a second fetch.
      settledInvitationId: settlement?.kind === 'settle' ? settlement.invitationId : null,
    });
  } catch (err: unknown) {
    console.error('POST /api/academy/tests error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/**
 * The past tests a staff save carries (`body.past`), each checked like the main one and written
 * only where that day and protocol hold nothing. Best effort: a bad or clashing entry is skipped,
 * never a failure of the save it rode on. Returns how many were written.
 */
async function savePast(
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  raw: unknown,
  today: string,
  main: Record<string, unknown>,
): Promise<number> {
  if (!Array.isArray(raw) || !raw.length) return 0;
  const now = new Date().toISOString();
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>([`${main.test_date}:${main.protocol}`]);
  for (const p of raw.slice(0, MAX_PAST) as Array<Record<string, unknown>>) {
    const input = {
      date: String(p?.date || ''),
      protocol: String(p?.protocol || DEFAULT_PROTOCOL),
      durationSec: Number(p?.durationSec),
      distanceM: Number(p?.distanceM),
      avgHr: readAvgHr(p?.avgHr),
    };
    const key = `${input.date}:${input.protocol}`;
    if (seen.has(key) || !checkTestInput(input, today, { staff: true }).ok) continue;
    seen.add(key);
    let activityId = typeof p.activityId === 'string' && p.activityId ? p.activityId : null;
    if (activityId) {
      const { data: run, error: runError } = await supabase.from('athlete_activities').select('id').eq('id', activityId).eq('athlete_id', athleteId).maybeSingle();
      if (runError) throw runError;
      if (!run) activityId = null;
    }
    rows.push({
      athlete_id: athleteId,
      test_date: input.date,
      protocol: input.protocol,
      duration_sec: input.durationSec,
      distance_m: input.distanceM,
      avg_hr: input.avgHr,
      activity_id: activityId,
      excluded_reason: null,
      notes: null,
      author_id: main.author_id ?? null,
      status: 'approved',
      submitted_by: null,
      submitted_at: null,
      approved_by: main.approved_by ?? null,
      approved_at: now,
      updated_at: now,
    });
  }
  // Side by side, not one after another (coach-area audit 10-21, P1): each row keeps its
  // own fallback and its own failure, but a round of twenty no longer waits twenty trips.
  const counts = await Promise.all(rows.map(async (r) => {
    let res: { data: unknown; error: unknown } = await supabase
      .from('academy_tests')
      .upsert(r, { onConflict: 'athlete_id,test_date,protocol', ignoreDuplicates: true })
      .select('id');
    if (res.error && isMissingColumn(res.error)) {
      res = await supabase
        .from('academy_tests')
        .upsert(withoutColumns([r], ['status', 'submitted_by', 'submitted_at', 'approved_by', 'approved_at'])[0], { onConflict: 'athlete_id,test_date,protocol', ignoreDuplicates: true })
        .select('id');
    }
    if (res.error) { console.error('POST /api/academy/tests: a past test failed:', errorCode(res.error)); return 0; }
    return Array.isArray(res.data) ? res.data.length : res.data ? 1 : 0;
  }));
  return counts.reduce((a, b) => a + b, 0);
}

/** What somebody else decided: an approved test is still there, a rejected one was deleted. */
async function decisionOnRecord(supabase: ReturnType<typeof createServerClient>, testId: string): Promise<'approved' | 'rejected'> {
  const { data, error } = await supabase.from('academy_tests').select('id').eq('id', testId).maybeSingle();
  // Not read is not "rejected": whoever asked to reject would be told that it was.
  if (error) throw error;
  return data ? 'approved' : 'rejected';
}

/**
 * The answer to whoever decided second. The same decision is a success. The opposite one is 404:
 * the app reads only the HTTP status, and for 404 it says "not found, maybe it was already
 * handled" and loads the list again, while any 200 reads as "your decision was saved".
 */
function alreadyDecided(testId: string, asked: string, stands: 'approved' | 'rejected') {
  if ((asked === 'approve') === (stands === 'approved')) {
    return NextResponse.json({ testId, status: stands, alreadyDecided: true });
  }
  return NextResponse.json({ error: 'Somebody already decided on this test', code: 'already_decided', testId, status: stands }, { status: 404 });
}

/**
 * Approve or reject a trainee's submission.
 *
 *   PATCH /api/academy/tests  { testId, action: 'approve' | 'reject' }
 *
 * Staff only, and scoped exactly like the registry: a manager may act on anyone in the
 * academy, a coach only on their own trainees. The scope is resolved from the roster rather
 * than from the row, so a coach handed somebody else's `testId` gets the same 404 a
 * non-existent id gets — the response must not confirm that another coach's trainee exists.
 *
 * Reject DELETES the row instead of parking it in a third state. A rejected test is a
 * number that was wrong, and keeping it would mean every later read has to remember to
 * filter a status that never becomes anything — the same trap as a boolean beside
 * `excluded_reason`. Excluding a test that really was run is what `excluded_reason` is for,
 * and that stays a coaching judgement on an approved row.
 */
export async function PATCH(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const testId = String(body.testId || '');
    const action = String(body.action || '');
    if (!testId || (action !== 'approve' && action !== 'reject')) {
      return NextResponse.json({ error: "testId and action ('approve'|'reject') are required" }, { status: 400 });
    }

    const supabase = createServerClient();
    const isManager = isAcademyManager(caller);

    const result = await roster(supabase, caller.athleteId, isManager, true);
    if (result.error) return NextResponse.json({ error: 'Failed to read the roster' }, { status: 500 });
    const allowed = new Set((result.athletes || []).map(a => a.id));

    const { data: target, error: readError } = await supabase
      .from('academy_tests')
      // `protocol` and `test_date` come along for the settlement below: which invitation this
      // number answers is a question about the protocol and the day, not just the athlete.
      .select('id, athlete_id, status, protocol, test_date')
      .eq('id', testId)
      .maybeSingle();
    if (readError) {
      if (isMissingTable(readError) || isMissingColumn(readError)) {
        return NextResponse.json({ error: 'Approvals are not set up yet (migration 108)' }, { status: 503 });
      }
      return NextResponse.json({ error: 'Failed to read the test' }, { status: 500 });
    }
    if (!target || !allowed.has(String(target.athlete_id))) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    // Approving an approved row is not an error worth failing a screen over, but it must
    // not re-stamp who approved it: the first decision is the one that happened.
    if (target.status !== 'pending') return alreadyDecided(testId, action, 'approved');

    // Two staff may be here at once (R3-05): each decision is one write on the row that is still
    // waiting, and what follows it — the message, the paces, the invitation — only when it hit.

    if (action === 'reject') {
      const { data: gone, error } = await supabase
        .from('academy_tests').delete().eq('id', testId).eq('status', 'pending').select('id');
      if (error) return NextResponse.json({ error: 'Failed to reject the test' }, { status: 500 });
      if (!gone?.length) return alreadyDecided(testId, action, await decisionOnRecord(supabase, testId));
      // E-05: "waiting for approval" used to turn back into "missing" without a word. Only when this call removed it.
      const rejectedOf = String(target.athlete_id);
      if (rejectedOf !== caller.athleteId && await changeMessagesOn(rejectedOf, supabase)) {
        await notifyTestRejected({ athleteId: rejectedOf, actorId: caller.athleteId || null });
      }
      return NextResponse.json({ testId, status: 'rejected' });
    }

    const { data: approved, error } = await supabase
      .from('academy_tests')
      .update({
        status: 'approved',
        approved_by: caller.athleteId || null,
        approved_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', testId)
      .eq('status', 'pending')
      .select('id');
    if (error) return NextResponse.json({ error: 'Failed to approve the test' }, { status: 500 });
    if (!approved?.length) return alreadyDecided(testId, action, await decisionOnRecord(supabase, testId));

    // The number prices their plan from now: reprice the loads it makes stale, after the response.
    scheduleReprice(String(target.athlete_id));

    // Now the number counts, so now the invitation is done. This is the moment the board's
    // `מחכים לך` row disappears on its own — see `lib/academy/settleInvitation.ts` — and it
    // cannot fail the approval it follows.
    const settlement = await settleInvitationForTest(supabase, String(target.athlete_id), {
      id: testId,
      protocol: String(target.protocol || DEFAULT_PROTOCOL),
      date: String(target.test_date).slice(0, 10),
      approved: true,
    });

    await notifyTestApproved({
      athleteId: String(target.athlete_id),
      actorId: caller.athleteId || null,
      prices: testPrices(String(target.protocol || DEFAULT_PROTOCOL)),
    });

    return NextResponse.json({
      testId,
      status: 'approved',
      repricing: true,
      settledInvitationId: settlement?.kind === 'settle' ? settlement.invitationId : null,
    });
  } catch (err: unknown) {
    console.error('PATCH /api/academy/tests error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

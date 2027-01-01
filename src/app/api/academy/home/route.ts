import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { isAcademyManager, visibleTraineeIds } from '@/lib/academy/pairing-server';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { deriveLeft, type HistoryRow } from '@/lib/academy/manage';
import { buildFunnel, type CandidateEvent, type CandidateRow } from '@/lib/academy/funnel';
import { trendWeeks } from '@/lib/academy/trends';
import { isRosterTrainee } from '@/lib/academy/report';
import { buildGrowth, monthMoves, todayTests, type AcademyHomeResponse, type ApprovalDetail, type HomePart } from '@/lib/academy/home';
import { bandCheck, type CheckBand } from '@/lib/academy/completion';
import { toBand } from '@/lib/academy/bands';
import { paceLooksImplausible, thresholdPaceSec } from '@/lib/academy/tests';
import { errorCode } from '@/lib/errors/swallowed';
import { readAllRows } from '@/lib/supabase/paginate';

export type { AcademyHomeResponse } from '@/lib/academy/home';

export const dynamic = 'force-dynamic';

const WEEKS = 12;

/** A pending test; the detail columns are absent when the narrow fallback read ran. */
interface PendingTestRow {
  athlete_id: string;
  submitted_at: string | null;
  id?: string;
  test_date?: string | null;
  protocol?: string | null;
  duration_sec?: number | null;
  distance_m?: number | null;
  avg_hr?: number | null;
  activity_id?: string | null;
}
interface CandidateDbRow {
  id: string; name: string; athlete_id: string | null; archived_at: string | null; accepted_at?: string | null; created_at: string;
}
interface HomeAthleteRow {
  id: string; name: string; is_academy: boolean | null; approved: boolean | null; status: string | null;
  academy_joined_on: string | null; academy_coach_id: string | null; academy_band_id: string | null;
}

/**
 * GET /api/academy/home — what the academy home needs beyond the members payload:
 * the 12-week growth chart (joined AND left per week), this month's moves, today's
 * booked tests, the approvals queue and — for the manager — the live funnel.
 *
 * Scoped like everything else: the manager gets the academy, a coach their own
 * trainees (and the leavers they coached last). One round of parallel reads;
 * a table that is not there yet reads as empty, and one that could not be read is
 * named in `missing`, rather than failing the home.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const supabase = createServerClient();
    const today = israelToday();
    const missing: HomePart[] = [];
    /** The rows of one part; none, and its name in `missing`, when they could not be read. */
    const rowsOf = <T>(part: HomePart, res: { data: unknown; error: unknown }): T[] => {
      if (!res.error) return (res.data || []) as T[];
      if (!isMissingTable(res.error)) {
        console.error(`Academy home: ${part} not read:`, errorCode(res.error));
        if (!missing.includes(part)) missing.push(part);
      }
      return [];
    };

    const readHistory = async (): Promise<HistoryRow[]> => {
      return rowsOf('leavers', await readAllRows((from, to) => supabase.from('academy_coach_history').select('athlete_id, coach_id, started_on, ended_on').order('id').range(from, to)));
    };
    const readInvites = async () => {
      return rowsOf<{ athlete_id: string; status: string | null; confirmed_slot: string | null }>('tests', await readAllRows((from, to) => supabase
        .from('academy_test_invitations')
        .select('athlete_id, status, confirmed_slot')
        .eq('status', 'confirmed').order('id').range(from, to)));
    };
    const readPendingTests = async () => {
      // The whole submission, for the approval card (phone 5 of academy-existing-trainees):
      // what was sent and where from. The narrow read is the fallback for a fake or an older
      // shape, so the "מחכה לך" row never disappears because a detail column did.
      let res: { data: unknown; error: { code?: string; message?: string } | null } = await supabase
        .from('academy_tests')
        .select('id, athlete_id, submitted_at, test_date, protocol, duration_sec, distance_m, avg_hr, activity_id')
        .eq('status', 'pending');
      if (res.error && isMissingColumn(res.error)) {
        res = await supabase.from('academy_tests').select('athlete_id, submitted_at').eq('status', 'pending');
      }
      return rowsOf<PendingTestRow>('approvals', res);
    };
    const readBands = async (): Promise<CheckBand[]> => {
      const read = await supabase.from('academy_bands').select('id, band_number, name, goal, pace_profile');
      return rowsOf<Parameters<typeof toBand>[0]>('bands', read).map((r) => {
        const b = toBand(r);
        return { id: b.id, bandNumber: b.bandNumber, thresholdPaceSec: b.paceProfile.thresholdPaceSec ?? null };
      });
    };
    const manager = isAcademyManager(caller);
    const readFunnel = async (): Promise<{ candidates: CandidateRow[]; events: CandidateEvent[] } | null> => {
      if (!manager) return null;
      let cRes: { data: unknown; error: { code?: string; message?: string } | null } = await readAllRows((from, to) => supabase.from('academy_candidates').select('id, name, athlete_id, archived_at, accepted_at, created_at').order('id').range(from, to));
      if (cRes.error && isMissingColumn(cRes.error)) {
        cRes = await readAllRows((from, to) => supabase.from('academy_candidates').select('id, name, athlete_id, archived_at, created_at').order('id').range(from, to));
      }
      const eRes = await readAllRows((from, to) => supabase.from('academy_candidate_events').select('candidate_id, stage, occurred_at').order('id').range(from, to));
      const cards = rowsOf<CandidateDbRow>('funnel', cRes);
      const events = rowsOf<{ candidate_id: string; stage: string; occurred_at: string }>('funnel', eRes);
      // Without the events every card would stand at the first stage.
      if (cRes.error || missing.includes('funnel')) return null;
      return {
        // An accepted card is a trainee now, not somebody on the way in.
        candidates: cards.filter((c) => !c.accepted_at).map((c) => ({
          id: c.id, name: c.name, athleteId: c.athlete_id, archivedAt: c.archived_at, createdAt: c.created_at,
        })),
        events: events.map((e) => ({
          candidateId: e.candidate_id, stage: e.stage, occurredAt: e.occurred_at,
        })),
      };
    };

    const [visible, athRes, history, invites, pendingTests, funnelRows, settings, bands] = await Promise.all([
      visibleTraineeIds(caller, request, { orThrow: true }),
      readAllRows<HomeAthleteRow>((from, to) => supabase
        .from('athletes')
        .select('id, name, is_academy, approved, status, academy_joined_on, academy_coach_id, academy_band_id')
        .eq('coach_id', COACH_ID).order('id').range(from, to)),
      readHistory(),
      readInvites(),
      readPendingTests(),
      readFunnel(),
      loadAcademySettings(),
      readBands(),
    ]);
    if (athRes.error) return NextResponse.json({ error: 'Failed to read the roster' }, { status: 500 });
    const rows = athRes.data || [];
    const names = new Map<string, string>(rows.map((r) => [r.id, r.name]));

    const bandOf = new Map<string, string | null>(rows.map((r) => [r.id, r.academy_band_id ?? null]));
    const current = rows.filter((a) => isRosterTrainee(a) && (!visible || visible.has(a.id)));
    const currentIds = new Set(current.map((a) => a.id as string));
    const left = deriveLeft(rows, history, names, today)
      // A coach sees the leavers they coached last; the manager sees them all.
      .filter((l) => !visible || (!!caller.athleteId && l.previousCoachId === caller.athleteId));

    const people = {
      current: current.map((a) => ({ joinedOn: a.academy_joined_on ?? null })),
      left: left.map((l) => ({ joinedOn: l.joinedOn, leftOn: l.leftOn })),
    };

    let funnel: AcademyHomeResponse['funnel'] = null;
    if (funnelRows && !visible) {
      const board = buildFunnel({ candidates: funnelRows.candidates, events: funnelRows.events, now: new Date().toISOString() });
      funnel = {
        live: board.live,
        forms: (board.columns.find((c) => c.spec.key === 'characterization')?.candidates ?? [])
          .map((c) => ({ id: c.id, name: c.name, since: c.waitingSince })),
        stuck: board.columns
          .filter((c) => c.spec.key !== 'characterization')
          .flatMap((c) => c.candidates.filter((x) => x.stuck).map((x) => ({
            id: x.id, name: x.name, since: x.waitingSince, waiting: c.spec.waiting, days: x.daysWaiting,
          })))
          .sort((a, b) => b.days - a.days),
      };
    }

    const body: AcademyHomeResponse = {
      scope: visible ? 'coach' : 'academy',
      weeks: buildGrowth({ weeks: trendWeeks(planWeekStartOf(), WEEKS), ...people }),
      month: monthMoves({ ...people, today }),
      today: todayTests(
        invites.filter((i) => currentIds.has(i.athlete_id)).map((i) => ({ status: i.status, confirmedSlot: i.confirmed_slot })),
        today,
      ),
      approvals: pendingTests
        .filter((t) => currentIds.has(t.athlete_id))
        .map((t) => ({
          athleteId: t.athlete_id,
          name: names.get(t.athlete_id) || '',
          submittedAt: t.submitted_at ?? null,
          ...approvalDetail(t, bandOf.get(t.athlete_id) ?? null, bands),
        }))
        .sort((a, b) => (a.submittedAt || '').localeCompare(b.submittedAt || '')),
      funnel,
      coachCapacity: settings.coachCapacity,
      ...(missing.length ? { missing } : {}),
    };
    return NextResponse.json(body);
  } catch (error) {
    console.error('Academy home error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the academy home' }, { status: 500 });
  }
}

/** One pending row as the approval card reads it; nothing when the detail columns were not read. */
function approvalDetail(t: PendingTestRow, bandId: string | null, bands: CheckBand[]): Partial<ApprovalDetail> {
  if (!t.id || t.duration_sec == null || t.distance_m == null) return {};
  const durationSec = Number(t.duration_sec);
  const distanceM = Number(t.distance_m);
  const protocol = String(t.protocol || '30min');
  const raw = thresholdPaceSec({ durationSec, distanceM });
  const paceSec = raw === null ? null : Math.round(raw);
  return {
    testId: String(t.id),
    date: String(t.test_date).slice(0, 10),
    protocol,
    durationSec,
    distanceM,
    avgHr: t.avg_hr == null ? null : Number(t.avg_hr),
    paceSec,
    source: t.activity_id ? 'watch' : 'typed',
    implausible: paceLooksImplausible(raw),
    // Only a 30-minute test is a threshold (test-state.ts), so only it is placed against a band.
    bandCheck: bandCheck(protocol === '30min' ? paceSec : null, bandId, bands),
  };
}

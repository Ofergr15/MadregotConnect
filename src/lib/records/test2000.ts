import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { pendingAthleteIds } from '@/lib/auth/pending-athletes';
import { handEnteredTimeProblem } from '@/lib/prs/plausible-time';
import { sexOf, testKey } from '@/lib/result-approval/rule';
import type { ApprovalMode } from '@/lib/result-approval/store';
import type { OwnState } from '@/lib/result-approval/apply';
import { formerIds, gateTable, settleLater, type Gate, type TableRow } from '@/lib/result-approval/tables';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { israelToday } from '@/lib/utils';
import { clubHiddenIds } from '@/lib/youth/world';
import { isOnTimeTable } from './board';
import { benchmarkBests, readRoster } from './server';

type Db = ReturnType<typeof createServerClient>;

/**
 * A 2000 m result staff rejected that came back (restored, or corrected by its runner). Pending everywhere it leaves the server
 * (`publicResultStatus`), but kept apart: with the approval rule on it waits for a coach even where the rule asks nobody
 * (Ofer, 27.12), while a result that was never rejected follows the rule as before. No migration: `status` is free text.
 */
export const RECHECK = 'recheck';
/** The status a reader is shown: RECHECK is a pending result like any other. */
export const publicResultStatus = <T extends string | null | undefined>(s: T): T | 'pending' => (s === RECHECK ? 'pending' : s);

/** The 2000 m test under `club_result_approval` (off: nothing here changes an answer). */

export const TEST_2000 = '2000m';
interface TestRow { id: string; athlete_id: string | null; athlete_name: string | null; time_seconds: number | string; recorded_on: string | null; status: string | null; created_at: string | null }

export interface TestGate extends Gate {
  /** Every result the rule covers, with its time as typed. The others keep the approval they have today. */
  seconds: Map<string, number>;
  /** What the result counts as: approved, pending or rejected. Null: not covered. */
  statusOf: (id: string) => 'approved' | 'pending' | 'rejected' | null;
  /** The rule holds it (waiting for an admin, or turned down): Ofer's flow decides it. A RECHECK result it doesn't hold is pending for a coach. */
  heldByRule: (id: string) => boolean;
  /** Result id → whose it is, for those with an account. */
  owner: Map<string, string>;
}

export async function gateTest2000(db: Db, o: { readOnly?: boolean; mode?: Promise<ApprovalMode> } = {}): Promise<TestGate> {
  const seconds = new Map<string, number>();
  const owner = new Map<string, string>();
  const open: string[] = [];
  const recheck = new Set<string>();
  const readAs = new Map<string, { status: string | null; seconds: number | string }>();
  const gate = await gateTable(db, 'test2000', async () => {
    const [tests, outside, former, pending, roster] = await Promise.all([
      fetchAllRows<TestRow>((from, to) => db.from('benchmark_results').select('id, athlete_id, athlete_name, time_seconds, recorded_on, status, created_at')
        .eq('coach_id', COACH_ID).eq('test_name', TEST_2000).order('id').range(from, to) as never),
      clubHiddenIds(db as never, testAccountIds(db as never, { orThrow: true })), formerIds(db), pendingAthleteIds(db as never), readRoster(db, israelToday()),
    ]);
    const people = new Map(roster.map((p) => [p.id, p]));
    // A result staff rejected outside the rule (benchmarks PATCH, status 'rejected') is kept only so it can be undone: it is on
    // no table and the rule never asks about it, or settling would write it back to approved.
    return tests.filter((r) => r.status !== 'rejected' && (!r.athlete_id || !outside.has(r.athlete_id))).map((r): TableRow => {
      const s = Number(r.time_seconds);
      const p = r.athlete_id ? people.get(r.athlete_id) : undefined;
      const unvetted = (r.status ?? 'approved') !== 'approved';
      const left = !!r.athlete_id && former.has(r.athlete_id);
      if (!left) {
        seconds.set(r.id, s);
        if (r.athlete_id) owner.set(r.id, r.athlete_id);
        if (unvetted) { open.push(r.id); readAs.set(r.id, { status: r.status, seconds: r.time_seconds }); }
        if (r.status === RECHECK) recheck.add(r.id);
      }
      return {
        former: left,
        resultKey: testKey(r.id), bucket: 'b2000', personId: r.athlete_id ?? `name:${(r.athlete_name ?? '').trim().toLowerCase()}`, athleteId: r.athlete_id,
        runnerName: r.athlete_id ? null : r.athlete_name?.trim() || '-', accountName: p?.name ?? null, sex: sexOf(p?.gender), visible: !r.athlete_id || !pending.has(r.athlete_id), seconds: s, date: r.recorded_on,
        createdAt: r.created_at, unvetted,
        // The records screen leaves people and mistyped times out that the test board shows: it has places of its own.
        scopes: p && isOnTimeTable(p) && !handEnteredTimeProblem(2000, Math.round(s)) ? ['screen'] : [],
      };
    });
  }, { ...o, everyRow: true });
  const approvedNow = o.readOnly ? [] : open.filter((id) => gate.approved.has(testKey(id)));
  return {
    ...gate, seconds, owner,
    statusOf: (id) => {
      const why = gate.held.get(testKey(id));
      if (!why && !seconds.has(id)) return null;
      // Ofer (27.12): a result staff rejected and then got back waits for a coach, also where the rule asks nobody.
      // An admin's approval of it (the only one it can carry: a reject, restore or correction withdraws the earlier ones) counts.
      if (!why && recheck.has(id) && !gate.approved.has(testKey(id))) return 'pending';
      return why === 'waiting' ? 'pending' : why ?? 'approved';
    },
    heldByRule: (id) => gate.held.has(testKey(id)),
    settle: async () => {
      await gate.settle();
      // Approved by an admin: its own status follows, so it stays approved also when the switch goes off. Only the row as
      // it was read: a reject, a restore or a corrected time that landed since (settle runs later) is not written over.
      await Promise.all(approvedNow.map((id) => {
        const was = readAs.get(id)!;
        let q = db.from('benchmark_results').update({ status: 'approved' }).eq('id', id).eq('coach_id', COACH_ID).neq('status', 'rejected').eq('time_seconds', was.seconds);
        if (was.status) q = q.eq('status', was.status);
        return q.then(({ error }) => { if (error) console.error('[result-approval] test status not written', error.code); });
      }));
    },
  };
}

type Bests = Awaited<ReturnType<typeof benchmarkBests>>;

/** Best 2000 m per athlete, as everybody may see it. Not known what may be shown: no list, as when the results themselves are not read. */
export function publicBenchmarkBests(db: Db, o?: { readOnly?: boolean }): Promise<Bests>;
/** `orNull`: null instead of no list, for a caller that has to tell the two apart. */
export function publicBenchmarkBests(db: Db, o: { readOnly?: boolean; orNull: true }): Promise<Bests | null>;
export async function publicBenchmarkBests(db: Db, o: { readOnly?: boolean; orNull?: boolean } = {}): Promise<Bests | null> {
  const gate = await gateTest2000(db, { readOnly: o.readOnly });
  if (gate.mode === 'unknown') return o.orNull ? null : [];
  // For others: approved only. The switch off, that is the result's own status; on, the rule's word where it covers it.
  if (gate.mode === 'off') return benchmarkBests(db, (_id, status) => status === 'approved');
  settleLater(gate);
  return benchmarkBests(db, (id, status) => (gate.statusOf(id) ?? status) === 'approved');
}

/**
 * What the runner is told about their own best 2000 m, on their own screen only. Undefined: the switch is off or not known, and the
 * answer gets no field. Null: nothing to say.
 */
export async function ownTestApproval(db: Db, athleteId: string, o: { readOnly?: boolean } = {}): Promise<OwnState | undefined> {
  const gate = await gateTest2000(db, o);
  if (gate.mode !== 'on') return undefined;
  settleLater(gate);
  const mine = [...gate.owner].filter(([id, who]) => who === athleteId && !handEnteredTimeProblem(2000, Math.round(gate.seconds.get(id)!)))
    .map(([id]) => ({ seconds: Math.round(gate.seconds.get(id)!), status: gate.statusOf(id) })).sort((a, b) => a.seconds - b.seconds);
  const publicSeconds = mine.find((r) => r.status === 'approved')?.seconds ?? null;
  if (!mine.length) return undefined; // none of theirs is under the rule
  if (mine[0].seconds === publicSeconds) return null;
  return { state: mine[0].status === 'rejected' ? 'not_in_table' : 'waiting', publicSeconds };
}

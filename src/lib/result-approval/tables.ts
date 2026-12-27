import { after } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { CLUB_SCOPE_ID, resolveClubScope } from '@/lib/features/flags';
import { ENABLEMENTS_TABLE, readClubEnablementRows } from '@/lib/features/server';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { settleAsks } from './apply';
import { splitRows, stillApproved, type Candidate, type Decision, type HeldWhy, type PlainRow } from './rule';
import { APPROVALS, approvalMode, DECISION_COLS, privateRuns, readDecisions, toDecision, writeAsks, writeBaseline, type ApprovalMode, type Ask } from './store';

/**
 * The approval rule for the two tables that are rows and not runs: the champions and the 2000 m test. They have no stored copy to
 * fall back on, so what could not be read is `unknown` and the caller shows no list at all, never the open one.
 */

type Db = ReturnType<typeof createServerClient>;
export type RowTable = 'champions' | 'test2000';

export interface TableRow extends PlainRow {
  bucket: string;
  athleteId: string | null;
  runnerName: string | null;
  /** The name of the account it is linked to. */
  accountName?: string | null;
  createdAt: string | null;
  /** Its own approval is still open: it was in no table, so it is not part of what stood there on the first day. */
  unvetted?: boolean;
  /** Of somebody who left the club or deleted their account: it stays as it is, and nobody is asked about it. */
  former?: boolean;
}

export interface Gate {
  mode: ApprovalMode;
  /** resultKey → why it is in no table. */
  held: Map<string, HeldWhy>;
  asks: Ask[];
  /** resultKey → approved by name, not only outside the top 10. */
  approved: Set<string>;
  /** Ask the admins about what is held, let go of what waits for nothing. Never throws. */
  settle: () => Promise<void>;
}
export const noGate = (mode: ApprovalMode): Gate => ({ mode, held: new Map(), asks: [], approved: new Set(), settle: async () => {} });

/** `app_settings` key: which turning on of the switch the first-day approvals of this table were written for. */
const markKey = (table: RowTable) => `result_approvals_baseline_${table}`;
async function readMark(db: Db, table: RowTable): Promise<string | null> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', markKey(table)).maybeSingle();
  if (error) throw error;
  return (data as { value?: string } | null)?.value ?? null;
}

/** When the switch went on. Pressing "on" again does not move it (api/features/[feature]/enablements). */
async function switchedOnAt(db: Db): Promise<string> {
  const { data, error } = await db.from(ENABLEMENTS_TABLE).select('set_at').eq('feature', 'club_result_approval').eq('scope_type', 'club').eq('scope_id', CLUB_SCOPE_ID).maybeSingle();
  if (error) throw error;
  const at = (data as { set_at?: string | null } | null)?.set_at;
  if (!at || Number.isNaN(Date.parse(at))) throw new Error('no date on the switch');
  return at;
}

/**
 * Off costs one read. A missing approvals table, or a switch that was not read twice, is off as long as this table was never shown
 * with approvals: a short fault takes no list away from a club that does not use them. Once it was, both are a fault.
 */
export async function tableMode(db: Db, table: RowTable): Promise<ApprovalMode> {
  const strict = await approvalMode(db, true);
  if (strict !== 'unknown') return strict;
  const loose = await approvalMode(db);
  if (loose === 'on') return loose;
  if (loose === 'unknown') {
    // The switch says on and only the approvals were not read: that is no club that never used them.
    const { rows, failed } = await readClubEnablementRows(['club_result_approval'], db);
    if (!failed && resolveClubScope('club_result_approval', rows ?? [])) return 'unknown';
  }
  try { return (await readMark(db, table)) ? 'unknown' : 'off'; } catch { return 'unknown'; }
}

const candidateOf = (r: TableRow): Candidate => ({ resultKey: r.resultKey, seconds: r.seconds, activityId: r.activityId ?? null, startAt: null, distanceM: null, durationSec: null, fromSegment: false });
const askOf = (table: RowTable, r: TableRow) => ({ table, bucket: r.bucket, athleteId: r.athleteId, runnerName: r.runnerName, candidate: candidateOf(r) });

const sameName = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ');

/** Somebody else's now. A name that was linked to an account of the same name is still the same runner. */
function movedSince(d: Decision, r: TableRow): boolean {
  if (d.athleteId) return d.athleteId !== r.athleteId;
  return !sameName(d.runnerName, r.athleteId ? r.accountName : r.runnerName);
}

/** Who left the club or deleted their account: the row stays, `removed`. Throws when it was not read: half a list would ask about the rest. */
export async function formerIds(db: Db): Promise<Set<string>> {
  const rows = await fetchAllRows<{ id: string }>((from, to) => db.from('athletes').select('id').eq('status', REMOVED_STATUS).order('id').range(from, to) as never);
  return new Set(rows.map((r) => r.id));
}

/** One distance. `everyRow`: a list shows every result and not only each runner's best, so each one also needs its own place. */
function split(rows: TableRow[], decisions: Decision[], everyRow: boolean) {
  const byKey = new Map(rows.map((r) => [r.resultKey, r]));
  // A decision follows the result: the runner may have been linked to an account since. Moved to another runner, it is asked again.
  const as = (person: (r: TableRow) => string) => decisions.flatMap((d) => {
    const r = byKey.get(d.resultKey);
    if (!r) return [];
    return [{ ...d, athleteId: null, runnerName: person(r), ...(movedSince(d, r) ? { status: 'withdrawn' as const } : {}) }];
  });
  const byPerson = as((r) => r.personId); const alone = as((r) => r.resultKey);
  const held = new Map<string, HeldWhy>(); const asks = new Map<string, { row: TableRow; decision: Decision | null }>();
  let left = rows;
  const take = (s: { public: TableRow[]; held: Array<{ row: TableRow; why: HeldWhy }>; ask: Array<{ row: TableRow; decision: Decision | null }> }) => {
    for (const h of s.held) held.set(h.row.resultKey, h.why);
    for (const a of s.ask) asks.set(a.row.resultKey, a);
    left = s.public;
    return s.held.length;
  };
  for (;;) {
    take(splitRows(left, byPerson));
    if (!everyRow) break;
    const single = splitRows(left.map((r) => ({ ...r, personId: r.resultKey, sex: null, scopes: [] })), alone);
    const back = (r: TableRow) => byKey.get(r.resultKey)!;
    if (!take({ public: single.public.map(back), held: single.held.map((h) => ({ ...h, row: back(h.row) })), ask: single.ask.map((a) => ({ ...a, row: back(a.row) })) })) break;
  }
  return { held, asks: [...asks.values()] };
}

/** `read`: every row of the table that the rule covers. It is asked only when the switch is on. */
export async function gateTable(db: Db, table: RowTable, read: () => Promise<TableRow[]>, o: { readOnly?: boolean; everyRow?: boolean; mode?: Promise<ApprovalMode> } = {}): Promise<Gate> {
  const mode = await (o.mode ?? tableMode(db, table));
  if (mode !== 'on') return noGate(mode);
  try {
    const [all, decisions, onAt, mark] = await Promise.all([read(), readDecisions(db, table), switchedOnAt(db), readMark(db, table)]);
    const gate = noGate('on');
    // A time that is no time can be asked about by nobody.
    const timed = all.map((r) => ({ ...r, seconds: Math.round(r.seconds) })).filter((r) => r.seconds >= 1 || (gate.held.set(r.resultKey, 'waiting'), false));
    // Whoever left: no new question, and a question or a refusal from before they left stays. With no decision the row is as it always was.
    const asIs = new Set<string>();
    const rows = timed.filter((r) => {
      if (!r.former) return true;
      const d = decisions.find((x) => x.bucket === r.bucket && x.resultKey === r.resultKey);
      if (d?.status === 'waiting') asIs.add(d.id);
      if (d && d.status !== 'withdrawn' && !stillApproved(candidateOf(r), d)) gate.held.set(r.resultKey, d.status === 'rejected' ? 'rejected' : 'waiting');
      return false;
    });
    const mayGo = decisions.filter((d) => !asIs.has(d.id));
    let known = decisions;
    if (mark !== onAt) {
      // What stood in the table when the switch went on is approved. A result that has a row keeps it.
      const has = new Set(decisions.map((d) => `${d.bucket} ${d.resultKey}`));
      const first = rows.filter((r) => !r.unvetted && !has.has(`${r.bucket} ${r.resultKey}`) && (!r.createdAt || Date.parse(r.createdAt) <= Date.parse(onAt))).map((r) => askOf(table, r));
      if (!o.readOnly) {
        await writeBaseline(db, first);
        const { error } = await db.from('app_settings').upsert({ key: markKey(table), value: onAt, updated_at: new Date().toISOString() }, { onConflict: 'key' });
        if (error) throw error;
      }
      known = [...decisions, ...first.map((a): Decision => ({
        id: `baseline:${a.bucket}:${a.candidate.resultKey}`, version: 1, table, bucket: a.bucket, athleteId: a.athleteId, runnerName: a.runnerName,
        resultKey: a.candidate.resultKey, activityId: a.candidate.activityId, startAt: null, distanceM: null, durationSec: null, seconds: a.candidate.seconds,
        fromSegment: false, status: 'approved', origin: 'baseline', waitingSince: onAt, decidedAt: onAt, decidedBy: null,
      }))];
    }
    for (const bucket of new Set(rows.map((r) => r.bucket))) {
      const s = split(rows.filter((r) => r.bucket === bucket), known.filter((d) => d.bucket === bucket), !!o.everyRow);
      for (const [key, why] of s.held) gate.held.set(key, why);
      for (const a of s.asks) gate.asks.push({ ...askOf(table, a.row), decision: a.decision });
    }
    for (const d of known) if (d.status === 'approved' && !gate.held.has(d.resultKey)) gate.approved.add(d.resultKey);
    const settled = (a: Ask) => a.decision?.status === 'waiting' && a.decision.seconds === a.candidate.seconds && a.decision.activityId === a.candidate.activityId;
    const asked = new Set(gate.asks.map((a) => a.decision?.id));
    const due = gate.asks.some((a) => !settled(a) || !!a.candidate.activityId) || mayGo.some((d) => d.status === 'waiting' && !asked.has(d.id));
    if (due && !o.readOnly) gate.settle = async () => {
      try {
        await settleAsks(db, gate.asks, mayGo);
        // The admins are told inside settleAsks, once per row that begins to wait.
      } catch (err) { console.error('[result-approval] not asked yet:', table, (err as { code?: string }).code ?? ''); }
    };
    return gate;
  } catch (err) {
    console.error('[result-approval] not read:', table, (err as { code?: string }).code ?? (err as Error).message);
    return noGate('unknown');
  }
}

/** After the answer: who waits for an admin is nothing the reader has to wait for. */
export function settleLater(gate: Gate): void {
  if (gate.mode !== 'on') return;
  try { after(gate.settle); } catch { void gate.settle(); } // outside a request there is no "after"
}

/**
 * An admin's own word about a result that is held: typed by them for somebody else, or decided on the older screens. The caller has
 * checked that they are an admin and that it is not their own. False: nothing was decided and it stays held.
 */
export async function decideHeld(db: Db, gate: Gate, resultKey: string, action: 'approve' | 'reject', by: string | null): Promise<boolean> {
  const ask = gate.asks.find((a) => a.candidate.resultKey === resultKey);
  if (!ask) return false;
  try {
    // A run marked "רק אני": publishing it is the runner's choice.
    if (ask.candidate.activityId && (await privateRuns(db, [ask.candidate.activityId])).size) return false;
    await writeAsks(db, [ask]);
    const { data, error } = await db.from(APPROVALS).select(DECISION_COLS).eq('table_key', ask.table).eq('bucket_key', ask.bucket).eq('result_key', resultKey).maybeSingle();
    if (error || !data) throw error ?? new Error('no row');
    const row = toDecision(data);
    const done = await db.rpc('decide_result_approvals', { p_items: [{ id: row.id, version: row.version }], p_action: action, p_by: by, p_note: null });
    if (done.error) throw done.error;
    return done.data === 'ok';
  } catch (err) {
    console.error('[result-approval] not decided:', ask.table, (err as { code?: string }).code ?? (err as Error).message);
    return false;
  }
}

/**
 * OFFICIAL RESULTS — the staff's manual paste, DB half (rules in ./official-manual.ts).
 *
 * Preview and apply read the same three things (the event, its race entries, the stored finish per runner)
 * and run the same plan, so what the coach previewed is what an apply does. Apply writes each `change` row
 * through recordOfficialResult — the cron round's own write path — one runner at a time; one runner's
 * failure is that row's error, never the others'. No staff push for a pasted row (the staff pasted it);
 * the ledger row is still written, so the cron stops looking that runner up and never pushes it later.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isValenciaMarathon } from './official-results';
import { doneTag, ledgerTags, recordOfficialResult } from './official-results-server';
import { notifyAthlete } from '@/lib/push';
import { countOfficialPlan, planOfficialRows, type OfficialCurrent, type OfficialEntry, type OfficialInputRow, type OfficialPlanRow, type OfficialSummaryCounts } from './official-manual';

type Db = SupabaseClient;

export const OFFICIAL_AUDIT_TABLE = 'race_official_audit';

export type OfficialContext =
  | { ok: true; event: { id: string; date: string | null }; entries: OfficialEntry[]; current: Map<string, OfficialCurrent> }
  | { ok: false; status: 404 | 409; code: 'not_found' | 'not_valencia_marathon'; error: string };

export async function loadOfficialContext(db: Db, eventId: string): Promise<OfficialContext> {
  const { data: ev, error: evErr } = await db.from('events').select('id, name, location, race_class, date').eq('id', eventId).maybeSingle();
  if (evErr) throw new Error(`events: ${evErr.message}`);
  if (!ev) return { ok: false, status: 404, code: 'not_found', error: 'event not found' };
  if (!isValenciaMarathon(ev)) return { ok: false, status: 409, code: 'not_valencia_marathon', error: 'official results are for the Valencia marathon event only' };
  const { data: entries, error: eErr } = await db.from('race_entries').select('athlete_id, bib, live_opt_out').eq('event_id', eventId);
  if (eErr) throw new Error(`race_entries: ${eErr.message}`);
  const list = (entries || []) as Array<{ athlete_id: string; bib: string | null; live_opt_out: boolean | null }>;
  const ids = list.map((e) => String(e.athlete_id));
  const names = new Map<string, string | null>();
  if (ids.length) {
    const { data: people, error: pErr } = await db.from('athletes').select('id, name').in('id', ids);
    if (pErr) throw new Error(`athletes: ${pErr.message}`);
    for (const p of (people || []) as Array<{ id: string; name: string | null }>) names.set(String(p.id), p.name ?? null);
  }
  const { data: fins, error: fErr } = await db.from('race_splits').select('athlete_id, elapsed_sec, source').eq('event_id', eventId).eq('point', 'finish');
  if (fErr) throw new Error(`race_splits: ${fErr.message}`);
  const current = new Map<string, OfficialCurrent>();
  for (const f of (fins || []) as Array<{ athlete_id: string; elapsed_sec: number; source: string }>) current.set(String(f.athlete_id), { seconds: Number(f.elapsed_sec), source: String(f.source) });
  return {
    ok: true,
    event: { id: String(ev.id), date: (ev as { date?: string | null }).date ?? null },
    entries: list.map((e) => ({ athleteId: String(e.athlete_id), bib: e.bib, name: names.get(String(e.athlete_id)) ?? null, optOut: !!e.live_opt_out })),
    current,
  };
}

export interface OfficialAppliedRow extends OfficialPlanRow { applied: boolean; error: 'write_failed' | null }

export interface OfficialOutcome {
  dryRun: boolean;
  eventId: string;
  summary: OfficialSummaryCounts & { applied: number; failed: number };
  rows: OfficialAppliedRow[];
}

export function previewOutcome(eventId: string, rows: OfficialInputRow[], ctx: Extract<OfficialContext, { ok: true }>): OfficialOutcome {
  const plan = planOfficialRows(rows, ctx.entries, ctx.current);
  return { dryRun: true, eventId, summary: { ...countOfficialPlan(plan), applied: 0, failed: 0 }, rows: plan.map((r) => ({ ...r, applied: false, error: null })) };
}

/** Apply: every `change` row through the shared write path, sequentially; the rest untouched. */
export async function applyOfficialRows(
  db: Db,
  eventId: string,
  rows: OfficialInputRow[],
  ctx: Extract<OfficialContext, { ok: true }>,
  changedBy: string | null,
): Promise<OfficialOutcome> {
  const plan = planOfficialRows(rows, ctx.entries, ctx.current);
  const done = await ledgerTags(db, eventId).catch(() => new Set<string>());
  const out: OfficialAppliedRow[] = [];
  for (const r of plan) {
    if (r.status !== 'change' || !r.runner || r.seconds === null) { out.push({ ...r, applied: false, error: null }); continue; }
    try {
      await recordOfficialResult(db, eventId, { athleteId: r.runner.athleteId, bib: r.bib, chipSec: r.seconds, name: r.runner.name }, {
        notify: null,
        ledgerHas: done.has(doneTag(eventId, r.runner.athleteId)),
        // SC-4: the runner hears their own result once (flag notif_official_result_self); the staff typed it.
        notifyRunner: (o) => notifyAthlete(o),
      });
      out.push({ ...r, applied: true, error: null });
      await audit(db, {
        event_id: eventId, kind: 'result', athlete_id: r.runner.athleteId, bib: r.bib, seconds: r.seconds,
        previous_seconds: r.current?.seconds ?? null, previous_source: r.current?.source ?? null, changed_by: changedBy,
      });
    } catch (e) {
      console.error('[race-official] manual write failed', { eventId, athleteId: r.runner.athleteId, error: String((e as Error)?.message ?? e).slice(0, 200) });
      out.push({ ...r, applied: false, error: 'write_failed' });
    }
  }
  const applied = out.filter((r) => r.applied).length;
  const failed = out.filter((r) => r.error).length;
  return { dryRun: false, eventId, summary: { ...countOfficialPlan(plan), applied, failed }, rows: out };
}

const MISSING_TABLE = new Set(['42P01', 'PGRST205']);

/** Best-effort audit write (migration 399): the change already saved, so a missing table or a failure only logs. */
export async function audit(db: Db, row: Record<string, unknown>): Promise<void> {
  const { error } = await db.from(OFFICIAL_AUDIT_TABLE).insert({ ...row, changed_at: new Date().toISOString() });
  const code = (error as { code?: string } | null)?.code;
  if (error && !MISSING_TABLE.has(code ?? '')) console.error('[race-official] audit write failed', code);
}

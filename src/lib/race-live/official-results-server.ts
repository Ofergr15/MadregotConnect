/**
 * OFFICIAL RESULTS JOB — the DB + network half (rules and parsing in ./official-results.ts).
 *
 * Called from the 5-minute cron tick (cron_paused stops the tick, so it stops this too). Off unless
 * the `race_official_results` feature has a club-scope row turned on. Per round, per Valencia
 * marathon event whose results window is open (race_start_at + 2:45 → + 7:45, so 11:00–16:00 for an
 * 08:15 gun):
 *   - only our runners: race_entries with a bib, not opted out, without an official time yet;
 *   - one POST per bib, sequential, BIB_DELAY_MS apart, inside ROUND_BUDGET_MS (unreached bibs go first
 *     next round), with an honest User-Agent;
 *   - 403 / 429 / a captcha page stops the round at once; it is recorded (state + staff status screen)
 *     and the staff are told ONCE per event to use manual chip entry. Never retried around;
 *   - a round where every request failed doubles the wait (10, 20, 40, 60 min);
 *   - a row that is ours (matchOfficialRow) → race_splits finish with the staff-entry rank ('manual':
 *     the reconcile in results.ts puts it above Garmin/Strava), the finisher card follows, and the
 *     staff get one push per runner (notifyStaff, kind race_official_result). SC-4 (flag notif_official_result_self):
 *     the runner gets their OWN result too (kind race_official_result_self) — nobody else does.
 *
 * It never blocks manual entry: it holds no lock, writes only the finish point of a runner it matched,
 * and every failure ends in the state row, not in a throw out of the tick.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { notifyStaff } from '@/lib/notifications/staff';
import { notifyAthlete } from '@/lib/push';
import { cleanSplits, isPointKey, type Split } from './core';
import {
  BIB_DELAY_MS, EMPTY_STATE, OFFICIAL_RESULTS_USER_AGENT, REQUEST_TIMEOUT_MS, ROUND_BUDGET_MS,
  blockedReason, isValenciaMarathon, matchOfficialRow, officialBlockedCopy, officialResultCopy, officialSelfCopy, orderForRound, parseResultsHtml,
  roundDue, searchBody, valenciaSearchUrl, type NotDue, type OurRunner, type RoundState, type SkipReason,
} from './official-results';
import { postFinisherCard, storeSplits } from './server';
import { errorCode } from '@/lib/errors/swallowed';

type Db = SupabaseClient;

export const OFFICIAL_FEATURE = 'race_official_results' as const;
/** app_settings key: { [eventId]: RoundState } — the backoff and the per-bib "last asked". */
export const OFFICIAL_STATE_KEY = 'race_official_results_state';
/** scheduled_notifications ledger rows (url '#ledger:…', out of every badge): one per runner done, one per block alert. */
export const OFFICIAL_LEDGER_KIND = 'race_official_ledger';
export const OFFICIAL_PUSH_KIND = 'race_official_result';
/** SC-4: the runner's own official result, to that runner only. Club scope, default off. */
export const OFFICIAL_SELF_KIND = 'race_official_result_self';
export const OFFICIAL_SELF_FEATURE = 'notif_official_result_self' as const;
export const OFFICIAL_BLOCKED_HINT = 'results site refused — use manual chip entry';

export const doneTag = (eventId: string, athleteId: string) => `race-official:${eventId}:${athleteId}`;
export const blockedTag = (eventId: string) => `race-official-blocked:${eventId}`;

export interface OfficialWrite { athleteId: string; bib: string; chipSec: number }

export interface EventRound {
  eventId: string;
  ran: boolean;
  skipped?: NotDue | 'all-final';
  asked: number;
  written: OfficialWrite[];
  skippedRows: Array<{ athleteId: string; bib: string; reason: SkipReason }>;
  pushed: number;
  error: string | null;
}

export interface OfficialSummary { flag: boolean; events: EventRound[] }

export interface OfficialDeps {
  nowMs?: number;
  fetcher?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Injected in tests; the real one is notifyStaff (routing table, then the admins). */
  notify?: typeof notifyStaff;
  /** SC-4, injected in tests; the real one is notifyAthlete (the runner's own result, flag notif_official_result_self). */
  notifyRunner?: typeof notifyAthlete;
  /** Tests: the wall clock the round budget is measured on. */
  clock?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function flagOn(db: Db): Promise<boolean> {
  const rows = await enablementRows(OFFICIAL_FEATURE, db);
  return resolveClubScope(OFFICIAL_FEATURE, rows ?? []);
}

/** SC-4: club scope; a failed read is off. */
async function selfFlagOn(db: Db): Promise<boolean> {
  try {
    const rows = await enablementRows(OFFICIAL_SELF_FEATURE, db);
    return resolveClubScope(OFFICIAL_SELF_FEATURE, rows ?? []);
  } catch {
    return false;
  }
}

export async function readOfficialState(db: Db): Promise<Record<string, RoundState>> {
  try {
    const { data, error } = await db.from('app_settings').select('value').eq('key', OFFICIAL_STATE_KEY).maybeSingle();
    if (error || !data?.value) return {};
    const parsed = JSON.parse(String(data.value));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function saveState(db: Db, all: Record<string, RoundState>): Promise<void> {
  const { error } = await db.from('app_settings').upsert({ key: OFFICIAL_STATE_KEY, value: JSON.stringify(all), updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) console.warn('[race-official] state not saved:', error.message);
}

export async function ledgerTags(db: Db, eventId: string): Promise<Set<string>> {
  const { data, error } = await db.from('scheduled_notifications').select('url').eq('kind', OFFICIAL_LEDGER_KIND).like('url', `#ledger:race-official%${eventId}%`);
  if (error) throw new Error(`ledger read failed: ${error.message}`);
  return new Set(((data || []) as Array<{ url: string }>).map((r) => String(r.url).replace(/^#ledger:/, '')));
}

async function writeLedger(db: Db, tag: string, athleteId: string | null): Promise<boolean> {
  const { error } = await db.from('scheduled_notifications').insert({
    kind: OFFICIAL_LEDGER_KIND,
    title_he: 'race official result', body_he: tag,
    audience_type: athleteId ? 'athlete' : 'all', audience_id: athleteId, schedule_type: 'now',
    status: 'sent', last_sent_at: new Date().toISOString(), sent_count: 1,
    url: `#ledger:${tag}`,
  });
  if (error) console.warn('[race-official] ledger not written:', tag, error.message);
  return !error;
}

/** The finisher card's splits: what the runner has below the chip time, then the official finish. */
function cardSplits(rows: Array<{ point: string; elapsed_sec: number }>, chipSec: number): Split[] {
  const below = rows.filter((r) => isPointKey(r.point) && r.point !== 'finish' && r.elapsed_sec < chipSec).map((r) => ({ point: r.point as Split['point'], elapsedSec: r.elapsed_sec }));
  return cleanSplits([...below, { point: 'start', elapsedSec: 0 }, { point: 'finish', elapsedSec: chipSec }]);
}

/**
 * THE write path for an official chip time — the cron round above and the staff's manual paste
 * (POST /api/race-live/[eventId]/official-results) both call this, so the two produce identical rows:
 *   1. race_splits finish at the staff-entry rank ('manual': the reconcile puts it above Garmin/Strava);
 *   2. the finisher card (postFinisherCard) with the runner's splits below the chip time;
 *   3. the "once" ledger row doneTag(event, athlete) — after it the cron never looks this runner up again;
 *   4. one staff push per runner, only when the ledger row was written here AND `notify` is given;
 *   5. SC-4: the runner's own result to that runner alone — same "once" (the ledger row written here), when
 *      `notifyRunner` is given and notif_official_result_self is on. Best-effort: it never fails the write.
 * `ledgerHas`: the caller already knows the ledger row exists (manual re-apply) → steps 3–5 are skipped.
 * Throws only when the race_splits write fails (storeSplits); the caller decides what that means.
 */
export async function recordOfficialResult(
  db: Db,
  eventId: string,
  r: OfficialWrite & { name: string | null },
  opts: { notify: typeof notifyStaff | null; ledgerHas?: boolean; notifyRunner?: typeof notifyAthlete | null },
): Promise<{ pushed: number; ledger: boolean }> {
  await storeSplits(db, eventId, new Map([[r.athleteId, [{ point: 'finish', elapsedSec: r.chipSec }]]]), 'manual');
  const { data: had } = await db.from('race_splits').select('point, elapsed_sec').eq('event_id', eventId).eq('athlete_id', r.athleteId);
  await postFinisherCard(db, eventId, r.athleteId, cardSplits((had || []) as Array<{ point: string; elapsed_sec: number }>, r.chipSec));
  if (opts.ledgerHas) return { pushed: 0, ledger: true };
  // The ledger row is the "once": no row written → no push (a missed push beats a repeated one).
  if (!(await writeLedger(db, doneTag(eventId, r.athleteId), r.athleteId))) return { pushed: 0, ledger: false };
  if (opts.notifyRunner && (await selfFlagOn(db))) {
    try {
      await opts.notifyRunner({
        athleteId: r.athleteId,
        kind: OFFICIAL_SELF_KIND,
        category: 'events',
        url: `/events/${eventId}/live?runner=${r.athleteId}`,
        tag: `race-official-self-${eventId}`,
        copy: (locale) => officialSelfCopy(locale === 'en' ? 'en' : 'he', { chipSec: r.chipSec }),
      });
    } catch (e) { console.warn('[race-official] runner push failed', String((e as Error)?.message ?? e).slice(0, 120)); }
  }
  if (!opts.notify) return { pushed: 0, ledger: true };
  const name = r.name ?? '';
  const sent = await opts.notify({
    kind: OFFICIAL_PUSH_KIND,
    category: 'management',
    url: `/events/${eventId}/live?runner=${r.athleteId}`,
    tag: `race-official-${eventId}-${r.athleteId}`,
    actorAthleteId: r.athleteId,
    copy: (locale) => officialResultCopy(locale === 'en' ? 'en' : 'he', { name, chipSec: r.chipSec }),
  });
  return { pushed: sent.sent, ledger: true };
}

/** One round for one event. Never throws: the outcome (and any error) is in the returned record + state. */
async function runEvent(db: Db, cfg: { event_id: string; race_start_at?: string | null }, ev: { date: string | null }, state: RoundState, deps: Required<Pick<OfficialDeps, 'fetcher' | 'sleep' | 'notify' | 'clock'>> & Pick<OfficialDeps, 'notifyRunner'> & { nowMs: number }): Promise<{ round: EventRound; state: RoundState }> {
  const round: EventRound = { eventId: cfg.event_id, ran: false, asked: 0, written: [], skippedRows: [], pushed: 0, error: null };
  const due = roundDue(deps.nowMs, cfg.race_start_at, state);
  if (!due.due) return { round: { ...round, skipped: due.reason }, state };

  const year = ev.date ? Number(String(ev.date).slice(0, 4)) : new Date(Date.parse(cfg.race_start_at!)).getUTCFullYear();
  const url = valenciaSearchUrl(year);
  const next: RoundState = { ...state, checked: { ...state.checked }, lastRoundAt: new Date(deps.nowMs).toISOString() };
  try {
    const { data: entries, error: eErr } = await db.from('race_entries').select('athlete_id, bib, live_opt_out').eq('event_id', cfg.event_id);
    if (eErr) throw new Error(`race_entries: ${eErr.message}`);
    const done = await ledgerTags(db, cfg.event_id);
    // Opted-out runners are never announced (the board leaves them out), so they are not looked up either.
    const ours = ((entries || []) as Array<{ athlete_id: string; bib: string | null; live_opt_out: boolean | null }>)
      .filter((e) => e.bib && String(e.bib).trim() && !e.live_opt_out && !done.has(doneTag(cfg.event_id, String(e.athlete_id))));
    if (!ours.length) return { round: { ...round, skipped: 'all-final' }, state };
    const ids = ours.map((e) => String(e.athlete_id));
    const { data: people, error: pErr } = await db.from('athletes').select('id, name, gender').in('id', ids);
    if (pErr) throw new Error(`athletes: ${pErr.message}`);
    const who = new Map(((people || []) as Array<{ id: string; name: string | null; gender: string | null }>).map((p) => [String(p.id), p]));
    const runners: OurRunner[] = orderForRound(ours.map((e) => ({
      athleteId: String(e.athlete_id), bib: String(e.bib).trim(), name: who.get(String(e.athlete_id))?.name ?? null, gender: who.get(String(e.athlete_id))?.gender ?? null,
    })), state.checked);

    round.ran = true;
    const started = deps.clock();
    let failures = 0;
    let stop: string | null = null;
    for (const [i, r] of runners.entries()) {
      if (deps.clock() - started >= ROUND_BUDGET_MS) break;
      if (i > 0) await deps.sleep(BIB_DELAY_MS);
      next.checked[r.athleteId] = deps.nowMs;
      round.asked++;
      let html: string;
      try {
        const res = await deps.fetcher(url, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'user-agent': OFFICIAL_RESULTS_USER_AGENT },
          body: searchBody(r.bib),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          cache: 'no-store',
        });
        html = await res.text();
        const blocked = blockedReason(res.status, html);
        if (blocked) { stop = blocked; break; }
        if (!res.ok) { failures++; continue; }
      } catch {
        failures++;
        continue;
      }
      const parsed = parseResultsHtml(html);
      if ('error' in parsed) { stop = 'page layout changed (no Dorsal / Tiempo real column)'; break; }
      const m = matchOfficialRow(parsed.rows, r);
      if (!m.ok) {
        // no-row / not-final = not finished yet; the rest are a row we refused to take. Logged, never written.
        if (m.reason !== 'no-row' && m.reason !== 'not-final') console.warn('[race-official] row refused', { eventId: cfg.event_id, athleteId: r.athleteId, bib: r.bib, reason: m.reason });
        round.skippedRows.push({ athleteId: r.athleteId, bib: r.bib, reason: m.reason });
        continue;
      }
      // Ours. The one write path (recordOfficialResult): the staff's manual paste goes through the same function.
      const rec = await recordOfficialResult(db, cfg.event_id, { athleteId: r.athleteId, bib: r.bib, chipSec: m.chipSec, name: r.name }, { notify: deps.notify, notifyRunner: deps.notifyRunner });
      round.written.push({ athleteId: r.athleteId, bib: r.bib, chipSec: m.chipSec });
      round.pushed += rec.pushed;
    }

    if (stop) {
      round.error = stop;
      next.failCount = state.failCount + 1;
      next.lastError = stop;
      console.warn('[race-official] round stopped', { eventId: cfg.event_id, reason: stop, asked: round.asked });
      // The staff hear about a refusal once per event, with what to do instead.
      if (!done.has(blockedTag(cfg.event_id)) && (await writeLedger(db, blockedTag(cfg.event_id), null))) {
        await deps.notify({
          kind: OFFICIAL_PUSH_KIND, category: 'management', url: `/dashboard/calendar/${cfg.event_id}`, tag: `race-official-blocked-${cfg.event_id}`,
          copy: (locale) => officialBlockedCopy(locale === 'en' ? 'en' : 'he', stop!),
        });
      }
    } else if (round.asked > 0 && failures === round.asked) {
      round.error = `results site unreachable for all ${failures} bibs`;
      next.failCount = state.failCount + 1;
      next.lastError = round.error;
    } else {
      next.failCount = 0;
      next.lastError = null;
    }
  } catch (e: any) {
    round.error = String(e?.message || e).slice(0, 300);
    next.failCount = state.failCount + 1;
    next.lastError = round.error;
  }
  return { round, state: next };
}

/** One pass over every Valencia marathon event. Never throws. */
export async function runOfficialResults(db: Db, deps: OfficialDeps = {}): Promise<OfficialSummary> {
  if (!(await flagOn(db))) return { flag: false, events: [] };
  const out: OfficialSummary = { flag: true, events: [] };
  const nowMs = deps.nowMs ?? Date.now();
  const d = { nowMs, fetcher: deps.fetcher ?? fetch, sleep: deps.sleep ?? realSleep, notify: deps.notify ?? notifyStaff, notifyRunner: deps.notifyRunner ?? ((o) => notifyAthlete(o)), clock: deps.clock ?? Date.now };
  try {
    const { data: cfgs, error } = await db.from('race_live_config').select('*');
    if (error) return out;
    const all = await readOfficialState(db);
    let dirty = false;
    for (const cfg of (cfgs || []) as Array<{ event_id: string; race_start_at?: string | null }>) {
      const { data: ev } = await db.from('events').select('id, name, location, race_class, date').eq('id', cfg.event_id).maybeSingle();
      if (!isValenciaMarathon(ev)) continue;
      const { round, state } = await runEvent(db, cfg, ev as { date: string | null }, all[cfg.event_id] ?? EMPTY_STATE, d);
      out.events.push(round);
      if (round.ran || round.error) { all[cfg.event_id] = state; dirty = true; }
    }
    if (dirty) await saveState(db, all);
  } catch (e) {
    console.warn('[race-official] pass failed', errorCode(e));
  }
  return out;
}

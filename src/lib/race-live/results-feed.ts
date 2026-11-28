/**
 * POST-RACE RESULTS FEED ITEMS (round 9, task 243; Valencia 2026-12-06).
 *
 * After the race every finisher gets one results card in the club feed, with the reconciled
 * finish time from lib/race-live/results.ts (#291/#316: staff-typed official chip time >
 * Garmin > Strava > other live finish split). One card per runner per race:
 *
 *   create   a finisher with no card yet (e.g. a watch-only runner whose Garmin run synced later)
 *   update   the card exists (the finish-split card, postFinisherCard) but the time or its source
 *            changed — typically the chip time typed in after the watch's
 *   same     nothing to do
 *
 * Opted-out runners get nothing (their choice is "never announced"); runners without a time
 * get nothing. DRY RUN BY DEFAULT: the staff route and the cron both only report the plan unless
 * told to write (route body `dryRun:false`; cron `RACE_RESULTS_FEED=on`). No push is sent —
 * the finish push already went out live.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { formatClock } from './core';
import { loadRaceResults, type ResultSource, type RunnerResult } from './results';
import { RESULTS_GRACE_MS } from './viewer';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

/** The cron posts between the results freeze (poll_to + grace) and the LiveTrack purge (poll_to + 24 h). */
export const AUTO_FROM_MS = RESULTS_GRACE_MS;
export const AUTO_UNTIL_MS = 24 * 3600e3;
/** The cron runs every minute; the results card pass only every 10th one. */
export const AUTO_EVERY_MIN = 10;

export interface ExistingCard { id: string; athleteId: string; finishSec: number | null; source: string | null }

export interface CardPayload {
  kind: 'race_result';
  raceEventId: string;
  /** Kept as `chipSec` for the cards already in the feed (postFinisherCard); it is the reconciled time. */
  chipSec: number;
  half: number | null;
  source: ResultSource;
  official: boolean;
}

export interface PlannedCard {
  athleteId: string;
  name: string;
  action: 'create' | 'update' | 'same';
  cardId: string | null;
  finishSec: number;
  source: ResultSource;
  body: string;
  payload: CardPayload;
}

export function cardBody(eventName: string, finishSec: number): string {
  return `${eventName} · ${formatClock(finishSec)}`;
}

/** Pure: what each finisher's card should be, against the cards already in the feed. */
export function planResultsFeed(eventId: string, eventName: string, runners: RunnerResult[], existing: ExistingCard[]): PlannedCard[] {
  const cardOf = new Map(existing.map((c) => [c.athleteId, c]));
  const out: PlannedCard[] = [];
  for (const r of runners) {
    if (r.finishSec === null || r.finishSec <= 0 || !r.source) continue;
    const payload: CardPayload = {
      kind: 'race_result', raceEventId: eventId, chipSec: r.finishSec,
      half: r.splits.find((s) => s.point === 'half')?.elapsedSec ?? null,
      source: r.source, official: r.source === 'manual',
    };
    const card = cardOf.get(r.athleteId);
    const action: PlannedCard['action'] = !card ? 'create' : card.finishSec === r.finishSec && card.source === r.source ? 'same' : 'update';
    out.push({ athleteId: r.athleteId, name: r.name, action, cardId: card?.id ?? null, finishSec: r.finishSec, source: r.source, body: cardBody(eventName, r.finishSec), payload });
  }
  return out;
}

export interface ResultsFeedRun {
  eventId: string;
  dryRun: boolean;
  created: number;
  updated: number;
  unchanged: number;
  failed: number;
  plan: Array<Pick<PlannedCard, 'athleteId' | 'name' | 'action' | 'finishSec' | 'source'>>;
}

/** Read results + existing cards, plan, and (only when dryRun is false) write. */
export async function postRaceResultsFeed(db: Db, eventId: string, opts: { dryRun: boolean; nowMs?: number }): Promise<ResultsFeedRun> {
  const [{ data: ev }, results] = await Promise.all([
    db.from('events').select('name').eq('id', eventId).maybeSingle(),
    loadRaceResults(db, eventId, null),
  ]);
  const ids = results.runners.map((r) => r.athleteId);
  const { data: rows, error } = ids.length
    ? await db.from('feed_items').select('id, author_athlete_id, payload').eq('type', 'achievement').eq('payload->>raceEventId', eventId).in('author_athlete_id', ids)
    : { data: [], error: null };
  if (error) throw error;
  const existing: ExistingCard[] = ((rows || []) as Array<{ id: string; author_athlete_id: string; payload: Record<string, unknown> | null }>)
    .filter((r) => r.payload?.kind === 'race_result' && r.payload?.raceEventId === eventId)
    .map((r) => ({
      id: String(r.id), athleteId: String(r.author_athlete_id),
      finishSec: typeof r.payload?.chipSec === 'number' ? r.payload.chipSec : null,
      // Cards from the live finish split (postFinisherCard) carry no source: they always get one update.
      source: typeof r.payload?.source === 'string' ? r.payload.source : null,
    }));
  const plan = planResultsFeed(eventId, String(ev?.name ?? ''), results.runners, existing);
  const run: ResultsFeedRun = {
    eventId, dryRun: opts.dryRun, created: 0, updated: 0, unchanged: 0, failed: 0,
    plan: plan.map(({ athleteId, name, action, finishSec, source }) => ({ athleteId, name, action, finishSec, source })),
  };
  for (const p of plan) {
    if (p.action === 'same') { run.unchanged++; continue; }
    if (opts.dryRun) { if (p.action === 'create') run.created++; else run.updated++; continue; }
    const res = p.action === 'create'
      ? await db.from('feed_items').insert({ type: 'achievement', author_athlete_id: p.athleteId, body: p.body, payload: p.payload, occurred_at: new Date(opts.nowMs ?? Date.now()).toISOString() })
      : await db.from('feed_items').update({ body: p.body, payload: p.payload }).eq('id', p.cardId!);
    if (res.error) { run.failed++; console.warn('[race-results-feed] write failed', p.action, res.error.message); continue; }
    if (p.action === 'create') run.created++; else run.updated++;
  }
  return run;
}

/** Whether the cron should run the pass for this race now (between the freeze and the purge, every 10th minute). */
export function autoDue(poll_to: string | null, nowMs: number): boolean {
  const end = poll_to ? Date.parse(poll_to) : NaN;
  if (!Number.isFinite(end)) return false;
  if (nowMs < end + AUTO_FROM_MS || nowMs > end + AUTO_UNTIL_MS) return false;
  return Math.floor(nowMs / 60_000) % AUTO_EVERY_MIN === 0;
}

/** The cron's pass: every active race in its post-race window. Writes only with RACE_RESULTS_FEED=on. */
export async function resultsFeedTick(db: Db, nowMs = Date.now()): Promise<ResultsFeedRun[]> {
  const { data, error } = await db.from('race_live_config').select('event_id, poll_to').eq('active', true);
  if (error || !data) return [];
  const dryRun = process.env.RACE_RESULTS_FEED !== 'on';
  const out: ResultsFeedRun[] = [];
  for (const cfg of data as Array<{ event_id: string; poll_to: string | null }>) {
    if (!autoDue(cfg.poll_to, nowMs)) continue;
    try {
      const run = await postRaceResultsFeed(db, String(cfg.event_id), { dryRun, nowMs });
      console.log('[race-results-feed]', JSON.stringify({ eventId: run.eventId, dryRun, created: run.created, updated: run.updated, unchanged: run.unchanged, failed: run.failed }));
      out.push(run);
    } catch (e) {
      console.error('[race-results-feed] failed', cfg.event_id, e);
    }
  }
  return out;
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import {
  AUTO_FROM_MS, AUTO_UNTIL_MS, autoDue, cardBody, planResultsFeed, postRaceResultsFeed, resultsFeedTick,
} from '@/lib/race-live/results-feed';
import type { RunnerResult } from '@/lib/race-live/results';

/** Task 243: one results card per finisher after the race, chip time when present, dry run by default. */

const EVENT = uid();
const [CHIP, GARMIN_ONLY, LIVE_CARD, HIDDEN, NO_TIME] = [uid(), uid(), uid(), uid(), uid()];

const row = (o: Partial<RunnerResult>): RunnerResult => ({
  athleteId: uid(), name: 'R', bib: null, goalSec: null, finishSec: null, source: null, live: null, activity: null, deltaToLiveSec: null, splits: [], ...o,
});

describe('planResultsFeed', () => {
  it('create for a new finisher, update when the time or source moved, same otherwise; no time → nothing', () => {
    const a = row({ athleteId: 'a', name: 'A', finishSec: 10_800, source: 'manual', splits: [{ point: 'half', elapsedSec: 5300 }] });
    const b = row({ athleteId: 'b', name: 'B', finishSec: 11_000, source: 'garmin' });
    const c = row({ athleteId: 'c', name: 'C', finishSec: 12_000, source: 'strava' });
    const d = row({ athleteId: 'd', name: 'D' });
    const plan = planResultsFeed(EVENT, 'Valencia', [a, b, c, d], [
      { id: 'card-b', athleteId: 'b', finishSec: 11_050, source: 'livetrack' },
      { id: 'card-c', athleteId: 'c', finishSec: 12_000, source: 'strava' },
    ]);
    expect(plan.map((p) => [p.athleteId, p.action, p.cardId])).toEqual([['a', 'create', null], ['b', 'update', 'card-b'], ['c', 'same', 'card-c']]);
    expect(plan[0].payload).toEqual({ kind: 'race_result', raceEventId: EVENT, chipSec: 10_800, half: 5300, source: 'manual', official: true });
    expect(plan[0].body).toBe(cardBody('Valencia', 10_800));
    expect(plan[1].payload.official).toBe(false);
  });
});

describe('autoDue', () => {
  const END = Date.parse('2026-12-06T14:45:00Z');
  const at = (ms: number) => Math.floor(ms / 600_000) * 600_000; // a 10th minute
  it('only between the freeze and the purge, every 10th minute', () => {
    expect(autoDue('2026-12-06T14:45:00Z', at(END + AUTO_FROM_MS - 60_000))).toBe(false);
    expect(autoDue('2026-12-06T14:45:00Z', at(END + AUTO_FROM_MS + 600_000))).toBe(true);
    expect(autoDue('2026-12-06T14:45:00Z', at(END + AUTO_FROM_MS + 600_000) + 60_000)).toBe(false);
    expect(autoDue('2026-12-06T14:45:00Z', at(END + AUTO_UNTIL_MS + 600_000))).toBe(false);
    expect(autoDue(null, END + AUTO_FROM_MS + 600_000)).toBe(false);
  });
});

// ── DB ───────────────────────────────────────────────────────────────────────
let db: ReturnType<typeof createMemoryDb>;
function seed() {
  db = createMemoryDb({
    schema: {
      events: ['id', 'date', 'name'],
      race_live_config: ['event_id', 'active', 'poll_to'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'goal_sec', 'live_opt_out'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source'],
      athletes: ['id', 'name'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'elapsed_duration', 'garmin_activity_id', 'strava_activity_id', 'activity_type'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'payload', 'occurred_at'],
    },
    defaults: { feed_items: () => ({ id: uid() }) },
  });
  db.tables.events.push({ id: EVENT, date: '2026-12-06', name: 'מרתון ולנסיה' });
  db.tables.race_live_config.push({ event_id: EVENT, active: true, poll_to: '2026-12-06T14:45:00Z' });
  for (const [id, name, opt] of [[CHIP, 'Gal', false], [GARMIN_ONLY, 'Shir', false], [LIVE_CARD, 'Lior', false], [HIDDEN, 'Hila', true], [NO_TIME, 'Noa', false]] as const) {
    db.tables.race_entries.push({ event_id: EVENT, athlete_id: id, bib: null, goal_sec: null, live_opt_out: opt });
    db.tables.athletes.push({ id, name });
  }
  // Gal: staff-typed chip time + a Garmin run → the chip time. Lior: a LiveTrack finish, no run yet.
  // Hila (opted out) has a chip time — and must get no card.
  for (const [id, sec, source] of [[CHIP, 10_800, 'manual'], [LIVE_CARD, 12_100, 'livetrack'], [HIDDEN, 13_000, 'manual']] as const) {
    db.tables.race_splits.push({ event_id: EVENT, athlete_id: id, point: 'finish', elapsed_sec: sec, source });
  }
  db.tables.athlete_activities.push(
    { id: uid(), athlete_id: CHIP, start_time: '2026-12-06T08:16:00', distance: 42_350, duration: 10_790, elapsed_duration: 10_842, garmin_activity_id: 99, strava_activity_id: null, activity_type: 'running' },
    // Shir: watch-only (no live finish) — the Garmin run synced in the evening.
    { id: uid(), athlete_id: GARMIN_ONLY, start_time: '2026-12-06T08:20:00', distance: 42_500, duration: 11_400, elapsed_duration: 11_520, garmin_activity_id: 98, strava_activity_id: null, activity_type: 'running' },
  );
  // Lior already has the live finish card (postFinisherCard: no `source` in the payload).
  db.tables.feed_items.push({ id: 'live-card', type: 'achievement', author_athlete_id: LIVE_CARD, body: 'מרתון ולנסיה · 3:21:40', payload: { kind: 'race_result', raceEventId: EVENT, chipSec: 12_100, half: null }, occurred_at: '2026-12-06T11:40:00Z' });
  // Another race's card for Gal is not this race's.
  db.tables.feed_items.push({ id: 'other-race', type: 'achievement', author_athlete_id: CHIP, body: 'x', payload: { kind: 'race_result', raceEventId: uid(), chipSec: 11_111 }, occurred_at: '2025-12-01T00:00:00Z' });
}

describe('postRaceResultsFeed', () => {
  beforeEach(seed);

  it('dry run: the plan, and nothing written', async () => {
    const before = JSON.stringify(db.tables.feed_items);
    const run = await postRaceResultsFeed(db.client, EVENT, { dryRun: true });
    expect(run).toMatchObject({ dryRun: true, created: 2, updated: 1, unchanged: 0, failed: 0 });
    expect(run.plan.map((p) => [p.name, p.action, p.finishSec, p.source])).toEqual([
      ['Gal', 'create', 10_800, 'manual'], ['Shir', 'create', 11_520, 'garmin'], ['Lior', 'update', 12_100, 'livetrack'],
    ]);
    expect(JSON.stringify(db.tables.feed_items)).toBe(before);
    expect(db.log.some((q) => q.table === 'feed_items' && q.op !== 'select')).toBe(false);
  });

  it('write: chip time on the card, opted-out and no-time runners get nothing; a second run changes nothing', async () => {
    const run = await postRaceResultsFeed(db.client, EVENT, { dryRun: false, nowMs: Date.parse('2026-12-06T16:00:00Z') });
    expect(run).toMatchObject({ dryRun: false, created: 2, updated: 1, failed: 0 });
    const mine = (id: string) => db.tables.feed_items.filter((f) => f.author_athlete_id === id && f.payload?.raceEventId === EVENT);
    expect(mine(CHIP)).toHaveLength(1);
    expect(mine(CHIP)[0]).toMatchObject({ type: 'achievement', body: 'מרתון ולנסיה · 3:00:00', payload: { chipSec: 10_800, source: 'manual', official: true } });
    expect(mine(GARMIN_ONLY)[0].payload).toMatchObject({ chipSec: 11_520, source: 'garmin', official: false });
    expect(mine(LIVE_CARD)).toEqual([expect.objectContaining({ id: 'live-card', payload: expect.objectContaining({ source: 'livetrack' }) })]);
    expect(mine(HIDDEN)).toHaveLength(0);
    expect(mine(NO_TIME)).toHaveLength(0);
    expect(db.tables.feed_items.find((f) => f.id === 'other-race')!.payload.chipSec).toBe(11_111);

    const again = await postRaceResultsFeed(db.client, EVENT, { dryRun: false });
    expect(again).toMatchObject({ created: 0, updated: 0, unchanged: 3 });
  });

  it('the chip time typed after the Garmin run updates the card (time + source)', async () => {
    await postRaceResultsFeed(db.client, EVENT, { dryRun: false });
    db.tables.race_splits.push({ event_id: EVENT, athlete_id: GARMIN_ONLY, point: 'finish', elapsed_sec: 11_400, source: 'manual' });
    await postRaceResultsFeed(db.client, EVENT, { dryRun: false });
    const card = db.tables.feed_items.find((f) => f.author_athlete_id === GARMIN_ONLY);
    expect(card!.payload).toMatchObject({ chipSec: 11_400, source: 'manual', official: true });
  });
});

describe('resultsFeedTick (cron)', () => {
  beforeEach(seed);
  afterEach(() => { delete process.env.RACE_RESULTS_FEED; });
  const DUE = Math.ceil((Date.parse('2026-12-06T14:45:00Z') + AUTO_FROM_MS) / 600_000) * 600_000 + 600_000;

  it('dry run unless RACE_RESULTS_FEED=on', async () => {
    const runs = await resultsFeedTick(db.client, DUE);
    expect(runs).toHaveLength(1);
    expect(runs[0].dryRun).toBe(true);
    expect(db.tables.feed_items).toHaveLength(2);
    process.env.RACE_RESULTS_FEED = 'on';
    expect((await resultsFeedTick(db.client, DUE))[0]).toMatchObject({ dryRun: false, created: 2 });
  });
  it('outside the post-race window: nothing runs', async () => {
    expect(await resultsFeedTick(db.client, DUE - 6 * 3600e3)).toEqual([]);
  });
});

// ── route ────────────────────────────────────────────────────────────────────
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { POST } = await import('@/app/api/race-live/[eventId]/results/feed/route');
const ctx = { params: Promise.resolve({ eventId: EVENT }) };
const req = (body?: unknown) => new Request('http://x', { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }) as never;
const as = (c: Record<string, unknown> | null) => resolveVerifiedCaller.mockResolvedValue(
  c ? { denied: null, caller: { athleteId: uid(), isStaff: false, isSuperUser: false, ...c } } : { denied: new Response(null, { status: 401 }), caller: null });

describe('POST /api/race-live/{eventId}/results/feed', () => {
  beforeEach(seed);
  it('401 / 403 for a member / 400 on a bad dryRun', async () => {
    as(null);
    expect((await POST(req(), ctx)).status).toBe(401);
    as({});
    expect((await POST(req(), ctx)).status).toBe(403);
    as({ isStaff: true });
    expect((await POST(req({ dryRun: 'no' }), ctx)).status).toBe(400);
  });
  it('staff: dry run by default, writes only with dryRun:false', async () => {
    as({ isStaff: true });
    const dry = await (await POST(req(), ctx)).json();
    expect(dry).toMatchObject({ dryRun: true, created: 2, updated: 1 });
    expect(db.tables.feed_items).toHaveLength(2);
    const wet = await (await POST(req({ dryRun: false }), ctx)).json();
    expect(wet).toMatchObject({ dryRun: false, created: 2, updated: 1 });
    expect(db.tables.feed_items).toHaveLength(4);
  });
});

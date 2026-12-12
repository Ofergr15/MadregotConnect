import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';

/**
 * Valencia v4 (native flag valencia_v4): the routes the native Valencia tab calls, run as real handlers
 * against the iOS contract (docs/contracts/ios-routes.json: race-live.board, race-live.results, events.list),
 * and the board's clubGroup — the runner's club squad 1/2/3, which the native group-colour ring needs.
 * paceGroup stays the EVENT pace-group label.
 */

const caller = { current: null as null | { athleteId: string; isStaff: boolean; isSuperUser: boolean } };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => (caller.current
    ? { denied: null, caller: { ...caller.current, role: 'runner', email: 'x' } }
    : { denied: new Response('{}', { status: 401 }), caller: null }),
}));
const flagOn = { current: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn.current, enablementRows: async () => [] }));
let client: unknown;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));

const { liveBoard } = await import('@/lib/race-live/server');
const { GET: BOARD } = await import('@/app/api/race-live/[eventId]/route');
const { GET: RESULTS } = await import('@/app/api/race-live/[eventId]/results/route');
const { GET: EVENTS } = await import('@/app/api/events/route');
const { NextRequest } = await import('next/server');

const NOW = Date.parse('2026-12-06T09:30:00Z');
const G = { a: uid(), b: uid(), c: uid(), academy: uid() };
const R = { g1: uid(), g2: uid(), g3: uid(), academy: uid(), none: uid() };

function seed(eventId: string) {
  const db = createMemoryDb({
    schema: {
      race_live_config: ['event_id', 'source', 'active', 'last_polled_at', 'poll_from', 'poll_to', 'race_start_at'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out', 'goal_sec', 'livetrack_url', 'livetrack_state'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      race_positions: ['event_id', 'athlete_id', 'lat', 'lon', 'distance_m', 'elapsed_sec', 'at'],
      race_map_viewers: ['event_id', 'athlete_id'],
      athletes: ['id', 'name', 'avatar_url', 'group_id'],
      groups: ['id', 'name'],
      events: ['id', 'date'],
      event_group_assignments: ['event_id', 'athlete_id', 'group_id'],
      event_pace_groups: ['id', 'label'],
    },
  } as any);
  db.tables.groups.push({ id: G.a, name: 'Group A' }, { id: G.b, name: 'Group 2' }, { id: G.c, name: 'Sub 2:45' }, { id: G.academy, name: 'Academy' });
  db.tables.race_live_config.push({ event_id: eventId, source: 'manual', active: true, last_polled_at: null,
    poll_from: '2026-12-06T06:45:00Z', poll_to: '2026-12-06T13:30:00Z', race_start_at: '2026-12-06T07:15:00Z' });
  const squad: Record<string, string | null> = { [R.g1]: G.a, [R.g2]: G.b, [R.g3]: G.c, [R.academy]: G.academy, [R.none]: null };
  Object.entries(squad).forEach(([id, group_id], i) => {
    db.tables.athletes.push({ id, name: `Runner ${i}`, avatar_url: null, group_id });
    db.tables.race_entries.push({ event_id: eventId, athlete_id: id, bib: String(100 + i), live_opt_out: false, goal_sec: 12_000, livetrack_url: null, livetrack_state: null });
  });
  db.tables.race_splits.push(
    { event_id: eventId, athlete_id: R.g1, point: '10k', elapsed_sec: 2_700, source: 'manual', recorded_at: '2026-12-06T08:00:00Z' },
    { event_id: eventId, athlete_id: R.g2, point: 'finish', elapsed_sec: 11_900, source: 'manual', recorded_at: '2026-12-06T10:30:00Z' },
  );
  return db;
}

beforeEach(() => {
  caller.current = { athleteId: R.g1, isStaff: false, isSuperUser: false };
  flagOn.current = true;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

describe('liveBoard clubGroup (valencia_v4)', () => {
  it('is the club squad 1/2/3 through resolveGroup; academy / no squad → null', async () => {
    const ev = uid();
    const db = seed(ev);
    const b = await liveBoard(db.client as never, ev, R.g1, NOW);
    const of = Object.fromEntries(b.runners.map((r) => [r.athleteId, r.clubGroup]));
    expect(of).toEqual({ [R.g1]: 1, [R.g2]: 2, [R.g3]: 3, [R.academy]: null, [R.none]: null });
  });

  it('leaves paceGroup as the EVENT pace group label', async () => {
    const ev = uid();
    const db = seed(ev);
    const pg = uid();
    db.tables.event_pace_groups.push({ id: pg, label: '3:20' });
    db.tables.event_group_assignments.push({ event_id: ev, athlete_id: R.g3, group_id: pg });
    const b = await liveBoard(db.client as never, ev, null, NOW);
    const r3 = b.runners.find((r) => r.athleteId === R.g3)!;
    expect(r3.paceGroup).toBe('3:20');
    expect(r3.clubGroup).toBe(3);
    expect(b.runners.find((r) => r.athleteId === R.g1)!.paceGroup).toBeNull();
  });
});

describe('GET /api/race-live/[eventId] fits race-live.board', () => {
  it('flag on: the full board, every runner with clubGroup', async () => {
    const ev = uid();
    client = seed(ev).client;
    const res = await BOARD(new NextRequest(`http://x/api/race-live/${ev}`), { params: Promise.resolve({ eventId: ev }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('race-live.board', body);
    expect(body.enabled).toBe(true);
    expect(body.runners).toHaveLength(5);
    expect(body.runners.find((r: { isSelf: boolean }) => r.isSelf).clubGroup).toBe(1);
  });

  it('flag off: { enabled: false } only, still within the contract', async () => {
    flagOn.current = false;
    const ev = uid();
    client = seed(ev).client;
    const body = await (await BOARD(new NextRequest(`http://x/api/race-live/${ev}`), { params: Promise.resolve({ eventId: ev }) })).json();
    expect(body).toMatchObject({ enabled: false });
    expect(Object.keys(body).filter((k) => !["enabled", "startAt"].includes(k))).toEqual([]);
    expectIosContract('race-live.board', body);
  });
});

describe('GET /api/race-live/[eventId]/results fits race-live.results', () => {
  it('flag on: one row per runner with finishSec + source', async () => {
    const ev = uid();
    client = seed(ev).client;
    const res = await RESULTS(new NextRequest(`http://x/api/race-live/${ev}/results`), { params: Promise.resolve({ eventId: ev }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('race-live.results', body);
    expect(body.runners[0]).toMatchObject({ athleteId: R.g2, finishSec: 11_900, source: 'manual' });
  });

  it('flag off: { enabled: false } only', async () => {
    flagOn.current = false;
    const ev = uid();
    client = seed(ev).client;
    const body = await (await RESULTS(new NextRequest(`http://x/api/race-live/${ev}/results`), { params: Promise.resolve({ eventId: ev }) })).json();
    expect(body).toEqual({ enabled: false });
    expectIosContract('race-live.results', body);
  });
});

describe('GET /api/events fits events.list', () => {
  const EVENT = {
    id: 'e1', kind: 'race', name: 'מרתון ולנסיה', date: '2026-12-06', end_date: null, start_time: '08:15:00', location: 'Valencia',
    description: null, lat: 39.46, lng: -0.37, waze_url: null, distances: ['42.2'], race_class: null, website: null,
    agenda: [{ time: '08:15', title: 'זינוק' }], gear: null, faqs: null, capacity: null, registration_deadline: null, created_by: 'a1',
    created_at: '2026-11-01T00:00:00Z', updated_at: null,
  };
  const fakeDb = (rows: unknown[]) => {
    const b: any = {};
    for (const m of ['select', 'eq', 'in', 'is', 'or', 'gte', 'lte', 'order', 'limit']) b[m] = () => b;
    b.maybeSingle = async () => ({ data: null, error: null });
    b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok, bad);
    return { from: () => b };
  };

  it('a timed event with lat/lng/agenda and an all-day one with nulls', async () => {
    client = fakeDb([EVENT, { ...EVENT, id: 'e2', kind: 'social', start_time: null, lat: null, lng: null, agenda: null }]);
    const res = await EVENTS(new Request('http://x/api/events?from=2026-12-01&to=2026-12-08'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('events.list', body);
    expect(body.events).toHaveLength(2);
  });

  it('empty → { events: [] }', async () => {
    client = fakeDb([]);
    const body = await (await EVENTS(new Request('http://x/api/events'))).json();
    expect(body).toEqual({ events: [] });
    expectIosContract('events.list', body);
  });
});

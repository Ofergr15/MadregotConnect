// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { createMemoryDb } from './helpers/memory-db';

/** R126-05: a race result is stored only on the race it was asked about. A caller that names no race (the app) is as before. */

const SCHEMA = {
  academy_goals: ['athlete_id', 'goal_type', 'target_race', 'target_race_date', 'goal_time_sec', 'event_id', 'distance_km', 'location', 'date_is_estimate',
    'result_sec', 'result_activity_id', 'result_at', 'updated_by'],
  events: ['id', 'name', 'date'],
  academy_candidates: ['id', 'athlete_id'],
  academy_characterizations: ['candidate_id', 'goal_type', 'target_race', 'target_race_date'],
};
type Db = ReturnType<typeof createMemoryDb>;
let db: Db;
/** Runs just before the write: what somebody else saves between the check and it. */
let before: (() => void) | null = null;
/** The table whose reads fail. */
let unread = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'a1' } }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ mayCoach: async () => true }));
vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/components/academy/completion/GoalSheet', () => ({ GoalSheet: () => null }));
const { POST } = await import('@/app/api/academy/goal/result/route');
const { RaceResultCard } = await import('@/components/academy/RaceResultCard');

const OLD = '2026-12-18', NEXT = '2027-03-05';
const goal = () => db.tables.academy_goals[0];
const post = async (over: object = {}) => {
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: 'a1', resultSec: 12_000, ...over }) }));
  return { status: res.status, body: await res.json() };
};
beforeEach(() => {
  before = null; unread = '';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => { if (q.op === 'update') { before?.(); before = null; } return q.table === unread && q.op === 'select' ? { message: 'timeout' } : null; } });
  db.tables.academy_goals.push({
    athlete_id: 'a1', goal_type: 'full', target_race: 'Race A', target_race_date: OLD, goal_time_sec: null, event_id: null, distance_km: 42.195,
    location: null, date_is_estimate: false, result_sec: null, result_activity_id: null, result_at: null, updated_by: null,
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the route', () => {
  it('the same race: stored', async () => {
    expect((await post({ raceDate: OLD })).status).toBe(200);
    expect(goal().result_sec).toBe(12_000);
  });
  it('the goal is another race now: 409 and nothing stored', async () => {
    Object.assign(goal(), { target_race: 'Race B', target_race_date: NEXT });
    expect(await post({ raceDate: OLD })).toMatchObject({ status: 409, body: { code: 'race_changed' } });
    expect(goal()).toMatchObject({ result_sec: null, result_at: null });
  });
  it.each([
    ['another day', { target_race: 'Race B', target_race_date: NEXT }],
    ['another race on the same day', { target_race: 'Race B' }],
    ['no race', { target_race: null, target_race_date: null }],
  ])('changed between the check and the write to %s: 409 and nothing stored', async (_n, to) => {
    before = () => Object.assign(goal(), to);
    expect(await post({ raceDate: OLD })).toMatchObject({ status: 409, body: { code: 'race_changed' } });
    expect(goal().result_sec).toBeNull();
  });
  it("a club race that moved in the calendar: its day there is the race's day", async () => {
    db.tables.events.push({ id: '00000000-0000-4000-8000-0000000000e1', name: 'Race A', date: '2026-12-20' });
    goal().event_id = '00000000-0000-4000-8000-0000000000e1';
    expect((await post({ raceDate: '2026-12-20' })).status).toBe(200);
    expect(goal().result_sec).toBe(12_000);
  });
  describe('the calendar was not read', () => {
    const club = (moved: string) => {
      db.tables.events.push({ id: '00000000-0000-4000-8000-0000000000e1', name: 'Race A', date: moved });
      goal().event_id = '00000000-0000-4000-8000-0000000000e1';
      unread = 'events';
    };
    it("a moved club race: 500 that says so, not 'the race changed', and the next try stores it", async () => {
      club('2026-12-20');
      expect(await post({ raceDate: '2026-12-20' })).toMatchObject({ status: 500, body: { code: 'race_not_read' } });
      expect(goal().result_sec).toBeNull();
      unread = '';
      expect((await post({ raceDate: '2026-12-20' })).status).toBe(200);
      expect(goal().result_sec).toBe(12_000);
    });
    it("the day asked about is the goal's own: stored as before", async () => {
      club(OLD);
      expect((await post({ raceDate: OLD })).status).toBe(200);
    });
    it('a race that is not from the calendar did change: 409', async () => {
      Object.assign(goal(), { target_race: 'Race B', target_race_date: NEXT });
      unread = 'events';
      expect(await post({ raceDate: OLD })).toMatchObject({ status: 409, body: { code: 'race_changed' } });
    });
  });
  it('a row with no goal in it, and the race of the call: stored as before', async () => {
    Object.assign(goal(), { goal_type: null, target_race: null, target_race_date: null });
    db.tables.academy_candidates.push({ id: 'c1', athlete_id: 'a1' });
    db.tables.academy_characterizations.push({ candidate_id: 'c1', goal_type: 'full', target_race: 'Race A', target_race_date: OLD });
    expect((await post({ raceDate: OLD })).status).toBe(200);
  });
  it.each([[{}], [{ raceDate: null }]])('no date (the app): stored on whatever race is there, with one query beside the switch\'s two', async (over) => {
    db.tables.athletes = [{ id: 'a1', role: 'academy_user', extra_roles: [], is_academy: true, group_id: null }];
    Object.assign(goal(), { target_race: 'Race B', target_race_date: NEXT });
    expect(await post(over)).toEqual({ status: 200, body: { athleteId: 'a1', resultSec: 12_000, activityId: null } });
    expect(goal().result_sec).toBe(12_000);
    // `member_change_messages` is asked (its rows, and whom it is for) and is off: nothing else is read.
    expect(db.log.map((q) => `${q.op} ${q.table}`)).toEqual(['select feature_enablements', 'select athletes', 'update academy_goals']);
  });
  it('a date that is not one: 400; no goal at all: 404', async () => {
    expect((await post({ raceDate: 'soon' })).status).toBe(400);
    db.tables.academy_goals.length = 0;
    expect((await post({ raceDate: OLD })).status).toBe(404);
    expect((await post()).status).toBe(404);
  });
});

describe('the card', () => {
  const sent: Array<Record<string, unknown>> = [];
  const race = { name: 'Race A', raceDate: OLD, distanceKm: 42.195, goalTimeSec: null, run: { activityId: 'r1', km: 42.2, sec: 12_000 } };
  const tap = async (status: number, body: object, onRaceChanged?: (c: boolean) => void) => {
    sent.length = 0;
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response(JSON.stringify(body), { status }); });
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><RaceResultCard athleteId="a1" race={race} onDone={() => {}} onRaceChanged={onRaceChanged} /></NextIntlClientProvider>);
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes(he.raceResult.thisIsIt));
    await act(async () => { fireEvent.click(b!); });
    return document.body.textContent ?? '';
  };
  it('sends the day of the race it asks about', async () => {
    expect(await tap(200, {})).toContain(he.raceResult.savedTitle);
    expect(sent[0]).toMatchObject({ raceDate: OLD, resultSec: 12_000, activityId: 'r1' });
  });
  it('another race by now: the page is told, and it is not called saved', async () => {
    const told = vi.fn();
    const text = await tap(409, { error: 'x', code: 'race_changed' }, told);
    expect(told.mock.calls).toEqual([[false], [true]]);
    expect(text).not.toContain(he.raceResult.savedTitle);
  });
  it('the race was not read: the card says it was not saved, in its own language', async () => {
    const told = vi.fn();
    const said = await tap(500, { error: 'server words', code: 'race_not_read' }, told);
    expect(said).toContain(he.raceResult.saveFailed);
    expect(said).not.toContain('server words');
    expect(told).not.toHaveBeenCalledWith(true);
  });
  it('any other failure stays an error on the card', async () => {
    const told = vi.fn();
    expect(await tap(500, { error: 'server words' }, told)).toContain('server words');
    expect(told).not.toHaveBeenCalledWith(true);
  });
});

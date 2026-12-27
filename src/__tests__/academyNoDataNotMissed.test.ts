import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads } from './helpers/failing-reads';
import { buildCoachBoard } from '@/lib/academy/coach-today';
import type { AthleteAdherence } from '@/lib/academy/report';

/**
 * A trainee with neither Garmin nor Strava who logs nothing: a planned day without a run is not known to be missed
 * (lib/academy/no-data-server.ts), so no streak and no missed week. A failed read excuses nobody. Synthetic data only.
 */

const TODAY = '2026-10-13';
const IDS = ['garmin', 'strava', 'stopped', 'bare', 'byHand', 'longAgo'];
let red: string[] = [];
vi.mock('@/lib/academy/book-server', () => ({
  loadTrainees: async (_: unknown, ids: string[]) => ids.map((id) => ({ id, name: id, isAcademy: true, active: true })),
  loadTraineeWeeks: async () => ({}),
}));
vi.mock('@/lib/academy/coach-tools-server', () => ({
  loadTestBasis: async () => ({}), loadDecisions: async () => ({ stored: true, rows: [] }), loadNotes: async () => ({}),
  loadEvidence: async (_: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, { paceSessions: [], weeks: [{
    weekStart: '2026-10-04', sessions: ['2026-10-05', '2026-10-07'].map((date) => ({ date, dayOfWeek: 1, label: 'x', color: red.includes(id) ? 'red' : 'green', isLong: false, plannedM: 8000 })),
  }] }])),
}));
vi.mock('@/lib/academy/pace-update-work', async (real) => ({ ...await real<object>(), loadOpenPaceUpdates: async () => [] }));
vi.mock('@/lib/academy/readiness-server', () => ({ loadReadinessInputs: async () => ({}) }));
const { buildCoachTools } = await import('@/lib/academy/coach-tools-build');
const { loadNoDataIds, loadNotConnectedIds } = await import('@/lib/academy/no-data-server');

let db: ReturnType<typeof createMemoryDb>;
const failing = (table: string) => failingReads(db.client, (t) => t === table) as never;
const run = (athlete_id: string, day: string, activity_type: string | null = 'running') => ({ id: `${athlete_id}-${day}`, athlete_id, start_time: `${day}T21:30:00Z`, activity_type });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  red = [...IDS];
  db = createMemoryDb({ schema: { athletes: ['id', 'garmin_auth', 'strava_auth', 'garmin_auth_failed_at'], athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type'] } });
  db.tables.athletes.push(...IDS.map((id) => ({
    id, garmin_auth: id === 'garmin' || id === 'stopped' ? 'x' : null, strava_auth: id === 'strava' ? 'x' : null,
    garmin_auth_failed_at: id === 'stopped' ? '2026-09-01T00:00:00Z' : null,
  })));
  db.tables.athlete_activities.push(run('byHand', '2026-09-30'), run('longAgo', '2026-09-29'), run('bare', '2026-10-12', 'strength_training'));
});

describe('loadNoDataIds', () => {
  it('only who has nothing connected and no run in the last 14 days (13 days ago counts, 14 does not, strength is not a run)', async () => {
    expect([...await loadNoDataIds(db.client as never, IDS, TODAY)].sort()).toEqual(['bare', 'longAgo']);
  });
  it('a failed read, of the connection or of the runs, is nobody', async () => {
    expect((await loadNoDataIds(failing('athletes'), IDS, TODAY)).size).toBe(0);
    expect((await loadNoDataIds(failing('athlete_activities'), IDS, TODAY)).size).toBe(0);
    expect((await loadNoDataIds({} as never, IDS, TODAY)).size).toBe(0);
  });
  it('never asks for the credential itself', async () => {
    await loadNoDataIds(db.client as never, IDS, TODAY);
    expect(JSON.stringify(db.log.filter((l) => l.table === 'athletes'))).not.toMatch(/_auth/);
  });
});

describe('loadNotConnectedIds: who is called "no watch connected"', () => {
  const watch = (athlete_id: string, over: object = {}) => ({ id: `w-${athlete_id}`, athlete_id, revoked_at: null, scheduler_authorized: true, ...over });
  it('not a runner with a live Apple Watch, who is still graded as before; a removed watch does not count', async () => {
    db = createMemoryDb({ schema: { athletes: ['id', 'garmin_auth', 'strava_auth', 'garmin_auth_failed_at'], athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type'], athlete_devices: ['id', 'athlete_id', 'revoked_at', 'scheduler_authorized'] } });
    db.tables.athletes.push(...['bare', 'apple', 'gone'].map((id) => ({ id, garmin_auth: null, strava_auth: null, garmin_auth_failed_at: null })));
    db.tables.athlete_devices.push(watch('apple'), watch('gone', { revoked_at: '2026-10-01T00:00:00Z' }));
    const ids = ['bare', 'apple', 'gone'];
    expect([...await loadNotConnectedIds(db.client as never, ids, TODAY)].sort()).toEqual(['bare', 'gone']);
    expect([...await loadNoDataIds(db.client as never, ids, TODAY)].sort()).toEqual(['apple', 'bare', 'gone']);
    expect((await loadNotConnectedIds(failing('athlete_devices'), ids, TODAY)).size).toBe(0);
  });
});

describe('the missed-week suggestion', () => {
  const missed = async (client: unknown) => (await buildCoachTools(client as never, IDS, { now: new Date(`${TODAY}T10:00:00Z`), withMissedKm: false })).missed.map((m) => m.athleteId);
  it('is made for everybody except who has nothing connected', async () => {
    expect(await missed(db.client)).toEqual(['garmin', 'strava', 'stopped', 'byHand']);
  });
  it('a failed read: as before', async () => {
    expect(await missed(failing('athletes'))).toEqual(IDS);
  });
  it('nobody missed anything: the connection is not read', async () => {
    red = [];
    await missed(db.client);
    // The club's own switches are the only thing asked: nobody's row and nobody's runs.
    expect(db.log.filter((l) => l.table !== 'feature_enablements')).toEqual([]);
  });
});

describe('the coach\'s today', () => {
  const off = (date: string) => ({ date, name: 'x', completed: false, planned: { date, name: 'x', distanceMin: 8000, distanceMax: 8000, durationSec: 2400 }, actual: null,
    distance: { plannedMin: 8000, plannedMax: 8000, actual: null }, duration: { planned: 2400, actual: null, estimated: true } });
  const reports = [['bare', 'garmin'].map((id) => ({ athleteId: id, name: id, week: { workouts: ['2026-10-11', '2026-10-12', TODAY].map(off) } }))] as unknown as AthleteAdherence[][];
  it('no streak and no missed days, and "not connected" is said instead', () => {
    const { trainees } = buildCoachBoard({ today: TODAY, reports, feedback: [], noData: new Set(['bare']) });
    const by = new Map(trainees.map((t) => [t.athleteId, t]));
    expect(by.get('bare')).toMatchObject({ reasons: [], notConnected: true });
    expect(by.get('garmin')!.reasons).toEqual([{ kind: 'missedStreak', count: 3 }]);
    expect(by.get('garmin')).not.toHaveProperty('notConnected');
    const dots = (id: string) => by.get(id)!.strip.slice(-3).map((d) => d.state);
    expect(dots('bare')).toEqual(['rest', 'rest', 'today']);
    expect(dots('garmin')).toEqual(['missed', 'missed', 'today']);
  });
});

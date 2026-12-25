import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, type ReadCall } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';

/** The smaller academy screens: a read that failed is an error or "not known", never an empty academy. */

const ME = 'boss';
let db: ReturnType<typeof createMemoryDb>;
let fails: (table: string, calls: ReadCall[]) => boolean = () => false;
const client = () => failingReads(db.client, (t, c) => fails(t, c));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client() }));
vi.mock('@/lib/academy/pairing-server', async (o) => ({
  ...(await o<typeof import('@/lib/academy/pairing-server')>()),
  requireAcademyManager: async () => ({ denied: null, caller: { athleteId: ME } }),
  visibleTraineeIds: async () => null,
}));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  requireStaffCaller: async () => ({ denied: null, caller: { athleteId: ME } }),
}));

const summary = await import('@/app/api/academy/summary/route');
const stats = await import('@/app/api/academy/stats/route');
const trends = await import('@/app/api/academy/trends/route');
const { loadCompletion } = await import('@/lib/academy/completion-server');
const { staffAthleteScope } = await import('@/lib/academy/staff-scope');
const { loadImportBoard, previewImport } = await import('@/lib/academy/sheet-import-server');

const req = (p: string) => new Request(`http://x/api/academy/${p}`);
const TIMEOUT = { code: '57014' };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fails = () => false;
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'email', 'phone', 'gender', 'coach_id', 'role', 'extra_roles', 'is_academy', 'approved', 'status', 'onboarding_status', 'created_at',
      'strava_auth', 'has_strava', 'group_id', 'academy_coach_id', 'academy_band_id', 'academy_bands', 'academy_joined_on', 'first_seen_at'],
    academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'athlete_id', 'archived_at', 'created_at', 'invited_at', 'accepted_at', 'intake'],
    academy_candidate_events: ['candidate_id', 'stage', 'occurred_at'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_bands: ['id', 'name'],
    academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'avg_hr', 'activity_id', 'excluded_reason', 'status'],
    app_settings: ['key', 'value'],
  } });
  db.tables.athletes.push({ id: 't1', name: 'Dana', email: 'dana@example.com', coach_id: COACH_ID, role: 'runner', is_academy: true, approved: true, status: 'active' });
  db.tables.academy_candidates.push({ id: 'c1', name: 'Raz', email: 'raz@example.com', created_at: '2026-12-01T08:00:00Z' });
});

describe('the summary card', () => {
  it('the funnel not read is null, not 0; no table yet is 0', async () => {
    expect((await (await summary.GET(req('summary'))).json()).inFunnel).toBe(1);
    for (const table of ['academy_candidates', 'academy_candidate_events']) {
      fails = (t) => t === table;
      expect(await (await summary.GET(req('summary'))).json()).toMatchObject({ trainees: 1, inFunnel: null });
    }
  });

  it('the roster not read is an error, not 0 trainees', async () => {
    fails = (t) => t === 'athletes';
    expect((await summary.GET(req('summary'))).status).toBe(500);
  });
});

it('stats and trends: the roster not read is an error, not an academy of nobody', async () => {
  fails = (t) => t === 'athletes';
  expect((await stats.GET(req('stats'))).status).toBe(500);
  expect((await trends.GET(req('trends'))).status).toBe(500);
});

it('completion: tests not read is an error, so nobody who has a test is asked for one', async () => {
  fails = (t) => t === 'academy_tests';
  expect(await loadCompletion(client() as never, null, '2026-12-17')).toMatchObject({ error: TIMEOUT });
});

it('an academy manager whose trainees were not read gets an error, not empty lists', async () => {
  const caller = { isSuperUser: false, athleteId: ME, role: 'academy_manager', roles: ['academy_manager'] };
  expect(await staffAthleteScope(client() as never, caller)).toEqual(new Set(['t1']));
  fails = (t) => t === 'athletes';
  await expect(staffAthleteScope(client() as never, caller)).rejects.toMatchObject(TIMEOUT);
});

describe('the import', () => {
  const row = { key: 'r1', name: 'Raz', email: 'raz@example.com', phone: null } as never;

  it('the preview: cards or accounts not read is an error, never "ready" (a second card for the same person)', async () => {
    expect(await previewImport(client() as never, [row])).toMatchObject({ ready: [], needs: [{ kind: 'has_card' }] });
    for (const table of ['academy_candidates', 'athletes']) {
      fails = (t) => t === table;
      await expect(previewImport(client() as never, [row])).rejects.toMatchObject(TIMEOUT);
    }
  });

  it('the board not read is an error, not "nobody was imported"', async () => {
    fails = (t) => t === 'academy_candidates';
    await expect(loadImportBoard(client() as never)).rejects.toMatchObject(TIMEOUT);
  });
});

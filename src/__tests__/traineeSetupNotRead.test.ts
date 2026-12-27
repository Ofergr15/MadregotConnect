import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failingReads } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/** R119-07: the coach's setup form when part of it was not read: an error, not a form that says the goal, days or test are missing. */

let db = createMemoryDb({ schema: {} });
let fails = '';
/** The card's insert loses to another open, and the read of the other one's card fails. */
let lostInsert = false;
let inserted = false;
const failsNow = (table: string, insert: boolean) => {
  if (lostInsert && table === 'academy_candidates') { inserted ||= insert; return inserted; }
  return table === fails && !insert;
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client as never, (table, calls) => failsNow(table, calls.some(([m]) => m === 'insert'))) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'coach' } }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ mayCoach: async () => true }));
const { GET } = await import('@/app/api/academy/trainee-setup/route');
const read = async () => {
  const res = await GET(new Request('http://x/api/academy/trainee-setup?athleteId=t1'));
  return { status: res.status, body: await res.json() };
};

const SCHEMA = {
  athletes: ['id', 'name', 'academy_intake', 'academy_band_id', 'coach_id'],
  academy_bands: ['id', 'name', 'active', 'pace_profile'],
  academy_candidates: ['id', 'name', 'source', 'athlete_id', 'accepted_at', 'created_at'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'status', 'excluded_reason', 'duration_sec', 'distance_m', 'notes'],
  academy_characterizations: ['candidate_id', 'goal_type', 'available_days'],
};
beforeEach(() => {
  fails = ''; lostInsert = false; inserted = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.athletes.push({ id: 't1', name: 'T', academy_intake: {}, academy_band_id: 'b1', coach_id: COACH_ID });
  db.tables.academy_bands.push({ id: 'b1', name: 'Band', active: true, pace_profile: null });
  db.tables.academy_candidates.push({ id: 'card', name: 'T', athlete_id: 't1', created_at: '2026-01-01' });
  db.tables.academy_tests.push({ id: 'x', athlete_id: 't1', test_date: '2026-11-01', protocol: '30min', status: 'approved', excluded_reason: null, duration_sec: 1800, distance_m: 7000, notes: null });
  db.tables.academy_characterizations.push({ candidate_id: 'card', goal_type: 'full', available_days: [0, 2] });
});

describe('the setup form', () => {
  it('all read: what is there', async () => {
    const { status, body } = await read();
    expect(status).toBe(200);
    expect(body).toMatchObject({ tested: true, bandId: 'b1', candidateId: 'card', bands: [{ id: 'b1' }] });
    expect(body.missing).not.toContain('goal');
  });

  it.each(Object.keys(SCHEMA))('%s not read: "could not read", and nothing is written', async (table) => {
    fails = table;
    const { status, body } = await read();
    expect(status).toBe(503);
    expect(body).toMatchObject({ code: 'unavailable' });
    expect(body).not.toHaveProperty('missing');
    expect(db.tables.academy_candidates).toHaveLength(1);
  });

  it('no card yet, and the one another open just made was not read: the same error', async () => {
    db.tables.academy_candidates.length = 0;
    lostInsert = true;
    const { status, body } = await read();
    expect(inserted).toBe(true);
    expect(status).toBe(503);
    expect(body).toMatchObject({ code: 'unavailable' });
  });

  it('a trainee who is not there: still 404', async () => {
    db.tables.athletes.length = 0;
    expect((await read()).status).toBe(404);
  });
});

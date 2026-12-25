import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { mergeAthleteRows } from '@/lib/auth/merge-athletes';
import { createMemoryDb } from './helpers/memory-db';

/** R35-03: two accounts of one trainee become one, and the academy comes along. The SQL half is migration 097. */

const [DUP, REAL, COACH, OTHER] = ['dup', 'real', 'coach', 'other'];
const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'is_academy', 'availability', 'academy_pause_reason', 'academy_track', 'academy_band_id', 'academy_joined_on', 'academy_training_since', 'academy_pace_offset_sec', 'academy_coach_id'],
  academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'state', 'version'],
  plan_push_status: ['version_id', 'athlete_id', 'state'],
  academy_week_moment_receipts: ['moment_id', 'athlete_id', 'read_at'],
  academy_week_moments: ['id', 'notes'],
};
const TRAINEE = {
  id: DUP, is_academy: true, availability: 'injured', academy_pause_reason: 'x', academy_track: 'online',
  academy_band_id: 'band-7', academy_joined_on: '2026-03-01', academy_training_since: '2025-01-01', academy_pace_offset_sec: 10, academy_coach_id: COACH,
};
const NONE = { availability: 'active', academy_pause_reason: null, academy_track: null, academy_band_id: null, academy_joined_on: null, academy_training_since: null, academy_pace_offset_sec: null, academy_coach_id: null };

function world(real: Record<string, unknown> = {}, schema = SCHEMA) {
  const db = createMemoryDb({ schema });
  db.tables.athletes.push({ ...TRAINEE }, { id: REAL, is_academy: false, ...NONE, ...real });
  const rpc = vi.fn(async () => {
    // What 097 does: the flag, the rows with a foreign key, and the row itself goes.
    const row = db.tables.athletes.find((a) => a.id === REAL)!;
    row.is_academy = row.is_academy || db.tables.athletes.some((a) => a.id === DUP && a.is_academy);
    for (const l of db.tables.academy_trainee_coaches ?? []) if (l.athlete_id === DUP) l.athlete_id = REAL;
    db.tables.athletes = db.tables.athletes.filter((a) => a.id !== DUP);
    return { data: { merged: true }, error: null };
  });
  const client = Object.assign(db.client, { rpc }) as unknown as SupabaseClient;
  const merge = () => mergeAthleteRows(client, { duplicateId: DUP, realId: REAL, reason: 'test' });
  return { db, rpc, client, merge, real: () => db.tables.athletes.find((a) => a.id === REAL)! };
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {}); });

describe('the academy columns', () => {
  it('come along when the row that stays has none, and the lead coach with their link', async () => {
    const w = world();
    w.db.tables.academy_trainee_coaches.push({ athlete_id: DUP, coach_id: COACH });
    expect(await w.merge()).toEqual({ merged: true });
    expect(w.real()).toMatchObject({ is_academy: true, academy_band_id: 'band-7', academy_joined_on: '2026-03-01', academy_training_since: '2025-01-01', academy_pace_offset_sec: 10, academy_coach_id: COACH });
  });
  it('a coach with no link to them is not named lead', async () => {
    const w = world();
    await w.merge();
    expect(w.real().academy_coach_id).toBeNull();
    expect(w.real().academy_band_id).toBe('band-7');
  });
  it('never replace what the row that stays has, nor the paces of somebody already in the academy', async () => {
    const w = world({ is_academy: true, academy_band_id: 'band-4', academy_joined_on: '2026-09-01' });
    await w.merge();
    expect(w.real()).toMatchObject({ academy_band_id: 'band-4', academy_joined_on: '2026-09-01', academy_pace_offset_sec: null, academy_training_since: '2025-01-01' });
  });
  it('leave the pause and the online track where they were', async () => {
    const w = world();
    await w.merge();
    expect(w.real()).toMatchObject({ availability: 'active', academy_pause_reason: null, academy_track: null });
  });
  it('somebody who is not in the academy brings nothing', async () => {
    const w = world();
    w.db.tables.athletes[0].is_academy = false;
    await w.merge();
    expect(w.real()).toMatchObject({ is_academy: false, academy_band_id: null, academy_joined_on: null });
  });
});

describe('the weeks a coach built', () => {
  const v = (id: string, week_start: string, state: string, athlete_id: string | null = DUP) => ({ id, week_start, state, athlete_id, version: 1 });
  const owner = (w: ReturnType<typeof world>) => Object.fromEntries(w.db.tables.weekly_plan_versions.map((r) => [r.id, r.athlete_id]));

  it('move, except one waiting to be published and a week the row that stays has', async () => {
    const w = world();
    w.db.tables.weekly_plan_versions.push(
      v('sent', '2026-12-06', 'published'), v('older', '2026-12-06', 'superseded'), v('draft', '2026-12-13', 'draft'),
      v('waiting', '2026-12-20', 'scheduled'), v('clash', '2026-11-29', 'published'), v('own', '2026-11-29', 'published', REAL),
      v('club', '2026-12-06', 'published', null), v('someone', '2026-12-06', 'published', OTHER),
    );
    await w.merge();
    expect(owner(w)).toEqual({ sent: REAL, older: REAL, draft: REAL, waiting: DUP, clash: DUP, own: REAL, club: null, someone: OTHER });
  });
});

describe('a send to the watch that waits for another try', () => {
  it('keeps its week where it is, whoever the line is on; a finished one does not', async () => {
    const w = world();
    const week = (id: string, week_start: string) => w.db.tables.weekly_plan_versions.push({ id, week_start, state: 'published', athlete_id: DUP, version: 1 });
    week('retry', '2026-12-06'); week('claimed', '2026-12-13'); week('done', '2026-12-20');
    w.db.tables.plan_push_status.push({ version_id: 'retry', athlete_id: REAL, state: 'backoff' }, { version_id: 'claimed', athlete_id: DUP, state: 'pending' }, { version_id: 'done', athlete_id: DUP, state: 'sent' });
    await w.merge();
    expect(Object.fromEntries(w.db.tables.weekly_plan_versions.map((r) => [r.id, r.athlete_id]))).toEqual({ retry: DUP, claimed: DUP, done: REAL });
  });
});

describe('the week messages', () => {
  it('move with their read mark and the personal line; one both rows got stays', async () => {
    const w = world();
    w.db.tables.academy_week_moment_receipts.push(
      { moment_id: 'm1', athlete_id: DUP, read_at: 'r' }, { moment_id: 'm2', athlete_id: DUP, read_at: null }, { moment_id: 'm2', athlete_id: REAL, read_at: 'r2' },
    );
    w.db.tables.academy_week_moments.push({ id: 'm1', notes: { [DUP]: 'line', [OTHER]: 'theirs' } }, { id: 'm2', notes: {} });
    await w.merge();
    expect(w.db.tables.academy_week_moment_receipts).toEqual([
      { moment_id: 'm1', athlete_id: REAL, read_at: 'r' }, { moment_id: 'm2', athlete_id: DUP, read_at: null }, { moment_id: 'm2', athlete_id: REAL, read_at: 'r2' },
    ]);
    expect(w.db.tables.academy_week_moments[0].notes).toEqual({ [REAL]: 'line', [OTHER]: 'theirs' });
  });
});

describe('when something does not work', () => {
  it('the academy cannot be read → no merge, and nothing changes', async () => {
    const w = world();
    const from = w.client.from.bind(w.client);
    const down = { select: () => ({ in: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) };
    const client = Object.assign(Object.create(w.client), { from: (t: string) => (t === 'athletes' ? down : from(t)), rpc: w.rpc }) as SupabaseClient;
    expect(await mergeAthleteRows(client, { duplicateId: DUP, realId: REAL, reason: 'test' })).toEqual({ merged: false, error: 'timeout' });
    expect(w.rpc).not.toHaveBeenCalled();
  });
  it('the merge is refused → nothing is carried', async () => {
    const w = world();
    w.db.tables.weekly_plan_versions.push({ id: 'sent', week_start: '2026-12-06', state: 'published', athlete_id: DUP, version: 1 });
    w.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'refusing' } } as never);
    expect(await w.merge()).toEqual({ merged: false, error: 'refusing' });
    expect(w.real().academy_band_id).toBeNull();
    expect(w.db.tables.weekly_plan_versions[0].athlete_id).toBe(DUP);
  });
  it('a database without these tables and columns still merges', async () => {
    const w = world({}, { athletes: ['id', 'is_academy'] });
    expect(await w.merge()).toEqual({ merged: true });
  });
});

import { describe, it, expect } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { APP_URL, COACH_ID } from '@/lib/constants';
import { loadMigrationBoard } from '@/lib/academy/migration-server';

/**
 * The move-in board's read (src/lib/academy/migration-server.ts): every 'existing' candidate card,
 * joined to its athlete, tests, questionnaire and plans, turned into board rows and sorted
 * stuck-first. The row rules themselves are pinned in academyMigrationBoard.test.ts.
 */

const TODAY = '2026-12-18';
const SCHEMA = {
  academy_candidates: ['id', 'athlete_id', 'source'],
  athletes: ['id', 'name', 'avatar_url', 'status', 'is_academy', 'garmin_auth', 'strava_auth', 'academy_joined_on', 'invite_token', 'phone', 'email', 'coach_id'],
  academy_tests: ['athlete_id', 'test_date', 'protocol', 'status', 'excluded_reason', 'duration_sec', 'distance_m'],
  academy_characterizations: ['candidate_id', 'available_days', 'weekly_km'],
  weekly_plans: ['athlete_id'],
};
const makeDb = (schema: Record<string, string[]> = SCHEMA) => createMemoryDb({ schema });

/** One moved-in trainee: a card, an athlete row, and whatever facts `over` adds. */
function trainee(db: ReturnType<typeof makeDb>, over: {
  name?: string; status?: string; watch?: boolean; test?: 'approved' | 'pending' | 'old' | '2000m' | null;
  answered?: boolean; week?: boolean; movedOn?: string | null; isAcademy?: boolean; token?: string | null;
} = {}) {
  const id = uid(), card = uid();
  db.tables.academy_candidates.push({ id: card, athlete_id: id, source: 'existing' });
  db.tables.athletes.push({
    id, name: over.name ?? 'Runner', avatar_url: null, status: over.status ?? 'active', is_academy: over.isAcademy ?? true,
    garmin_auth: over.watch === false ? null : { token: 'g' }, strava_auth: null,
    academy_joined_on: over.movedOn === undefined ? '2026-12-01' : over.movedOn, invite_token: over.token ?? null,
    phone: '0500000000', email: 'r@x.com', coach_id: COACH_ID,
  });
  const t = over.test === undefined ? 'approved' : over.test;
  if (t) {
    db.tables.academy_tests.push({
      athlete_id: id, test_date: t === 'old' ? '2026-01-01' : '2026-12-05', protocol: t === '2000m' ? '2000m' : '30min',
      status: t === 'pending' ? 'pending' : 'approved', excluded_reason: null, duration_sec: t === '2000m' ? 480 : 1800, distance_m: t === '2000m' ? 2000 : 6000,
    });
  }
  if (over.answered !== false) db.tables.academy_characterizations.push({ candidate_id: card, available_days: [1, 3], weekly_km: 30 });
  if (over.week !== false) db.tables.weekly_plans.push({ athlete_id: id });
  return { id, card };
}

describe('loadMigrationBoard', () => {
  it('a trainee with every step done is a "done" row carrying their contact fields', async () => {
    const db = makeDb();
    const { id } = trainee(db, { name: 'Dana' });
    const rows = await loadMigrationBoard(db.client, TODAY);
    expect(rows).toEqual([{
      at: 6, step: 'done', owner: null, daysSinceMove: 17, stuck: false,
      athleteId: id, name: 'Dana', avatarUrl: null, phone: '0500000000', email: 'r@x.com', inviteUrl: null,
    }]);
  });

  it('only cards from the "existing" source are on the board', async () => {
    const db = makeDb();
    trainee(db);
    const other = uid();
    db.tables.athletes.push({ id: other, name: 'New', is_academy: true, coach_id: COACH_ID });
    db.tables.academy_candidates.push({ id: uid(), athlete_id: other, source: 'instagram' }, { id: uid(), athlete_id: null, source: 'existing' });
    expect(await loadMigrationBoard(db.client, TODAY)).toHaveLength(1);
  });

  it('nobody to show: no reads past the cards', async () => {
    const db = makeDb();
    db.tables.academy_candidates.push({ id: uid(), athlete_id: null, source: 'existing' });
    expect(await loadMigrationBoard(db.client, TODAY)).toEqual([]);
    expect(db.log.map(l => l.table)).toEqual(['academy_candidates']);
  });

  it('a cards read error is an empty board', async () => {
    const db = makeDb({ ...SCHEMA, academy_candidates: ['id'] });
    expect(await loadMigrationBoard(db.client, TODAY)).toEqual([]);
  });

  it('an athlete no longer in the academy is dropped', async () => {
    const db = makeDb();
    trainee(db, { isAcademy: false });
    expect(await loadMigrationBoard(db.client, TODAY)).toEqual([]);
  });

  it('invited and not opened: at "joined" with their invite link', async () => {
    const db = makeDb();
    trainee(db, { status: 'invited', token: 'tok123' });
    const [r] = await loadMigrationBoard(db.client, TODAY);
    expect(r).toMatchObject({ step: 'joined', owner: 'trainee', inviteUrl: `${APP_URL}/join/tok123` });
  });

  it('an invite link only for an invited row with a token', async () => {
    const db = makeDb();
    trainee(db, { status: 'invited', token: null });
    trainee(db, { status: 'active', token: 'tok' });
    const rows = await loadMigrationBoard(db.client, TODAY);
    expect(rows.map(r => r.inviteUrl)).toEqual([null, null]);
  });

  it('a Strava-only trainee has a watch', async () => {
    const db = makeDb();
    const { id } = trainee(db, { watch: false });
    db.tables.athletes.find(a => a.id === id)!.strava_auth = { token: 's' };
    const [r] = await loadMigrationBoard(db.client, TODAY);
    expect(r.step).toBe('done');
  });

  it('maps the test state onto the board: pending is the coach\'s, old and other protocols are "none"', async () => {
    const db = makeDb();
    trainee(db, { name: 'P', test: 'pending', movedOn: TODAY });
    trainee(db, { name: 'O', test: 'old', movedOn: TODAY });
    trainee(db, { name: 'X', test: '2000m', movedOn: TODAY });
    trainee(db, { name: 'N', test: null, movedOn: TODAY });
    const byName = Object.fromEntries((await loadMigrationBoard(db.client, TODAY)).map(r => [r.name, r]));
    expect(byName.P).toMatchObject({ step: 'test', owner: 'coach' });
    expect(byName.O).toMatchObject({ step: 'test', owner: 'trainee' });
    expect(byName.X).toMatchObject({ step: 'test', owner: 'trainee' });
    expect(byName.N).toMatchObject({ step: 'test', owner: 'trainee' });
  });

  it('the questionnaire counts only with both days and weekly km', async () => {
    const db = makeDb();
    const a = trainee(db, { name: 'A', answered: false });
    const b = trainee(db, { name: 'B', answered: false });
    trainee(db, { name: 'C', answered: false });
    db.tables.academy_characterizations.push(
      { candidate_id: a.card, available_days: [], weekly_km: 20 },
      { candidate_id: b.card, available_days: [2], weekly_km: null },
    );
    const rows = await loadMigrationBoard(db.client, TODAY);
    expect(rows.every(r => r.step === 'questions')).toBe(true);
  });

  it('no personal week yet: the coach\'s move', async () => {
    const db = makeDb();
    trainee(db, { week: false });
    const [r] = await loadMigrationBoard(db.client, TODAY);
    expect(r).toMatchObject({ step: 'firstWeek', owner: 'coach', stuck: false });
  });

  it('sorts stuck first, then by step, then by name', async () => {
    const db = makeDb();
    trainee(db, { name: 'Zed done' });
    trainee(db, { name: 'Bob watch fresh', watch: false, movedOn: TODAY });
    trainee(db, { name: 'Amy watch fresh', watch: false, movedOn: TODAY });
    trainee(db, { name: 'Yael stuck test', test: null, movedOn: '2026-12-01' });
    trainee(db, { name: 'Eli stuck watch', watch: false, movedOn: '2026-12-01' });
    const rows = await loadMigrationBoard(db.client, TODAY);
    expect(rows.map(r => r.name)).toEqual(['Eli stuck watch', 'Yael stuck test', 'Amy watch fresh', 'Bob watch fresh', 'Zed done']);
    expect(rows.slice(0, 2).every(r => r.stuck)).toBe(true);
  });

  it('a side read that fails reads as "not done", not as a crash', async () => {
    const { academy_tests: _t, weekly_plans: _w, academy_characterizations: _c, ...rest } = SCHEMA;
    const db = makeDb(rest);
    db.tables.academy_candidates.push({ id: uid(), athlete_id: 'a1', source: 'existing' });
    db.tables.athletes.push({ id: 'a1', name: 'Solo', status: 'active', is_academy: true, garmin_auth: {}, coach_id: COACH_ID, academy_joined_on: TODAY });
    const [r] = await loadMigrationBoard(db.client, TODAY);
    expect(r).toMatchObject({ step: 'test', athleteId: 'a1' });
  });

  it('an athletes read error is an empty board', async () => {
    const { athletes: _a, ...rest } = SCHEMA;
    const db = makeDb(rest);
    db.tables.academy_candidates.push({ id: uid(), athlete_id: 'a1', source: 'existing' });
    expect(await loadMigrationBoard(db.client, TODAY)).toEqual([]);
  });

  // A timeout is not "nobody is moving in", nor "no test yet": the page then says it could not load, and nobody is reminded.
  it.each(['academy_candidates', 'athletes', 'academy_tests', 'academy_characterizations', 'weekly_plans'])('%s could not be read: thrown, not shown as empty', async (table) => {
    const db = makeDb();
    trainee(db);
    const from = db.client.from;
    db.client.from = (t: string) => {
      const q = from(t);
      if (t === table) q.then = (ok: (x: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok, bad);
      return q;
    };
    await expect(loadMigrationBoard(db.client, TODAY)).rejects.toMatchObject({ code: '57014' });
  });

  it('only athletes of this club are read', async () => {
    const db = makeDb();
    const { id } = trainee(db);
    db.tables.athletes.find(a => a.id === id)!.coach_id = uid();
    expect(await loadMigrationBoard(db.client, TODAY)).toEqual([]);
  });

  it('no move-in date: no days count and never stuck', async () => {
    const db = makeDb();
    trainee(db, { watch: false, movedOn: null });
    const [r] = await loadMigrationBoard(db.client, TODAY);
    expect(r).toMatchObject({ step: 'watch', daysSinceMove: null, stuck: false });
  });

  // One weekly_plans row per athlete per week: past 1,000 rows, whoever was cut off read as "no personal week yet"
  // and landed back on the coach's queue.
  it('a trainee whose plans fall past the 1000-row cap still has a first week', async () => {
    const db = createMemoryDb({ schema: SCHEMA, maxRows: 1000 });
    const a = trainee(db, { name: 'Many weeks' });
    for (let i = 1; i < 1000; i++) db.tables.weekly_plans.push({ athlete_id: a.id });
    trainee(db, { name: 'One week' });
    const rows = await loadMigrationBoard(db.client, TODAY);
    expect(rows.find(r => r.name === 'One week')!.step).toBe('done');
  });
});

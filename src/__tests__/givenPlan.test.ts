import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { isGivenPlan, plansForRunner, splitGivenPlans } from '@/lib/plans/given-plan';
import { publishedByWeek, publishedForRunner, publishedOf } from '@/lib/plans/published-week';

/** The one rule for "was this week given to the runner" (S30). */
const row = (id: string, status: string | null, manual = false) => ({ id, status, parsed_workouts: { workouts: [], ...(manual ? { manual: true } : {}) } });
const none = new Set<string>();

function dbWith(versions: Array<{ plan_id: string; state: string }>) {
  const db = createMemoryDb({ schema: {
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'], weekly_plans: ['id', 'coach_id', 'week_start_date', 'athlete_id', 'status', 'parsed_workouts', 'created_at'],
    workout_deliveries: ['plan_id', 'created_at'], activity_plan_matches: ['weekly_plan_id', 'workout_key'], app_settings: ['key', 'value'],
  } });
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  db.tables.weekly_plan_versions.push(...versions);
  // A week by hand asks whether the club's week is published (by-hand.ts), so its week has to be known.
  db.tables.weekly_plans.push({ id: 'hand', week_start_date: '2026-12-20', athlete_id: 'r' });
  return db;
}

describe('isGivenPlan', () => {
  it('sent, or written by hand, or with a published version', () => {
    expect(isGivenPlan(row('a', 'pushed'), none)).toBe(true);
    expect(isGivenPlan(row('a', 'partial'), none)).toBe(true);
    expect(isGivenPlan(row('a', 'draft', true), none)).toBe(true);
    expect(isGivenPlan(row('a', 'draft'), new Set(['a']))).toBe(true);
  });
  it('a draft with none of these is not, nor a row with no status', () => {
    expect(isGivenPlan(row('a', 'draft'), new Set(['b']))).toBe(false);
    expect(isGivenPlan(row('a', null), none)).toBe(false);
  });
});

describe('splitGivenPlans', () => {
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { log = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { log.mockRestore(); });
  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

  it('a version that was published counts unless the week was taken back, and the order of the rows is kept', async () => {
    const db = dbWith([
      { plan_id: 'edited', state: 'superseded' }, { plan_id: 'edited', state: 'published' },
      { plan_id: 'pulled', state: 'unpublished' }, { plan_id: 'later', state: 'scheduled' },
    ]);
    const rows = [row('new', 'draft'), row('edited', 'draft'), row('pulled', 'draft'), row('sent', 'pushed'), row('later', 'draft'), row('hand', 'draft', true)];
    const r = await splitGivenPlans(db.client as never, rows);
    expect(ids(r.given)).toEqual(['edited', 'sent', 'hand']);
    expect(ids(r.dropped)).toEqual(['new', 'pulled', 'later']);
  });

  it('no draft to ask about: no read', async () => {
    const db = dbWith([]);
    const rows = [row('sent', 'pushed')];
    expect(await splitGivenPlans(db.client as never, rows)).toEqual({ given: rows, dropped: [], unread: [] });
    expect(db.log).toHaveLength(0);
  });

  it('a week by hand: given, and the club\'s week is the only thing asked about', async () => {
    const db = dbWith([]);
    const rows = [row('sent', 'pushed'), { ...row('hand', 'draft', true), week_start_date: '2026-12-20', athlete_id: 'r' }];
    expect(await splitGivenPlans(db.client as never, rows)).toEqual({ given: rows, dropped: [], unread: [] });
    expect(db.log.map((q) => q.table)).toEqual(['weekly_plans']);
  });

  it('a failed read: the draft and the week by hand are unread, not dropped, and the log has the count and no id', async () => {
    const db = createMemoryDb({ schema: {} });
    const rows = [row('draft-id', 'draft'), row('sent', 'pushed'), row('hand', 'draft', true)];
    const r = await splitGivenPlans(db.client as never, rows);
    expect(ids(r.given)).toEqual(['sent']);
    expect(ids(r.dropped)).toEqual([]);
    expect(ids(r.unread)).toEqual(['draft-id', 'hand']);
    expect(JSON.stringify(log.mock.calls)).not.toContain('draft-id');
  });
});

describe('a draft with no version of its own', () => {
  const WEEK = '2026-12-20';
  const CLUB = { id: 'p', status: 'draft', week_start_date: WEEK, athlete_id: null as string | null, parsed_workouts: { workouts: [] } as unknown };
  const SCHEMA = {
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'], weekly_plans: ['id', 'week_start_date', 'athlete_id'],
    workout_deliveries: ['plan_id', 'status', 'created_at'], activity_plan_matches: ['weekly_plan_id', 'workout_key'], app_settings: ['key', 'value'],
  };
  let db: ReturnType<typeof createMemoryDb>;
  let files: string[];
  const given = async (r: Partial<typeof CLUB> = {}) => (await splitGivenPlans(db.client as never, [{ ...CLUB, ...r }])).given.length === 1;
  const sends = (...ok: boolean[]) => db.tables.app_settings.push({ key: 'week_watch_results', value: JSON.stringify({ [WEEK]: { at: '', by: '', runners: Object.fromEntries(ok.map((o, i) => [`r${i}`, { name: '', ok: o, at: '' }])) } }) });
  const version = (v: Record<string, unknown>) => db.tables.weekly_plan_versions.push({ week_start: WEEK, athlete_id: null, ...v });
  beforeEach(() => {
    db = createMemoryDb({ schema: SCHEMA });
    files = [];
    Object.assign(db.client, { storage: { from: () => ({ list: async (dir: string) => ({ data: files.filter((f) => f.startsWith(`${dir}/`)), error: null }) }) } });
  });

  it.each(['pushed', 'partial'])('%s, the versions table empty or not there, no other trace: sent by its status alone, with no read', async (status) => {
    const club = [{ ...CLUB, status }];
    const own = [{ ...CLUB, status, athlete_id: 't1' }];
    for (const gone of [false, true]) {
      if (gone) delete (db.tables as Record<string, unknown>).weekly_plan_versions;
      expect(await splitGivenPlans(db.client as never, club)).toEqual({ given: club, dropped: [], unread: [] });
      expect(await plansForRunner(db.client as never, own, 't1')).toEqual(own);
      expect(await publishedOf(db.client as never, WEEK, club)).toEqual({ parsed: CLUB.parsed_workouts });
      expect((await publishedByWeek(db.client as never, club, 'test')).get(WEEK)?.parsed_workouts).toEqual(CLUB.parsed_workouts);
      expect(await publishedForRunner(db.client as never, club, 't1')).toEqual(club);
    }
    expect(db.log).toHaveLength(0);
  });

  it('no trace of a send: hidden', async () => {
    expect(await given()).toBe(false);
    expect(await given({ athlete_id: 't1' })).toBe(false);
  });

  it.each<[string, () => unknown, Partial<typeof CLUB>?]>([
    ['a delivery, a failed one too', () => db.tables.workout_deliveries.push({ plan_id: 'p', status: 'failed' })],
    ['a matched run', () => db.tables.activity_plan_matches.push({ weekly_plan_id: 'p', workout_key: 'k1' })],
    ['a board on the row', () => {}, { parsed_workouts: { group1: { workouts: [{ clipboardImageUrl: 'https://x/b.png' }] } } }],
    ['the boards\' files, after an edit dropped them from the row', () => files.push('weekly-plans/p/day-0-1')],
    ['the week\'s send record (the row was deleted and written again)', () => sends(true, true)],
    ['a published version of the same week with the deleted row\'s id', () => version({ plan_id: 'old', state: 'published' })],
    ['a version already replaced', () => version({ plan_id: 'p', state: 'superseded', published_at: '2' })],
  ])('%s: given', async (_name, trace, row) => {
    trace();
    expect(await given(row)).toBe(true);
  });

  it('what is not a trace of THIS week: another plan\'s delivery, one runner\'s send, a trainee\'s version, a trainee\'s copy of a board', async () => {
    db.tables.workout_deliveries.push({ plan_id: 'other', status: 'success' });
    sends(true, false);
    version({ plan_id: 'other', state: 'published', athlete_id: 't1' });
    version({ plan_id: 'x', state: 'scheduled' });
    expect(await given()).toBe(false);
    expect(await given({ athlete_id: 't2', parsed_workouts: { workouts: [{ clipboardImageUrl: 'https://x/b.png' }] } })).toBe(false);
  });

  it('taken back by the coach: hidden whatever is on the watches, until it is sent again', async () => {
    version({ plan_id: 'p', state: 'superseded', published_at: '2026-12-19T10:00:00Z' });
    version({ plan_id: 'p', state: 'unpublished', published_at: '2026-12-19T12:00:00Z' });
    db.tables.workout_deliveries.push({ plan_id: 'p', status: 'success' });
    expect(await given()).toBe(false);
    version({ plan_id: 'p', state: 'superseded', published_at: '2026-12-20T08:00:00Z' });
    expect(await given()).toBe(true);
  });

  it('one trace that can\'t be read does not hide another that says sent', async () => {
    delete (db.tables as Record<string, unknown>).activity_plan_matches;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await given()).toBe(false);
    db.tables.workout_deliveries.push({ plan_id: 'p', status: 'success' });
    expect(await given()).toBe(true);
    vi.restoreAllMocks();
  });

  it('a caller that did not select the week and the reader gets them read', async () => {
    db.tables.weekly_plans.push({ id: 'p', week_start_date: WEEK, athlete_id: null });
    version({ plan_id: 'old', state: 'published' });
    expect((await splitGivenPlans(db.client as never, [{ id: 'p', status: 'draft', parsed_workouts: {} }])).given).toHaveLength(1);
  });

  describe('taken back at a known time', () => {
    const BACK = '2026-12-19T12:00:00Z';
    const LATER = '2026-12-19T15:00:00Z';
    beforeEach(() => { version({ plan_id: 'p', state: 'unpublished', published_at: '2026-12-19T10:00:00Z', source: { takenBackAt: BACK } }); });

    // None of them keeps when its send started: one still running at the take-back finishes later.
    it.each<[string, () => unknown, Partial<typeof CLUB>?]>([
      ['a delivery that succeeded', () => db.tables.workout_deliveries.push({ plan_id: 'p', status: 'success', created_at: LATER })],
      ['a delivery that failed', () => db.tables.workout_deliveries.push({ plan_id: 'p', status: 'failed', created_at: LATER })],
      ['the week\'s send record', () => sends(true, true)],
      ['boards drawn', () => files.push('weekly-plans/p/day-0-1')],
      ['a board on the row', () => {}, { parsed_workouts: { group1: { workouts: [{ clipboardImageUrl: 'https://x/b.png' }] } } }],
      ['a matched run', () => db.tables.activity_plan_matches.push({ weekly_plan_id: 'p', workout_key: 'k1' })],
    ])('%s after it: still taken back', async (_n, trace, r) => {
      trace();
      expect(await given(r)).toBe(false);
    });

    it('only the version of a send that started after it gives the week back', async () => {
      version({ plan_id: 'p', state: 'superseded', published_at: '2026-12-19T11:00:00Z' });
      expect(await given()).toBe(false);
      version({ plan_id: 'p', state: 'superseded', published_at: LATER });
      expect(await given()).toBe(true);
    });
  });

  it('only the readers of the rows are asked about, and every page is read', async () => {
    db = createMemoryDb({ schema: SCHEMA, maxRows: 1000 });
    for (let i = 0; i < 1500; i++) version({ id: `t${String(i).padStart(5, '0')}`, plan_id: `x${i}`, athlete_id: `t${i}`, state: 'published' });
    for (let i = 0; i < 1100; i++) version({ id: `u${String(i).padStart(5, '0')}`, plan_id: 'old', state: 'unpublished', published_at: '2026-12-01' });
    version({ id: 'z', plan_id: 'old', state: 'superseded', published_at: '2026-12-02' });
    expect(await given()).toBe(true);
    const reads = db.log.filter((q) => q.table === 'weekly_plan_versions').map((q) => q.filters.join(' '));
    expect(reads.every((f) => /plan_id=in|athlete_id=is\.null/.test(f))).toBe(true);
    db.log.length = 0;
    await given({ athlete_id: 'nobody' });
    expect(db.log.filter((q) => q.table === 'weekly_plan_versions').every((q) => /plan_id=in|athlete_id=in\.\(nobody\)/.test(q.filters.join(' ')))).toBe(true);
  });

  it.each([['never taken back', false], ['taken back', true]])('the versions can\'t be read, the week %s: unread, whatever else says it was sent', async (_n, back) => {
    if (back) version({ plan_id: 'p', state: 'unpublished', published_at: '2026-12-19T10:00:00Z', source: { takenBackAt: '2026-12-19T12:00:00Z' } });
    db.tables.workout_deliveries.push({ plan_id: 'p', status: 'success', created_at: '2026-12-19T10:00:00Z' });
    db.tables.activity_plan_matches.push({ weekly_plan_id: 'p', workout_key: 'k1' });
    files.push('weekly-plans/p/day-0-1');
    sends(true, true);
    expect(await given()).toBe(!back);
    delete (db.tables as Record<string, unknown>).weekly_plan_versions;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await splitGivenPlans(db.client as never, [CLUB])).toMatchObject({ given: [], dropped: [], unread: [CLUB] });
    vi.restoreAllMocks();
  });

  it('its week and reader can\'t be read: unread, unless its own version is live', async () => {
    delete (db.tables as Record<string, unknown>).weekly_plans;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const bare = { id: 'p', status: 'draft', parsed_workouts: {} };
    const split = () => splitGivenPlans(db.client as never, [bare]);
    db.tables.workout_deliveries.push({ plan_id: 'p', status: 'success' });
    expect((await split()).unread).toEqual([bare]);
    // The same week may have been taken back under another row's id.
    version({ plan_id: 'p', state: 'superseded', published_at: '2026-12-19T10:00:00Z' });
    expect((await split()).unread).toEqual([bare]);
    version({ plan_id: 'p', state: 'published', published_at: '2026-12-19T11:00:00Z' });
    expect((await split()).given).toEqual([bare]);
    vi.restoreAllMocks();
  });
});

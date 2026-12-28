import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { addDaysToDateStr, planWeekStartOf } from '@/lib/utils';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * `academy_no_plan_said` (off): a trainee with no club group and no week of their own is not counted by the club's workouts in the
 * staff's list and in the graded week a page shows. The club-week rule itself stays off here, as in production. Invented people.
 */
const NAMES = { alone: 'Alone', race: 'Race', draft: 'Draft', timed: 'Timed', own: 'Own', pack: 'Pack' } as const;
type Key = keyof typeof NAMES;
const ID = Object.fromEntries(Object.keys(NAMES).map((k) => [k, uid()])) as Record<Key, string>;
const [COACH, GROUP] = [uid(), uid()];
const caller = { athleteId: COACH, isStaff: true, isSuperUser: true, email: '', role: 'admin', roles: ['admin'], viewingAsBy: null };
const verified = async () => ({ denied: null, caller });
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()), resolveVerifiedCaller: () => verified(), requireCallerForAthlete: () => verified(),
}));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/pairing-server')>()), mayCoach: async () => true, visibleTraineeIds: async () => null,
}));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables)
  .map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const WEEK = addDaysToDateStr(planWeekStartOf(), -7);
const at = (day: number) => addDaysToDateStr(WEEK, day);
const week = (name: string) => ({
  workouts: Array.from({ length: 5 }, (_, d) => ({
    dayOfWeek: d, name: `${name} ${d}`, description: '', workoutKey: `day-${d}-part-1-single`, distanceMinKm: 10, distanceMaxKm: 10,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 300 }],
  })),
});
const plan = (athleteId: string | null, parsed: object, status = 'pushed') => db.tables.weekly_plans.push({
  id: uid(), coach_id: COACH_ID, athlete_id: athleteId, week_start_date: WEEK, status, created_at: `${at(-1)}T10:00:00Z`, parsed_workouts: parsed,
});
/** As the editor keeps it (lib/plan-builder/server `saveDraft`): no weekly_plans row. */
const version = (athleteId: string | null, state: string, publishedAt: string | null = state === 'published' ? `${at(-1)}T11:00:00Z` : null) => db.tables.weekly_plan_versions.push({
  id: uid(), athlete_id: athleteId, week_start: WEEK, version: 1, state, published_at: publishedAt, body: week('Draft'), created_at: `${at(-1)}T10:00:00Z`,
});
const run = (athleteId: string, day: number) => db.tables.athlete_activities.push({
  id: uid(), athlete_id: athleteId, start_time: `${at(day)}T06:00:00Z`, distance: 10000, duration: 3000, moving_duration: 3000, average_pace: 300,
  activity_type: 'running', source: 'garmin', garmin_activity_id: db.tables.athlete_activities.length + 1, laps: [],
});
const turn = (on: boolean) => {
  db.tables.feature_enablements.length = 0;
  if (on) db.tables.feature_enablements.push({ id: uid(), feature: 'academy_no_plan_said', scope_type: 'club', scope_id: '*', enabled: true });
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: GROUP, name: 'Group 1', coach_id: COACH_ID });
  for (const k of Object.keys(NAMES) as Key[]) {
    db.tables.athletes.push({ id: ID[k], name: NAMES[k], coach_id: COACH_ID, status: 'active', approved: true, created_at: '2025-01-01T00:00:00Z', garmin_auth: { t: 1 },
      has_garmin: true, academy_coach_id: COACH, role: 'runner', is_academy: true, group_id: k === 'pack' ? GROUP : null });
    run(ID[k], 1);
    run(ID[k], 5);   // a day with nothing planned
  }
  db.tables.athletes.push({ id: COACH, name: 'Coach', coach_id: COACH_ID, status: 'active', approved: true, role: 'admin', is_academy: false, group_id: null });
  plan(null, week('Club'));
  plan(ID.own, week('Own'));
  version(ID.draft, 'draft');
  version(ID.timed, 'scheduled');
  version(ID.alone, 'superseded');
  version(null, 'draft');   // the club's own draft is nobody's
  plan(ID.race, { manual: true, workouts: [] });
  turn(false);
});

type Member = { athleteId: string; plannedCount: number; completedCount: number; completionRate: number | null; attention: string[]; weekRuns: number; weekDraft?: boolean };
type Graded = { athleteId: string; noPlan?: true; week: { plannedCount: number; workouts: unknown[]; unmatched?: Array<{ id: string; date: string }> } };
const members = async () => {
  const { GET } = await import('@/app/api/academy/members/route');
  return (await (await GET(new Request(`http://x/api/academy/members?weekStart=${WEEK}`))).json()) as { members: Member[] };
};
const adherence = async (q = '') => {
  const { GET } = await import('@/app/api/academy/adherence/route');
  return (await (await GET(new Request(`http://x/api/academy/adherence?weekStart=${WEEK}${q}`))).json()) as { athletes: Graded[] };
};
const by = <T extends { athleteId: string }>(rows: T[], k: Key) => rows.find((r) => r.athleteId === ID[k])!;
const NO_PLAN: Key[] = ['alone', 'race'];
const REST: Key[] = ['draft', 'timed', 'own', 'pack'];

beforeAll(async () => {
  await import('@/app/api/academy/members/route');
  await import('@/app/api/academy/adherence/route');
}, 120_000);

describe('academy_no_plan_said', () => {
  it('off: the club\'s week is counted for somebody with no pack, as today', async () => {
    const m = by((await members()).members, 'alone');
    expect(m).toMatchObject({ plannedCount: 5, completedCount: 1 });
    expect(m.attention).not.toContain('no_plan');
    const g = by((await adherence()).athletes, 'alone');
    expect(g.week.workouts).toHaveLength(5);
    expect(g).not.toHaveProperty('noPlan');
  });

  it('the list, on: no plan, no club workouts; everybody else is the same', async () => {
    const off = (await members()).members;
    turn(true);
    const on = (await members()).members;
    for (const k of NO_PLAN) {
      const m = by(on, k);
      expect(m).toMatchObject({ plannedCount: 0, completedCount: 0, completionRate: null, weekRuns: 2 });
      expect(m).not.toHaveProperty('all');
      expect(m.attention).toContain('no_plan');
      expect(m.attention).not.toContain('low_adherence');
      const { plannedCount: _p, completedCount: _c, completionRate: _r, attention: _a, ...rest } = m;
      expect(by(off, k)).toMatchObject(rest);
    }
    for (const k of REST) expect(by(on, k)).toEqual(by(off, k));
    expect(on).toHaveLength(off.length);
  });

  it('the graded week, on: nothing planned and every run once in `unmatched`; everybody else is the same', async () => {
    const off = (await adherence()).athletes;
    turn(true);
    const on = (await adherence()).athletes;
    for (const k of NO_PLAN) {
      const g = by(on, k);
      expect(g).toMatchObject({ noPlan: true, week: { plannedCount: 0, completedCount: 0, workouts: [] } });
      expect(g.week.unmatched!.map((r) => r.date)).toEqual([at(1), at(5)]);
      expect(by(off, k).week.unmatched).toHaveLength(1);
    }
    for (const k of REST) expect(by(on, k)).toEqual(by(off, k));
    const one = (await adherence(`&athleteId=${ID.alone}`)).athletes;
    expect(one).toEqual([by(on, 'alone')]);
  });

  it('the trainee\'s own read is as it was: a draft is not told by it', async () => {
    const { reportSayingNoPlan } = await import('@/lib/academy/no-plan-said');
    turn(true);
    const report = { weekStart: WEEK, weekEnd: at(6), athletes: [{ athleteId: ID.alone, week: {} }], tolerances: {} } as never;
    expect(await reportSayingNoPlan(() => db.client as never, report, ID.alone)).toBe(report);
  });

  it('weeks that were not read take nothing away', async () => {
    const off = (await adherence()).athletes;
    turn(true);
    const from = db.client.from.bind(db.client);
    const { reportSayingNoPlan } = await import('@/lib/academy/no-plan-said');
    const broken = { from: (t: string) => { if (t === 'weekly_plans') throw new Error('timeout'); return from(t); } };
    const report = { weekStart: WEEK, weekEnd: at(6), athletes: off, tolerances: {} } as never;
    expect(await reportSayingNoPlan(() => broken as never, report)).toBe(report);
  });

  it('the list says who has a week that is written and not out; not of a pack', async () => {
    const said = async () => Object.fromEntries((await members()).members.map((m) => [Object.keys(ID).find((k) => ID[k as Key] === m.athleteId), m.weekDraft]));
    expect(await said()).toEqual({ alone: false, race: false, draft: true, timed: true, own: false, pack: undefined });
    turn(true);
    for (const k of ['draft', 'timed'] as const) expect(by((await members()).members, k).attention).not.toContain('no_plan');
  });

  it('drafts that were not read: nobody has no plan, and nothing is said of a draft', async () => {
    const [list, graded] = [(await members()).members, (await adherence()).athletes];
    turn(true);
    const from = db.client.from.bind(db.client);
    const down = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => { if (t === 'weekly_plan_versions') throw new Error('timeout'); return from(t as never); }) as never);
    const now = (await members()).members;
    expect(now).toEqual(list.map(({ weekDraft: _d, ...m }) => m));
    expect((await adherence()).athletes).toEqual(graded);
    down.mockRestore();
  });

  it('a week that was taken back is written; one published since is out', async () => {
    const { withWeekDraft } = await import('@/lib/academy/week-draft');
    version(ID.race, 'unpublished');
    version(ID.own, 'unpublished');
    version(ID.own, 'published');
    const said = await withWeekDraft(db.client as never, [ID.race, ID.own, ID.alone, ID.draft], WEEK);
    expect(said).toEqual(new Set([ID.race, ID.draft]));
    expect(await withWeekDraft(db.client as never, [ID.draft], at(7))).toEqual(new Set());
  });

  it('a publish that began and did not finish is a written week: no "no plan" over it', async () => {
    version(ID.alone, 'published', null);
    turn(true);
    const m = by((await members()).members, 'alone');
    expect(m.weekDraft).toBe(true);
    expect(m.attention).not.toContain('no_plan');
    expect(by((await adherence()).athletes, 'alone')).not.toHaveProperty('noPlan');
  });

  it('more versions than one page: a draft on the second is seen', async () => {
    const { withWeekDraft } = await import('@/lib/academy/week-draft');
    for (let i = 0; i < 1000; i++) version(ID.pack, 'published');
    Object.assign(db.tables.weekly_plan_versions.at(-1)!, { athlete_id: ID.alone });
    db.tables.weekly_plan_versions.forEach((v, i) => { v.id = `v${String(i).padStart(5, '0')}`; });
    version(ID.alone, 'draft');
    db.tables.weekly_plan_versions.at(-1)!.id = 'v99999';
    expect((await withWeekDraft(db.client as never, Object.values(ID), WEEK))!.has(ID.alone)).toBe(true);
  });

  it('what the jobs read is the same, on and off', async () => {
    const { computeAcademyWeekAdherence } = await import('@/lib/academy/report');
    const read = () => computeAcademyWeekAdherence({ weekStart: WEEK, runFigures: true });
    const off = await read();
    turn(true);
    expect(await read()).toEqual(off);
    expect(by(off.athletes, 'alone').week.plannedCount).toBe(5);
  });

  it('only the two answers of pages read the switch, and only the list gives a reason', () => {
    const files = (readdirSync(join(process.cwd(), 'src'), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__'));
    const using = (what: RegExp) => files.filter((f) => what.test(readFileSync(join(process.cwd(), 'src', f), 'utf8'))).sort();
    expect(using(/academy\/no-plan-said'/)).toEqual(['app/api/academy/adherence/route.ts', 'app/api/academy/members/route.ts']);
    expect(using(/\bderiveAttention\(/)).toEqual(['app/api/academy/members/route.ts', 'lib/academy/members.ts']);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

/** `GET /api/academy/members?personalWeek=1`: who has a week of their own already. Synthetic people; `dana` coaches all but `other`. */
type Row = Record<string, any>;
let db: ReturnType<typeof createMemoryDb>;
let caller: Row = {};
let down: string[] = [];
const read: string[] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ packCapacity: 20 }) }));
vi.mock('@/lib/academy/report', async (o) => ({ ...(await o<object>()), computeAcademyWeekAdherence: async () => ({ athletes: [] }) }));
const { GET } = await import('@/app/api/academy/members/route');

const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const WEEK = '2027-01-10', NEXT = '2027-01-17';
const as = (id: string, role = 'academy_coach', more: Row = {}) => { caller = { athleteId: id, role, roles: [role], isStaff: true, isSuperUser: false, email: `${id}@x.test`, ...more }; };
const get = async (query = '&personalWeek=1', week = WEEK) => { read.length = 0; const res = await GET(new Request(`http://x/api/academy/members?weekStart=${week}${query}`)); expect(res.status).toBe(200); return res.text(); };
const weeks = async (query?: string, week?: string) => { const a = JSON.parse(await get(query, week)); return { unread: a.personalWeekUnread, of: Object.fromEntries(a.members.map((m: Row) => [m.athleteId, m.personalWeek])), covered: a.covered as Row[] | undefined }; };
const plan = (athlete_id: string, status = 'pushed', parsed_workouts: object = { workouts: [] }) => db.tables.weekly_plans.push({ id: `p-${athlete_id}`, coach_id: COACH_ID, athlete_id, week_start_date: WEEK, status, parsed_workouts, created_at: '2027-01-09T10:00:00Z' });
const version = (athlete_id: string, state: string, published_at: string | null = null) => db.tables.weekly_plan_versions.push({ id: `v-${athlete_id}-${state}`, plan_id: state === 'draft' ? null : `p-${athlete_id}`, athlete_id, week_start: WEEK, version: 1, state, published_at, body: { workouts: [] }, created_at: '2027-01-09T10:00:00Z' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-11T10:00:00Z') });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  down = [];
  db = createMemoryDb({ schema: SCHEMA, fail: (q: { table: string }) => { read.push(q.table); return down.includes(q.table) ? { code: '57014', message: 'timeout' } : null; } });
  const p = (id: string, more: Row = {}) => db.tables.athletes.push({ id, name: `N ${id}`, email: `${id}@x.test`, coach_id: COACH_ID, role: 'runner', extra_roles: [], approved: true, status: 'active', is_academy: false, is_youth: false, birth_date: '1990-01-01', group_id: 'g', created_at: '2026-01-01T00:00:00Z', ...more });
  for (const c of ['dana', 'guy']) p(c, { role: 'academy_coach' });
  p('boss', { is_academy: true, academy_coach_id: 'dana' });
  for (const id of ['none', 'out', 'draft', 'both', 'timed', 'back', 'old', 'race']) p(id, { is_academy: true, academy_coach_id: 'dana' });
  p('other', { is_academy: true, academy_coach_id: 'guy' });
  plan('out'); plan('both'); plan('other'); plan('boss');
  version('draft', 'draft'); version('both', 'published', '2027-01-09T11:00:00Z'); version('both', 'draft'); version('timed', 'scheduled', '2027-01-12T11:00:00Z');
  plan('back', 'draft'); version('back', 'unpublished', '2027-01-09T11:00:00Z');
  plan('old', 'draft');   // a draft of the web planner, never sent
  plan('race', 'draft', { manual: true, workouts: [] });
  as('dana');
});

describe('not asked for', () => {
  it('the answer and the reads are the ones before this change', async () => {
    const answers: string[] = [];
    for (const [id, role] of [['dana', 'academy_coach'], ['guy', 'academy_coach'], ['boss', 'academy_manager']]) for (const q of ['', '&scope=coach']) { as(id, role); answers.push(await get(q), read.slice().sort().join()); }
    expect(answers.join('\n')).toMatchSnapshot();
    expect(answers.join()).not.toContain('personalWeek');
  });
});

describe.runIf(!process.env.BASE)('weekDraft of everybody, with native_watch_send_ready', () => {
  const turn = (scope_id: string) => db.tables.feature_enablements.push({ feature: 'native_watch_send_ready', scope_type: 'athlete', scope_id, enabled: true });
  const cover = () => {
    db.tables.feature_enablements.push({ feature: 'coach_cover', scope_type: 'club', scope_id: '*', enabled: true });
    db.tables.app_settings.push({ key: 'academy_coach_cover', updated_at: null, value: JSON.stringify([{ coachId: 'dana', byId: 'guy', from: '2027-01-10', to: '2027-01-12', setBy: 'boss', setAt: '2027-01-05T10:00:00.000Z' }]) });
  };
  const said = (rows: Row[]) => Object.fromEntries(rows.filter((m) => 'weekDraft' in m).map((m) => [m.athleteId, m.weekDraft]));
  const all = { none: false, out: false, draft: true, both: true, timed: true, back: true, old: false, race: false };
  const strip = (text: string) => text.replace(/"weekDraft":(true|false),/g, '');

  it('on: everybody of the list, a pack too, and nothing else is different; on for somebody else: nothing', async () => {
    const off = await get('');
    expect(off).not.toContain('weekDraft');
    turn('guy');
    expect(await get('')).toBe(off);
    turn('dana');
    const on = await get('');
    expect(said(JSON.parse(on).members)).toEqual({ ...all, boss: false });
    expect(strip(on)).toBe(off);
    as('boss', 'academy_manager'); turn('boss');
    expect(said(JSON.parse(await get('')).members)).toEqual({ ...all, other: false });   // not their own row
  });
  it('a covered trainee: with the switch alone, unless they have no club group', async () => {
    cover(); as('guy');
    db.tables.athletes.find((a) => a.id === 'draft')!.group_id = null;
    const off = JSON.parse(await get(''));
    expect([said(off.members), said(off.covered)]).toEqual([{}, { draft: true }]);
    turn('guy');
    const on = JSON.parse(await get(''));
    expect([said(on.members), said(on.covered)]).toEqual([{ other: false }, { ...all, boss: false }]);
  });
  it('the switch was not read: the answer of the switch off', async () => {
    db.tables.athletes.find((a) => a.id === 'draft')!.group_id = null;
    turn('dana');
    down = ['feature_enablements'];
    const unread = await get('');
    expect(said(JSON.parse(unread).members)).toEqual({ draft: true });
    down = []; db.tables.feature_enablements.length = 0;
    expect(unread).toBe(await get(''));
  });
  it('the drafts were not read: said with the switch, not without it', async () => {
    db.tables.athletes.find((a) => a.id === 'draft')!.group_id = null;
    down = ['weekly_plan_versions'];
    const off = await get('');
    expect(off).not.toContain('weekDraft');
    turn('dana');
    const on = await get('');
    expect(on.replace('"weekDraftUnread":true,', '')).toBe(off);
    expect(on).not.toBe(off);
  });
});

describe.runIf(!process.env.BASE)('asked for', () => {
  const DANAS = { none: [], out: ['published'], draft: ['draft'], both: ['published', 'draft'], timed: ['draft'], back: ['draft'], old: ['draft'], race: [] };
  it('a coach: their own trainees, each with what stands there', async () => {
    expect(await weeks()).toEqual({ unread: undefined, covered: undefined, of: { ...DANAS, boss: ['published'] } });
  });
  it('whoever runs the academy: everybody but their own row', async () => {
    as('boss', 'academy_manager');
    expect((await weeks()).of).toEqual({ ...DANAS, other: ['published'], boss: undefined });
  });
  it('another week: nothing there', async () => {
    expect(new Set(Object.values((await weeks(undefined, NEXT)).of).map((v) => JSON.stringify(v)))).toEqual(new Set(['[]']));
  });
  it('whoever covers sees the trainee and not this, and an account with no athlete row gets none', async () => {
    db.tables.feature_enablements.push({ feature: 'coach_cover', scope_type: 'club', scope_id: '*', enabled: true });
    db.tables.app_settings.push({ key: 'academy_coach_cover', updated_at: null, value: JSON.stringify([{ coachId: 'dana', byId: 'guy', from: '2027-01-10', to: '2027-01-12', setBy: 'boss', setAt: '2027-01-05T10:00:00.000Z' }]) });
    as('guy');
    const a = await weeks();
    expect(a.of).toEqual({ other: ['published'] });
    expect(a.covered!.length).toBeGreaterThan(3);
    expect(JSON.stringify(a.covered)).not.toContain('personalWeek');
    as('boss', 'academy_manager', { athleteId: null });
    expect(await get()).not.toContain('personalWeek');
  });
  it.each(['weekly_plans', 'weekly_plan_versions'])('%s not read: nobody is said to have none, and it is said', async (table) => {
    down = [table];
    const a = await weeks();
    expect(a.unread).toBe(true);
    expect(Object.values(a.of).every((v) => v === undefined)).toBe(true);
  });
  it('one that was not read is not known, the others are', async () => {
    down = ['workout_deliveries'];
    const a = await weeks();
    expect(a.unread).toBe(true);
    expect(a.of).toEqual({ ...DANAS, boss: ['published'], old: undefined });
  });
  it('two more reads, however many trainees', async () => {
    await get(''); const before = read.length;
    db.tables.weekly_plans = db.tables.weekly_plans.filter((r) => r.status === 'pushed');
    await get(); expect(read.length - before).toBe(2);
  });
});

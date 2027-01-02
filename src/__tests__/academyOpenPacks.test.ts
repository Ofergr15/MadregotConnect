import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { bandCheck } from '@/lib/academy/completion';
import { laneForBand } from '@/lib/academy/group-lane';
import { recommendBand } from '@/lib/academy/testAnalysis';

/** The academy's own packs: the real routes on an in-memory academy, by role. */
type Row = Record<string, any>;
let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ user: {} as Record<string, any>, broken: '' }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [B4, B5, B9] = [804, 805, 809].map(id);
const [MINE, MINE_TOO, OTHERS, CLUB, WAITS] = [1, 2, 3, 4, 5].map(id);
const ME = id(50);
const who = (...roles: string[]) => ({ athleteId: ME, email: 'me@example.test', role: roles[0], roles, isStaff: true, isSuperUser: false, canApprove: false });
const as = (role: string, more: Row = {}) => { h.user = { ...who(role), ...(role === 'runner' ? { isStaff: false } : {}), ...more }; };
const turn = (feature: string, enabled = true) => db.tables.feature_enablements.push({ feature, enabled, scope_type: 'club', scope_id: '*' });
const person = (pid: string) => db.tables.athletes.find((r) => r.id === pid)!;
const bands = () => db.tables.academy_bands;

beforeEach(() => {
  h.broken = '';
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      athletes: ['id', 'onboarding_status', 'coach_id', 'name', 'email', 'group_id', 'status', 'approved', 'is_academy', 'role', 'extra_roles', 'is_super_user', 'is_test_account', 'academy_coach_id', 'academy_band_id', 'academy_track', 'academy_joined_on',
        'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason', 'birth_date', 'is_youth'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'sort_order', 'active', 'updated_at'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      academy_tests: ['athlete_id', 'status'], app_settings: ['key', 'value'],
    },
    unique: { academy_bands: [['band_number']] },
    fail: (q) => (h.broken && q.table === h.broken ? { code: '57014', message: 'canceled' } : null),
  });
  [[B4, 4, true], [B5, 5, true], [B9, 9, false]].forEach(([bid, n, active]) => bands().push({ id: bid, band_number: n, name: `דבוקה ${n}`, goal: `goal ${n}`, sort_order: 0, active,
    pace_profile: { marathonGoal: 'x', offsetSeconds: 15, thresholdPaceSec: 240 + Number(n), description: 'line' } }));
  const add = (pid: string, o: Row) => db.tables.athletes.push({ id: pid, coach_id: COACH_ID, name: pid.slice(-2), group_id: null, status: 'active', approved: true, is_academy: true, role: 'runner', extra_roles: [], academy_coach_id: null, academy_band_id: null, ...o });
  add(MINE, { academy_coach_id: ME, academy_band_id: B4 }); add(MINE_TOO, { academy_coach_id: ME }); add(OTHERS, { academy_coach_id: id(60) });
  add(CLUB, { is_academy: false, group_id: id(901) }); add(WAITS, { approved: false, academy_coach_id: ME }); for (const staff of [ME, id(60), id(61)]) add(staff, { is_academy: false });
  turn('academy_open_packs'); turn('packs_both');
});

const call = async (method: string, path: string, body?: unknown) => {
  const [, pid, people] = path.split('/');
  const mod: any = await (people ? import('@/app/api/academy/packs/[id]/people/route') : pid ? import('@/app/api/academy/packs/[id]/route') : import('@/app/api/academy/packs/route'));
  const res: Response = await mod[method](new Request('http://x/api', { method, headers: { authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}) }), { params: Promise.resolve({ id: pid }) });
  return { status: res.status, body: await res.json() as Row };
};
const open = (o: Row = {}) => call('POST', '', { name: 'בוקר בפארק', ...o });
const page = async () => {
  const { GET } = await import('@/app/api/admin/packs-both/route');
  return (await GET(new Request('http://x/api', { headers: { authorization: 'Bearer t' } }))).json() as Promise<Row>;
};

describe('opening a pack', () => {
  it.each(['academy_coach', 'coach', 'academy_manager', 'admin'])('%s opens one', async (role) => {
    as(role);
    const { status, body } = await open({ purpose: '  חצי \n מרתון ' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ pack: { bandNumber: 10, name: 'בוקר בפארק', purpose: 'חצי מרתון' }, people: [] });
    expect(db.tables.groups).toHaveLength(0);
  });

  it('a runner, the switch off, and viewing as somebody: nothing opens', async () => {
    as('runner'); expect((await open()).status).toBe(403);
    as('coach', { viewingAsBy: 'x' }); expect((await open()).status).toBe(403);
    db.tables.feature_enablements.splice(0); as('admin'); expect((await open()).status).toBe(404);
    expect(bands()).toHaveLength(3);
  });

  it('with people: own trainees move, and everybody else is answered one by one', async () => {
    as('academy_coach');
    const { body } = await open({ likeId: B5, people: [{ athleteId: MINE, from: B4 }, { athleteId: MINE_TOO, from: B4 }, { athleteId: OTHERS, from: null }, { athleteId: CLUB, from: null }, { athleteId: WAITS, from: null }] });
    expect(body.people.map((p: Row) => p.code ?? 'ok')).toEqual(['ok', 'changed', 'not_yours', 'not_yours', 'not_in_academy']);
    expect(person(MINE).academy_band_id).toBe(body.pack.id);
    expect([person(MINE).group_id, person(MINE_TOO).academy_band_id, person(OTHERS).academy_band_id]).toEqual([null, null, null]);
    const made = bands().find((b) => b.id === body.pack.id)!;
    expect(made.pace_profile).toMatchObject({ offsetSeconds: 15, thresholdPaceSec: 245, openedBy: ME });
    expect(made.pace_profile).not.toHaveProperty('description');
  });

  it('whoever runs the academy adds any trainee, and never somebody of the club alone', async () => {
    as('academy_manager');
    const { body } = await open({ people: [{ athleteId: OTHERS, from: null }, { athleteId: CLUB, from: null }] });
    expect(body.people).toEqual([{ athleteId: OTHERS, ok: true }, { athleteId: CLUB, ok: false, code: 'not_in_academy' }]);
    expect(person(CLUB)).toMatchObject({ academy_band_id: null, group_id: id(901) });
  });

  it('a name that is there, or reads as a club pack or a level, is refused', async () => {
    as('coach'); await open();
    for (const name of ['בוקר  בפארק', 'דבוקה 2', 'רמה 4']) expect(await open({ name })).toMatchObject({ status: 409, body: { code: 'name_taken' } });
    for (const name of ['', '   ', 'x'.repeat(41), 7]) expect((await open({ name })).status).toBe(400);
    expect(await open({ name: 'a', likeId: B9 })).toMatchObject({ status: 400, body: { code: 'no_such_level' } });
    expect((await open({ name: 'a', people: [{ athleteId: MINE }] })).status).toBe(400);
    expect(bands()).toHaveLength(4);
  });

  it('opened, but the people were not read: it says so, and the pack is there', async () => {
    as('academy_coach'); h.broken = 'academy_trainee_coaches';
    const { status, body } = await open({ people: [{ athleteId: MINE, from: B4 }] });
    expect([status, body.people, bands().length]).toEqual([200, null, 4]);
    expect(person(MINE).academy_band_id).toBe(B4);
  });
});

describe('a pack that is open', () => {
  const made = async (role = 'academy_coach') => { as(role); return (await open()).body.pack.id as string; };

  it('takes more people, and a closed one or a missing one does not', async () => {
    const pack = await made();
    expect((await call('POST', `/${pack}/people`, { people: [{ athleteId: MINE, from: B4 }, { athleteId: MINE_TOO, from: null }] })).body.people.every((p: Row) => p.ok)).toBe(true);
    for (const other of [B9, id(999), 'x']) expect((await call('POST', `/${other}/people`, { people: [{ athleteId: MINE, from: B4 }] })).status).toBe(404);
  });

  it('is renamed by whoever opened it or runs the academy, and a level of the form is not for a coach', async () => {
    const pack = await made();
    expect((await call('PATCH', `/${pack}`, { name: 'ערב', purpose: null })).body.pack).toMatchObject({ name: 'ערב', purpose: null });
    as('academy_coach', { athleteId: id(60) });
    expect((await call('PATCH', `/${pack}`, { name: 'שלי' })).status).toBe(404);
    as('academy_manager', { athleteId: id(61) });
    expect((await call('PATCH', `/${pack}`, { name: 'לילה' })).status).toBe(200);
    as('coach');
    expect([(await call('PATCH', `/${B4}`, { name: 'x' })).status, (await call('DELETE', `/${B4}`)).status]).toEqual([404, 404]);
  });

  it('one of the six levels gets a name and a line from whoever runs the academy, keeps its number, and closes when it is empty', async () => {
    as('academy_manager');
    expect((await call('PATCH', `/${B5}`, { name: 'סאב 3:20', purpose: 'מרתון באביב' })).body.pack).toMatchObject({ bandNumber: 5, name: 'סאב 3:20', purpose: 'מרתון באביב' });
    const shown = (await page()).academy.bands.find((b: Row) => b.id === B5);
    expect(shown).toMatchObject({ name: 'סאב 3:20', meaning: 'מרתון באביב', mayRename: true });
    expect(shown.mayEdit).toBe(true);
    expect(bands().find((b) => b.id === B5)!.pace_profile).toMatchObject({ offsetSeconds: 15, thresholdPaceSec: 245 });
    for (const name of ['דבוקה 4', 'דבוקה 2', 'רמה 7']) expect((await call('PATCH', `/${B5}`, { name })).body.code).toBe('name_taken');
    expect((await call('PATCH', `/${B5}`, { name: 'דבוקה 5' })).status).toBe(200);
    as('academy_coach');
    expect((await page()).academy.bands.some((b: Row) => b.mayRename || b.mayEdit)).toBe(false);
    expect((await call('DELETE', `/${B5}`)).status).toBe(404);
    as('academy_manager');
    for (const a of db.tables.athletes) if (a.academy_band_id === B5) a.academy_band_id = null;
    expect((await call('DELETE', `/${B5}`)).body).toEqual({ closed: true });
    expect((await page()).academy.bands.some((b: Row) => b.id === B5)).toBe(false);
  });

  it('the old level 4, a number of the club now: whoever runs the academy closes it once it is empty', async () => {
    as('academy_manager');
    expect((await page()).academy.bands.find((b: Row) => b.id === B4).mayEdit).toBe(true);
    expect((await call('DELETE', `/${B4}`)).body).toMatchObject({ code: 'pack_not_empty' });
    person(MINE).academy_band_id = null;
    expect((await call('DELETE', `/${B4}`)).body).toEqual({ closed: true });
  });

  it('closes only when it is empty', async () => {
    const pack = await made();
    await call('POST', `/${pack}/people`, { people: [{ athleteId: MINE, from: B4 }] });
    expect(await call('DELETE', `/${pack}`)).toMatchObject({ status: 409, body: { code: 'pack_not_empty', people: 1 } });
    person(MINE).academy_band_id = null;
    expect((await call('DELETE', `/${pack}`)).body).toEqual({ closed: true });
    expect(bands().find((b) => b.id === pack)!.active).toBe(false);
  });

  it('is on the page, with what this caller may do', async () => {
    const pack = await made();
    const mine = (await page()).academy;
    expect(mine.may.open).toBe(true);
    expect(mine.bands.filter((b: Row) => b.mayEdit).map((b: Row) => b.id)).toEqual([pack]);
    as('academy_coach', { athleteId: id(60) });
    expect((await page()).academy.bands.some((b: Row) => b.mayEdit)).toBe(false);
    db.tables.feature_enablements.splice(0, 1);
    expect((await page()).academy.may).not.toHaveProperty('open');
  });
});

it('its number is not read as a level: no lane, no recommendation, no "nearer" level', () => {
  expect([laneForBand(9), laneForBand(10)]).toEqual([3, null]);
  const b = (n: number, t: number) => ({ id: `b${n}`, bandNumber: n, name: '', goal: null, paceProfile: { thresholdPaceSec: t }, thresholdPaceSec: t });
  expect(recommendBand(250, [b(10, 250), b(4, 240)]).band?.bandNumber).toBe(4);
  expect(bandCheck(250, 'b10', [b(4, 250), b(10, 250)])).toEqual({ kind: 'noRanges', bandNumber: 10 });
  expect(bandCheck(250, 'b4', [b(10, 250), b(4, 240)])).toEqual({ kind: 'inRange', bandNumber: 4 });
});

describe('no pack takes anybody of ONLINE, the injured one too', () => {
  const online = (pid: string) => { person(pid).academy_track = 'online'; };
  const codes = (b: Row) => b.people.map((p: Row) => p.code ?? 'ok');

  it('opened with people: TEAMS and whoever has no track go in, ONLINE stays where they were', async () => {
    as('academy_manager'); online(MINE); person(OTHERS).academy_track = 'frontal';
    const { body } = await open({ name: 'חוזרים לרוץ', injured: true, people: [{ athleteId: MINE, from: B4 }, { athleteId: OTHERS, from: null }, { athleteId: MINE_TOO, from: null }] });
    expect(codes(body)).toEqual(['online_no_pack', 'ok', 'ok']);
    expect(person(MINE).academy_band_id).toBe(B4);
  });

  it('a new name does not open it, and after TEAMS they go in', async () => {
    as('academy_manager'); online(MINE);
    const pack = (await open({ name: 'פצועים' })).body.pack.id;
    expect((await call('PATCH', `/${pack}`, { name: 'חוזרים' })).status).toBe(200);
    const ask = () => call('POST', `/${pack}/people`, { people: [{ athleteId: MINE, from: B4 }] });
    expect(codes((await ask()).body)).toEqual(['online_no_pack']);
    person(MINE).academy_track = 'frontal';
    expect(codes((await ask()).body)).toEqual(['ok']);
  });

  it('no other pack takes ONLINE either, and the page says who is injured and who is ONLINE', async () => {
    as('academy_manager'); online(MINE);
    expect(codes((await open({ people: [{ athleteId: MINE, from: B4 }] })).body)).toEqual(['online_no_pack']);
    await open({ name: 'פצועים' });
    const { academy } = await page();
    expect(academy.bands.filter((b: Row) => b.injured).map((b: Row) => b.name)).toEqual(['פצועים']);
    expect(academy.members.filter((m: Row) => m.academyTrack).map((m: Row) => m.athleteId)).toEqual([MINE]);
  });

  it('the one move and the move of several answer the same', async () => {
    as('academy_manager'); online(MINE);
    const pack = (await open({ name: 'פצועים' })).body.pack.id;
    const send = (method: string, mod: any, body: Row) => mod[method](new Request('http://x/api', { method, headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) }));
    const one: Response = await send('PUT', await import('@/app/api/academy/trainee-setup/route'), { athleteId: MINE, bandId: pack, fromBandId: B4 });
    expect([one.status, (await one.json()).code]).toEqual([409, 'online_no_pack']);
    const many: Response = await send('POST', await import('@/app/api/academy/members/bulk/route'), { athleteIds: [MINE, OTHERS], action: 'band', bandId: pack });
    const mj = await many.json(); if (!mj.results) throw new Error(JSON.stringify(mj));
    expect(mj.results.map((r: Row) => r.error ?? 'ok')).toEqual(['online_no_pack', 'ok']);
    expect([person(MINE).academy_band_id, person(OTHERS).academy_band_id]).toEqual([B4, pack]);
  });
});

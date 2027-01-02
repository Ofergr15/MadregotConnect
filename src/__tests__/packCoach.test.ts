// The coach of an academy pack: set by whoever runs the academy, and everything that puts somebody in a pack follows it. Real routes, in-memory database.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

type Row = Record<string, any>;
let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ user: {} as Record<string, any>, told: [] as Array<{ athleteId: string; kind: string }>, mails: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: async (m: { athleteId: string; kind: string }) => { h.told.push({ athleteId: m.athleteId, kind: m.kind }); } }));
vi.mock('@/lib/maintenance-release', () => ({ releaseFromMaintenance: async () => ({ released: false }) }));
vi.mock('@/lib/onboarding/approval-sync', () => ({ syncApprovedJoiner: async () => {} }));
vi.mock('@/lib/academy/membership-server', async (orig) => ({ ...(await orig<object>()), applyAcademyMembership: async () => {} }));
vi.mock('@/lib/email', async (orig) => {
  const real = await orig<Record<string, unknown>>();
  return Object.fromEntries(Object.keys(real).map((k) => [k, k.startsWith('notify') ? async () => { h.mails.push(k); return { ok: true }; } : real[k]]));
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [B4, B5, SUB, HURT, SHUT] = [804, 805, 810, 811, 812].map(id);
const [BOSS, SAHAR, YAIR, GONE] = [50, 51, 52, 53].map(id);
const [A, B, C, NEW] = [1, 2, 3, 4].map(id);
const CARD = id(900);
const as = (athleteId: string, role: string, more: Row = {}) => { h.user = { athleteId, email: `${role}@example.test`, role, roles: [role], isStaff: true, isSuperUser: false, canApprove: false, ...more }; };
const person = (pid: string) => db.tables.athletes.find((r) => r.id === pid)!;
const band = (bid: string) => db.tables.academy_bands.find((r) => r.id === bid)!;
const coachesOf = (pid: string) => [...new Set([person(pid).academy_coach_id, ...db.tables.academy_trainee_coaches.filter((l) => l.athlete_id === pid).map((l) => l.coach_id)].filter(Boolean))];
const req = (body?: unknown) => new Request('http://x/api', { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}) });
const said = async (r: Response) => ({ status: r.status, body: await r.json() as Row });
const set = async (bid: string, body: object) => said(await (await import('@/app/api/academy/packs/[id]/coach/route')).PUT(req(body), { params: Promise.resolve({ id: bid }) }));
const move = async (bid: string, people: object[]) => said(await (await import('@/app/api/academy/packs/[id]/people/route')).POST(req({ people }), { params: Promise.resolve({ id: bid }) }));
const accept = async (body: object) => said(await (await import('@/app/api/academy/candidates/route')).PATCH(req({ id: CARD, action: 'accept', ...body })));

beforeEach(() => {
  h.told = []; h.mails = [];
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'], groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'group_id', 'status', 'approved', 'approved_at', 'approved_by', 'removed_at', 'is_academy', 'role', 'extra_roles', 'is_super_user', 'is_approver', 'is_story_editor', 'is_test_account', 'academy_coach_id', 'academy_band_id',
        'academy_track', 'academy_track_source', 'academy_intake', 'academy_joined_on', 'invite_token', 'onboarding_status', 'created_at', 'first_seen_at', 'last_seen_at', 'availability', 'birth_date', 'is_youth', 'gender'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'sort_order', 'active', 'updated_at'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'], academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on', 'reason', 'created_at'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'athlete_id', 'invite_token', 'invited_at', 'source', 'intake', 'goal', 'accepted_at', 'archived_at', 'archived_reason', 'updated_at', 'created_at'],
      academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at', 'recorded_by', 'note', 'created_at'], academy_tests: ['athlete_id', 'status'], app_settings: ['key', 'value'], coaches: ['id', 'email'],
      email_log: ['id', 'template', 'candidate_id', 'status', 'error', 'created_at'],
    },
  });
  for (const f of ['academy_open_packs', 'packs_both']) db.tables.feature_enablements.push({ feature: f, enabled: true, scope_type: 'club', scope_id: '*' });
  const b = (bid: string, n: number, name: string, profile: Row = {}, active = true) => db.tables.academy_bands.push({ id: bid, band_number: n, name, goal: null, active, sort_order: n, pace_profile: { marathonGoal: 'x', ...profile } });
  b(B4, 4, 'דבוקה 4', { coachId: YAIR }); b(B5, 5, 'דבוקה 5'); b(SUB, 10, 'SUB 3:20', { coachId: SAHAR }); b(HURT, 11, 'פצועים', { kind: 'injured' }); b(SHUT, 12, 'סגורה', {}, false);
  const p = (pid: string, o: Row) => db.tables.athletes.push({ id: pid, coach_id: COACH_ID, name: pid.slice(-2), email: `${pid.slice(-2)}@example.test`, group_id: null, status: 'active', approved: true, is_academy: true, role: 'runner', extra_roles: [], academy_coach_id: null, academy_band_id: null, ...o });
  p(BOSS, { is_academy: false, role: 'academy_manager' });
  p(SAHAR, { is_academy: false, role: 'academy_coach', name: 'סהר' }); p(YAIR, { is_academy: false, role: 'academy_coach', name: 'יאיר' }); p(GONE, { is_academy: false, role: 'academy_coach', status: 'removed' });
  p(A, { academy_band_id: B4, academy_coach_id: YAIR }); p(B, { academy_band_id: B4, academy_coach_id: SAHAR }); p(C, {});
  p(NEW, { status: 'invited', approved: false, role: 'academy_user', invite_token: 'j'.repeat(32) });
  db.tables.academy_candidates.push({ id: CARD, name: 'דנה', email: person(NEW).email, athlete_id: NEW, source: 'form', accepted_at: null, archived_at: null, created_at: '2027-01-01T00:00:00Z', intake: { group: 'דבוקה 5 אימון למרתון באזור ה-3:30' } });
  as(BOSS, 'academy_manager');
});

describe('who coaches a pack', () => {
  it('a manager sets it, and only the people the screen listed move with it', async () => {
    const r = await set(B4, { coachId: SAHAR, from: YAIR, people: [A, C] });
    expect(r).toMatchObject({ status: 200, body: { coach: { id: SAHAR, name: 'סהר' }, people: [{ athleteId: A, ok: true }, { athleteId: C, ok: false }] } });
    expect(band(B4).pace_profile).toEqual({ marathonGoal: 'x', coachId: SAHAR });
    expect(coachesOf(A)).toEqual([SAHAR]);
    expect(coachesOf(C)).toEqual([]);   // not in this pack
    expect(h.told.map((t) => t.athleteId).sort()).toEqual([SAHAR, YAIR]);   // the coaches, never the trainee
  });

  it('clearing it moves nobody; somebody who set another since is not overwritten', async () => {
    expect((await set(B4, { coachId: SAHAR, from: null })).body).toMatchObject({ code: 'coach_changed', coachId: YAIR });
    expect((await set(B4, { coachId: null, from: YAIR, people: [A] })).body).toEqual({ coach: null, people: [] });
    expect(band(B4).pace_profile).toEqual({ marathonGoal: 'x' });
    expect(coachesOf(A)).toEqual([YAIR]);
  });

  it('a coach who left is shown as nobody, and another can be set', async () => {
    band(B4).pace_profile = { marathonGoal: 'x', coachId: GONE };
    expect((await set(B4, { coachId: SAHAR, from: null })).body).toMatchObject({ coach: { id: SAHAR } });
    expect(band(B4).pace_profile).toEqual({ marathonGoal: 'x', coachId: SAHAR });
  });

  it('refused: a coach, viewing as somebody, somebody who is no coach, a closed pack', async () => {
    expect((await set(B4, { coachId: GONE })).body.code).toBe('coach_invalid');
    expect((await set(B4, { coachId: A })).body.code).toBe('coach_invalid');
    expect((await set(SHUT, { coachId: SAHAR })).status).toBe(404);
    expect((await set(B4, { coachId: 'x' })).status).toBe(400);
    as(SAHAR, 'academy_coach'); expect((await set(B4, { coachId: SAHAR })).status).toBe(403);
    as(BOSS, 'academy_manager', { viewingAsBy: 'x' }); expect((await set(B4, { coachId: SAHAR })).status).toBe(403);
    expect(band(B4).pace_profile.coachId).toBe(YAIR);
  });

  it('the packs page says who coaches what to the staff of the academy, and who may set it', async () => {
    const page = async () => (await (await import('@/app/api/admin/packs-both/route')).GET(req())).json() as Promise<Row>;
    band(B5).pace_profile.coachId = GONE;
    const { academy } = await page();
    expect(academy.may.coach).toBe(true);
    expect(academy.coaches.map((c: Row) => c.id).sort()).toEqual([SAHAR, YAIR]);
    expect(Object.fromEntries(academy.bands.map((x: Row) => [x.bandNumber, x.coachId]))).toEqual({ 4: YAIR, 5: null, 10: SAHAR, 11: null });
    expect(academy.members.find((m: Row) => m.athleteId === A).coachIds).toEqual([YAIR]);
    as(SAHAR, 'academy_coach');
    const seen = (await page()).academy;
    expect(seen.coaches.length).toBeGreaterThan(0);
    expect(seen.may).not.toHaveProperty("coach");
  });
});

describe('a move brings the coach of the pack', () => {
  it('one coach takes the whole pack, whoever coached them before', async () => {
    const r = await move(SUB, [{ athleteId: A, from: B4 }, { athleteId: B, from: B4 }, { athleteId: C, from: null }]);
    expect(r.body.people.every((x: Row) => x.ok)).toBe(true);
    expect(r.body.people.find((x: Row) => x.athleteId === A).coach).toEqual({ id: SAHAR, name: 'סהר' });
    expect([A, B, C].map(coachesOf)).toEqual([[SAHAR], [SAHAR], [SAHAR]]);
    await move(B4, [{ athleteId: A, from: SUB }]);   // the way back
    expect(coachesOf(A)).toEqual([YAIR]);
    await move(B5, [{ athleteId: B, from: SUB }]);
    expect(coachesOf(B)).toEqual([SAHAR]);   // pack 5 has no coach: nobody's changes
  });

  it('a coach puts nobody in the pack of another coach, and their own in a pack with no coach', async () => {
    as(YAIR, 'academy_coach');
    expect((await move(SUB, [{ athleteId: A, from: B4 }])).body.people[0]).toEqual({ athleteId: A, ok: false, code: 'pack_not_yours' });
    expect(person(A).academy_band_id).toBe(B4);
    expect((await move(B5, [{ athleteId: A, from: B4 }])).body.people[0]).toEqual({ athleteId: A, ok: true });
    expect(coachesOf(A)).toEqual([YAIR]);
  });

  it('a pack is opened with its coach, and whoever comes in gets them; only a coach of the academy', async () => {
    const open = async (body: object) => said(await (await import('@/app/api/academy/packs/route')).POST(req(body)));
    const made = await open({ name: 'A9', coachId: YAIR, people: [{ athleteId: C, from: null }] });
    expect(made.body.people).toEqual([{ athleteId: C, ok: true, coach: { id: YAIR, name: 'יאיר' } }]);
    expect(band(made.body.pack.id).pace_profile.coachId).toBe(YAIR);
    expect((await open({ name: 'A8', coachId: GONE })).body.code).toBe('coach_invalid');
    expect(db.tables.academy_bands.some((b) => b.name === 'A8')).toBe(false);
  });

  it('no limit: twenty five people, one coach', async () => {
    const many = Array.from({ length: 25 }, (_, i) => id(200 + i));
    for (const m of many) db.tables.athletes.push({ ...person(C), id: m });
    expect((await move(SUB, many.map((athleteId) => ({ athleteId, from: null })))).body.people.every((x: Row) => x.ok && x.coach.id === SAHAR)).toBe(true);
  });
});

describe('accepting into a pack', () => {
  it('only the pack is chosen: its coach, the pack on the account, and the name in the answer', async () => {
    const r = await accept({ bandId: SUB });
    expect(r).toMatchObject({ status: 200, body: { ok: true, coachId: SAHAR, packName: 'SUB 3:20' } });
    expect(person(NEW)).toMatchObject({ approved: true, academy_band_id: SUB, group_id: null });
    expect(coachesOf(NEW)).toEqual([SAHAR]);
  });

  it('another coach named for one person: the coach of the pack all the same; ONLINE is in no pack', async () => {
    await accept({ bandId: SUB, coachIds: [YAIR], keepCoach: true });
    expect(coachesOf(NEW)).toEqual([SAHAR]);
    expect(band(SUB).pace_profile.coachId).toBe(SAHAR);
    db.tables.academy_candidates[0].accepted_at = null; Object.assign(person(NEW), { academy_track: 'online', academy_band_id: null });
    expect((await accept({ bandId: SUB, coachIds: [YAIR] })).body.code).toBe('online_no_pack');   // an older app, which says no track
  });

  it('a pack with no coach takes the one chosen here, only when asked', async () => {
    await accept({ bandId: B5, coachIds: [SAHAR] });
    expect(band(B5).pace_profile.coachId).toBeUndefined();
    db.tables.academy_candidates[0].accepted_at = null;
    await accept({ bandId: B5, coachIds: [SAHAR], keepCoach: true });
    expect(band(B5).pace_profile.coachId).toBe(SAHAR);
  });

  it('a pack that is not there, or the injured one for ONLINE: nobody is let in', async () => {
    person(NEW).academy_track = 'online';
    for (const [bandId, code] of [[SHUT, 'pack_invalid'], [id(999), 'pack_invalid'], [HURT, 'online_no_pack']]) expect((await accept({ bandId, coachIds: [SAHAR] })).body.code).toBe(code);
    expect(person(NEW).approved).toBe(false);
    expect(h.mails).toEqual([]);
  });

  it('no pack for now is no pack, and an older app that says nothing keeps what staff chose on the card', async () => {
    const chosen = () => { db.tables.academy_candidates[0].intake = { group: 'דבוקה 5 אימון למרתון באזור ה-3:30', staffPlace: { at: 'x', by: null, group: { form: 'דבוקה 7 הכנה לחצי מרתון' } } }; };
    chosen(); await accept({ bandId: null, coachIds: [SAHAR] });
    expect(person(NEW).academy_band_id).toBeNull();
    db.tables.academy_candidates[0].accepted_at = null;
    await accept({ coachIds: [SAHAR] });
    expect(person(NEW).academy_band_id).toBe(B5);
  });

  it('the sheet gets the packs with their coaches, and what was asked apart from what was set', async () => {
    const { GET } = await import('@/app/api/academy/candidates/route');
    const body = await (await GET(req())).json() as Row;
    expect(body.packs.map((p: Row) => [p.n, p.coachId ?? null])).toEqual([[5, null], [10, SAHAR], [11, null]]);
    expect(body.candidates[0]).toMatchObject({ level: { asked: 5, staff: null }, track: { asked: null, staff: null }, bandId: null });
  });

  it('TEAMS and a pack: the track is on the account and on the card, and the coach came with the pack', async () => {
    expect((await accept({ track: 'teams', bandId: SUB })).body).toMatchObject({ ok: true, track: 'teams', coachId: SAHAR });
    expect(person(NEW)).toMatchObject({ academy_track: 'frontal', academy_track_source: 'staff', academy_band_id: SUB });
    expect(db.tables.academy_candidates[0].intake).toMatchObject({ focus: 'שילוב של תכנית און ליין עם מפגשים פיזיים', staffPlace: { by: BOSS, focus: { form: null } } });
  });

  it('ONLINE: a coach is chosen, never taken from a pack, and the pack learns nothing from it', async () => {
    expect((await accept({ track: 'online', bandId: SUB, coachIds: [YAIR] })).body.code).toBe('online_no_pack');
    expect((await accept({ track: 'online', bandId: null })).status).toBe(400);   // no coach said
    expect(person(NEW).approved).toBe(false);
    expect((await accept({ track: 'online', bandId: HURT, coachIds: [YAIR] })).body.code).toBe('online_no_pack');
    expect((await accept({ track: 'online', bandId: null, coachIds: [YAIR], keepCoach: true })).body).toMatchObject({ ok: true, coachId: YAIR, packName: null });
    expect(person(NEW)).toMatchObject({ academy_track: 'online', academy_band_id: null });
    expect(coachesOf(NEW)).toEqual([YAIR]);
  });

  it('the track chosen here counts, not the one from before; no other word, and no coach chooses it', async () => {
    expect((await accept({ track: 'frontal', coachIds: [SAHAR] })).body.code).toBe('bad_request');
    as(SAHAR, 'academy_coach');
    expect((await accept({ track: 'teams', bandId: null })).status).toBe(403);
    as(BOSS, 'academy_manager');
    person(NEW).academy_track = 'online';
    expect((await accept({ track: 'teams', bandId: HURT, coachIds: [SAHAR] })).status).toBe(200);
  });

  it('accepting to ONLINE takes them out of a pack they were in, and no pack takes a trainee of ONLINE', async () => {
    person(NEW).academy_band_id = B5;
    expect((await accept({ track: 'online', coachIds: [YAIR] })).status).toBe(200);
    expect(person(NEW).academy_band_id).toBeNull();
    person(C).academy_track = 'online';
    expect((await move(SUB, [{ athleteId: C, from: null }])).body.people).toEqual([{ athleteId: C, ok: false, code: 'online_no_pack' }]);
    expect(person(C).academy_band_id ?? null).toBeNull();
  });
});

describe('placed ahead of the acceptance', () => {
  const waits = () => Object.assign(person(NEW), { onboarding_status: 'academy_pending' });
  const board = async () => (await said(await (await import('@/app/api/admin/packs-both/route')).GET(req()))).body.academy.members as Row[];

  it('whoever runs the academy puts an applicant in a pack: its coach is theirs, they stay outside, and nobody is told', async () => {
    waits();
    expect((await move(SUB, [{ athleteId: NEW, from: null }])).body.people).toEqual([{ athleteId: NEW, ok: true, coach: { id: SAHAR, name: 'סהר' } }]);
    expect(person(NEW)).toMatchObject({ academy_band_id: SUB, approved: false, status: 'invited' });
    expect(coachesOf(NEW)).toEqual([SAHAR]);
    expect(h.told).toEqual([]);
    expect(h.mails).toEqual([]);
  });

  it('the packs page shows them as waiting: to the manager always, to a coach once they have a pack', async () => {
    waits();
    expect((await board()).find((m) => m.athleteId === NEW)).toMatchObject({ waiting: true, band: null, name: expect.stringContaining('(מחכה לאישור)') });
    as(YAIR, 'academy_coach');
    expect((await board()).some((m) => m.athleteId === NEW)).toBe(false);
    person(NEW).academy_band_id = SUB;
    expect((await board()).find((m) => m.athleteId === NEW)).toMatchObject({ waiting: true, mine: false, band: { id: SUB } });
    db.tables.academy_candidates[0].archived_at = '2027-01-02T00:00:00Z';
    expect((await board()).some((m) => m.athleteId === NEW)).toBe(false);
  });

  it('an app that says no pack accepts into it, with its coach, whoever it names', async () => {
    waits();
    await move(SUB, [{ athleteId: NEW, from: null }]);
    const r = await accept({ coachIds: [YAIR] });
    expect(r).toMatchObject({ status: 200, body: { coachIds: [SAHAR], packName: 'SUB 3:20' } });
    expect(person(NEW)).toMatchObject({ approved: true, academy_band_id: SUB });
    expect(coachesOf(NEW)).toEqual([SAHAR]);
    expect(h.told.filter((t) => t.kind === 'academy_trainee_assigned').map((t) => t.athleteId)).toEqual([SAHAR]);
  });

  it('with no coach named at all too, and the card says both before it', async () => {
    waits();
    await move(SUB, [{ athleteId: NEW, from: null }]);
    const card = (await said(await (await import('@/app/api/academy/candidates/route')).GET(req()))).body.candidates[0];
    expect(card).toMatchObject({ coachName: 'סהר · SUB 3:20', bandId: SUB, coachIds: [SAHAR] });
    expect((await accept({})).body).toMatchObject({ coachIds: [SAHAR], packName: 'SUB 3:20' });
  });

  it('a pack that closed since is not theirs, and an academy coach does not place an applicant', async () => {
    waits();
    person(NEW).academy_band_id = SHUT; person(NEW).academy_coach_id = YAIR;
    expect((await accept({})).body).toMatchObject({ coachIds: [YAIR], packName: null });
    Object.assign(person(NEW), { approved: false, academy_band_id: null });
    as(YAIR, 'academy_coach');
    expect((await move(B4, [{ athleteId: NEW, from: null }])).body.people[0].ok).toBe(false);
  });
});

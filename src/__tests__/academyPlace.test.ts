import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FOCUS_OF, GROUP_OF, keepStaffPlace, parsePlace, withPlace } from '@/lib/academy/place';
import { mergeIntake } from '@/lib/academy/sheet-import';
import { trackFromForm } from '@/lib/academy/online';
import { buildLeads } from '@/lib/admin/leads';

/** The staff's choice of a track and a level for an applicant, and the move to the club and back (lib/academy/place*). */

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};
const fail: { table: string; op: string } = { table: '', op: '' };
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: () => resolveVerifiedCaller(), isStaffRole: () => true }));

class Q implements PromiseLike<{ data: unknown; error: unknown }> {
  private f: Array<(r: Row) => boolean> = [];
  private op = 'select';
  private v: Row = {};
  constructor(private t: string) {}
  select() { return this; }
  eq(c: string, v: unknown) { this.f.push((r) => r[c] === v); return this; }
  is(c: string, v: unknown) { this.f.push((r) => (r[c] ?? null) === v); return this; }
  in(c: string, v: unknown[]) { this.f.push((r) => v.includes(r[c])); return this; }
  ilike(c: string, v: string) { this.f.push((r) => String(r[c] ?? '').toLowerCase() === v.replace(/\\/g, '').toLowerCase()); return this; }
  or(s: string) { expect(s).toBe('approved.is.null,approved.eq.false'); this.f.push((r) => !r.approved); return this; }
  insert(v: Row) { this.op = 'insert'; this.v = v; return this; }
  update(v: Row) { this.op = 'update'; this.v = v; return this; }
  upsert(v: Row) { return this.insert(v); }
  delete() { this.op = 'delete'; return this; }
  private run() {
    if (fail.table === this.t && fail.op === this.op) return { data: null, error: { code: 'XX000', message: 'boom' } };
    if (this.op === 'insert') {
      if (this.t === 'signup_requests' && db[this.t].some((r) => r.email === this.v.email && r.status === 'pending')) return { data: null, error: { code: '23505' } };
      const row = { id: `new-${db[this.t].length}`, ...this.v };
      db[this.t].push(row);
      return { data: [row], error: null };
    }
    const hit = db[this.t].filter((r) => this.f.every((f) => f(r)));
    if (this.op === 'update') hit.forEach((r) => Object.assign(r, this.v));
    if (this.op === 'delete') db[this.t] = db[this.t].filter((r) => !hit.includes(r));
    return { data: hit.map((r) => ({ ...r })), error: null };
  }
  private one() { const { data, error } = this.run(); return Promise.resolve({ data: data?.[0] ?? null, error }); }
  single() { return this.one(); }
  maybeSingle() { return this.one(); }
  then<A, B>(ok?: ((v: { data: unknown; error: unknown }) => A | PromiseLike<A>) | null, no?: ((e: unknown) => B | PromiseLike<B>) | null) { return Promise.resolve(this.run()).then(ok, no); }
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => new Q(t) }) }));
vi.mock('@/lib/constants', async (real) => ({ ...(await real<object>()), COACH_ID: 'club' }));

const { PATCH } = await import('@/app/api/academy/candidates/route');
const patch = async (body: Row) => {
  const res = await PATCH(new Request('http://x/api/academy/candidates', { method: 'PATCH', body: JSON.stringify({ id: 'c1', ...body }) }));
  return { status: res.status, body: await res.json() };
};
const as = (roles: string[]) => resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { email: 's@x.com', athleteId: 's1', role: roles[0], roles, isStaff: true, isSuperUser: false } });

const FORM = { focus: FOCUS_OF.online, group: GROUP_OF.get(9), runningHistory: 'רץ שנה' };
const card = () => db.academy_candidates[0];
const account = () => db.athletes[0];

beforeEach(() => {
  fail.table = ''; fail.op = '';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db.academy_candidates = [{ id: 'c1', name: 'נועה דמו', email: 'demo@example.com', phone: '050-0000000', athlete_id: 'a1', accepted_at: null, archived_at: null, archived_reason: null, intake: { ...FORM } }];
  db.athletes = [{ id: 'a1', coach_id: 'club', email: 'demo@example.com', approved: false, status: 'invited', role: 'academy_user', is_academy: true, onboarding_status: 'academy_pending', academy_intake: { ...FORM }, academy_track: null }];
  db.signup_requests = [];
  db.academy_candidate_events = [];
  as(['academy_manager']);
});

describe('the words that are written', () => {
  it('are the form\'s own, so every reader of the form reads them', () => {
    expect([trackFromForm(FOCUS_OF.teams), trackFromForm(FOCUS_OF.online)]).toEqual(['frontal', 'online']);
    expect([...GROUP_OF.keys()].sort()).toEqual([4, 5, 6, 7, 8, 9]);
  });
  it('refuses anything else', () => {
    for (const bad of [{}, { track: 'club' }, { level: 3 }, { level: '7' }, { track: 'teams', level: 10 }]) expect(parsePlace(bad)).toBeNull();
    expect(parsePlace({ track: null, level: 7 })).toEqual({ track: null, level: 7 });
  });
  it('keeps the person\'s own answer, once', () => {
    const one = withPlace(FORM, { level: 7 }, { at: 't1', by: 's1' });
    const two = withPlace(one, { level: 6 }, { at: 't2', by: 's2' });
    expect(two).toMatchObject({ group: GROUP_OF.get(6), focus: FORM.focus, runningHistory: 'רץ שנה', staffPlace: { at: 't2', by: 's2', group: { form: FORM.group } } });
    expect((two.staffPlace as Row).focus).toBeUndefined();
  });
  it('a form sent again does not undo what staff chose, and cannot write the mark itself', () => {
    const chosen = withPlace(FORM, { track: 'teams' }, { at: 't1', by: 's1' });
    const merged = mergeIntake(chosen, { ...FORM, group: GROUP_OF.get(5), staffPlace: { by: 'me' } })!;
    expect(merged).toMatchObject({ focus: FOCUS_OF.teams, group: GROUP_OF.get(5), staffPlace: { by: 's1', focus: { form: FORM.focus } } });
    expect(keepStaffPlace(null, { a: 1, staffPlace: {} })).toEqual({ a: 1 });
  });
});

describe('place', () => {
  it('saves the track and the level on the card and on the waiting account', async () => {
    expect((await patch({ action: 'place', track: 'teams', level: 7 })).status).toBe(200);
    for (const intake of [card().intake, account().academy_intake]) expect(intake).toMatchObject({ focus: FOCUS_OF.teams, group: GROUP_OF.get(7), runningHistory: 'רץ שנה' });
    expect(account()).toMatchObject({ academy_track: 'frontal', academy_track_source: 'staff' });
  });
  it('a card with no answers of its own takes the account\'s along', async () => {
    card().intake = null;
    await patch({ action: 'place', level: 6 });
    expect(card().intake).toMatchObject({ runningHistory: 'רץ שנה', group: GROUP_OF.get(6) });
  });
  it('a level alone leaves the track, and a club member\'s own row is never written', async () => {
    Object.assign(account(), { approved: true, is_academy: false, onboarding_status: 'active' });
    const before = { ...account() };
    expect((await patch({ action: 'place', track: 'teams' })).status).toBe(200);
    expect(account()).toEqual(before);
  });
  it('only the academy manager and admins', async () => {
    for (const [roles, status] of [[['academy_coach'], 403], [['coach'], 403], [['runner'], 403], [['admin'], 200]] as const) {
      as([...roles]);
      for (const body of [{ action: 'place', level: 7 }]) expect((await patch(body)).status, roles[0]).toBe(status);
    }
    as(['coach']);
    expect((await patch({ action: 'to_club' })).status).toBe(403);
  });
  it('not after the acceptance, not in the archive, not under 21', async () => {
    card().accepted_at = 't';
    expect((await patch({ action: 'place', level: 7 })).body.code).toBe('accepted');
    Object.assign(card(), { accepted_at: null, archived_at: 't' });
    expect((await patch({ action: 'place', level: 7 })).body.code).toBe('archived');
    Object.assign(card(), { archived_at: null });
    account().is_youth = true;
    expect((await patch({ action: 'place', track: 'teams' })).body.code).toBe('u21_member');
  });
  it('the account could not be written: the card goes back too', async () => {
    fail.table = 'athletes'; fail.op = 'update';
    expect((await patch({ action: 'place', level: 7 })).status).toBe(500);
    expect(card().intake).toEqual(FORM);
  });
});

describe('to the club and back', () => {
  it('opens one club request, and the card rests in the archive', async () => {
    expect((await patch({ action: 'to_club' })).status).toBe(200);
    expect(db.signup_requests).toHaveLength(1);
    expect(db.signup_requests[0]).toMatchObject({ email: 'demo@example.com', status: 'pending', group_id: null, athlete_id: 'a1', full_name: 'נועה דמו', phone: '050-0000000' });
    expect(card()).toMatchObject({ archived_reason: 'עבר למועדון' });
    // The club's approval adopts this row, and must not make an academy trainee of them.
    expect(account()).toMatchObject({ is_academy: false, role: 'runner', onboarding_status: 'pending', approved: false });
  });
  for (const action of ['from_club', 'restore']) it(`${action} puts everything back`, async () => {
    const before = structuredClone(db.athletes);
    await patch({ action: 'to_club' });
    expect((await patch({ action })).status).toBe(200);
    expect(db.signup_requests).toEqual([]);
    expect(db.athletes).toEqual(before);
    expect(card()).toMatchObject({ archived_at: null, archived_reason: null, intake: FORM });
  });
  it('the club decided: there is no way back from here', async () => {
    await patch({ action: 'to_club' });
    db.signup_requests[0].status = 'approved';
    expect((await patch({ action: 'from_club' })).body.code).toBe('decided');
    expect(card().archived_at).toBeTruthy();
  });
  it('a request the person sent themself is used, and never deleted', async () => {
    db.signup_requests = [{ id: 'own', email: 'demo@example.com', status: 'pending', source: 'public-form' }];
    await patch({ action: 'to_club' });
    expect(db.signup_requests).toHaveLength(1);
    await patch({ action: 'from_club' });
    expect(db.signup_requests.map((r) => r.id)).toEqual(['own']);
  });
  it('refuses somebody who has an account, or no address', async () => {
    account().approved = true;
    expect((await patch({ action: 'to_club' })).body.code).toBe('has_account');
    Object.assign(card(), { athlete_id: null, email: null });
    expect((await patch({ action: 'to_club' })).body.code).toBe('no_email');
    expect(db.signup_requests).toEqual([]);
  });
  it('a write that failed leaves everything as it was', async () => {
    for (const table of ['academy_candidates', 'athletes']) {
      fail.table = table; fail.op = 'update';
      expect((await patch({ action: 'to_club' })).status).toBe(500);
      fail.table = '';
      expect(db.signup_requests).toEqual([]);
      expect(card()).toMatchObject({ archived_at: null, intake: FORM });
      expect(account().is_academy).toBe(true);
    }
  });
  it('the list of inquiries shows them as the club\'s', () => {
    const lead = (status: string) => buildLeads({
      now: '2027-01-01T08:00:00Z', athletes: [], candidateEvents: [], u21: [],
      signups: [{ id: 's', email: 'demo@example.com', status, source: 'academy-move', channel: null, fullName: 'נועה דמו', phone: null, createdAt: '2027-01-01T07:00:00Z', athleteId: null, decisionNote: null }] as never,
      candidates: [{ id: 'c1', name: 'נועה דמו', email: 'demo@example.com', phone: null, createdAt: '2026-12-30T07:00:00Z', archivedAt: '2027-01-01T07:00:00Z' }] as never,
    })[0];
    expect(lead('pending')).toMatchObject({ track: 'club', stage: 'pending', since: '2026-12-30T07:00:00Z' });
    expect(lead('rejected')).toMatchObject({ track: 'academy', stage: 'archived' });
  });
});

it('undoing the call takes the old mark with it', async () => {
  db.academy_candidate_events = [{ candidate_id: 'c1', stage: 'intro_call' }, { candidate_id: 'c1', stage: 'characterization' }, { candidate_id: 'c1', stage: 'form' }];
  await patch({ action: 'unstep', stage: 'characterization' });
  expect(db.academy_candidate_events.map((e) => e.stage)).toEqual(['form']);
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  applicationDeletable, daysBetween, deriveLeft, groupByCoach, monthsBetween, otherCoachNames, parseBulk, rowLine, waPhone, waShareUrl,
  type ApplicantRow,
} from '@/lib/academy/manage';
import type { AcademyMember } from '@/lib/academy/members';

// ── An in-memory PostgREST, enough for the people tab's routes ───────────────

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};
const writes: Array<{ table: string; op: 'update' | 'insert' | 'delete' | 'upsert'; row?: Row; filters: Array<[string, unknown]> }> = [];
/** Tables whose reads fail, and how. */
const failing: Record<string, { code: string; message: string }> = {};

class Query {
  private filters: Array<[string, (r: Row) => boolean, string, unknown]> = [];
  private op: 'select' | 'update' | 'insert' | 'delete' | 'upsert' = 'select';
  private payload: Row | null = null;
  private many: Row[] = [];
  private head = false;
  constructor(private table: string) {}
  select(_cols?: string, opts?: { count?: string; head?: boolean }) { if (this.op === 'select') this.head = !!opts?.head; return this; }
  update(row: Row) { this.op = 'update'; this.payload = row; return this; }
  insert(row: Row) { this.op = 'insert'; this.payload = row; return this; }
  delete() { this.op = 'delete'; return this; }
  // The link table's upsert (migration 135): insert what isn't there by (athlete_id, coach_id).
  upsert(rows: Row[]) { this.op = 'upsert'; this.many = rows; return this; }
  eq(col: string, v: unknown) { this.filters.push([col, (r) => col === 'coach_id' && this.table === 'athletes' ? true : r[col] === v, 'eq', v]); return this; }
  in(col: string, vs: unknown[]) { this.filters.push([col, (r) => vs.includes(r[col]), 'in', vs]); return this; }
  is(col: string, v: unknown) { this.filters.push([col, (r) => (r[col] ?? null) === v, 'is', v]); return this; }
  order() { return this; }
  limit() { return this; }
  range() { return this; }
  private matches() { return (db[this.table] || []).filter((r) => this.filters.every(([, f]) => f(r))); }
  private run() {
    if (failing[this.table] && this.op === 'select') return { data: null, error: failing[this.table], count: null };
    const rows = this.matches();
    const filters = this.filters.map(([c, , , v]) => [c, v] as [string, unknown]);
    if (this.op === 'update') {
      writes.push({ table: this.table, op: 'update', row: this.payload!, filters });
      for (const r of rows) Object.assign(r, this.payload);
      return { data: rows, error: null };
    }
    if (this.op === 'insert') {
      writes.push({ table: this.table, op: 'insert', row: this.payload!, filters });
      const row = { id: `new-${writes.length}`, ...(this.table === 'academy_candidates' ? { created_at: new Date().toISOString() } : {}), ...this.payload };
      (db[this.table] ||= []).push(row);
      return { data: row, error: null };
    }
    if (this.op === 'upsert') {
      const t = (db[this.table] ||= []);
      for (const row of this.many) {
        writes.push({ table: this.table, op: 'upsert', row, filters });
        if (!t.some((r) => r.athlete_id === row.athlete_id && r.coach_id === row.coach_id)) t.push({ ...row });
      }
      return { data: null, error: null };
    }
    if (this.op === 'delete') {
      writes.push({ table: this.table, op: 'delete', filters });
      db[this.table] = (db[this.table] || []).filter((r) => !rows.includes(r));
      return { data: null, error: null };
    }
    return { data: this.head ? null : rows.map((r) => ({ ...r })), error: null, count: rows.length };
  }
  maybeSingle() { const r = this.run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data }); }
  single() { return this.maybeSingle(); }
  then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(this.run()).then(res, rej); }
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => new Query(t) }) }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'club' }));
const pushes: Array<{ athleteId: string; kind: string; title: string; body: string }> = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: vi.fn(async (o: { athleteId: string; kind: string; copy: (l: 'he') => { title: string; body: string } }) => {
    pushes.push({ athleteId: o.athleteId, kind: o.kind, ...o.copy('he') });
  }),
}));
const leftThread = vi.fn(async (..._a: unknown[]) => {});
vi.mock('@/lib/academy/thread-server', async (orig) => ({ ...(await orig<object>()), syncAcademyThreadCoaches: async () => ({ members: [], removed: [] }), leaveAcademyThread: (...a: unknown[]) => leftThread(...a) }));
vi.mock('@/lib/stream/server', async (orig) => ({ ...(await orig<object>()), getStreamServerClient: () => ({}) }));
const caller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: caller() }),
}));

const people = await import('@/app/api/academy/members/people/route');
const bulk = await import('@/app/api/academy/members/bulk/route');
const application = await import('@/app/api/academy/members/application/route');
const { APPLICANT_DATA_TABLES } = await import('@/lib/academy/manage-server');

const manager = { athleteId: 'mgr', role: 'runner', roles: ['runner', 'academy_manager'], isStaff: true, isSuperUser: false, email: 'm' };
const coach = { athleteId: 'dana', role: 'academy_coach', roles: ['academy_coach'], isStaff: true, isSuperUser: false, email: 'd' };

const post = (body: unknown) => bulk.POST(new Request('http://x/api/academy/members/bulk', { method: 'POST', body: JSON.stringify(body) }));
const del = (body: unknown) => application.DELETE(new Request('http://x/api/academy/members/application', { method: 'DELETE', body: JSON.stringify(body) }));

const athlete = (o: Row): Row => ({
  role: 'runner', extra_roles: null, status: 'active', approved: true, approved_at: '2025-01-01', is_academy: false,
  onboarding_status: 'complete', academy_coach_id: null, academy_joined_on: null, academy_band_id: null,
  garmin_auth: null, strava_auth: null, created_at: '2025-01-01T00:00:00Z', coach_id: 'club', ...o,
});

beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  for (const k of Object.keys(failing)) delete failing[k];
  writes.length = 0;
  pushes.length = 0;
  db.athletes = [
    athlete({ id: 'mgr', name: 'Manager', extra_roles: ['academy_manager'] }),
    athlete({ id: 'dana', name: 'Dana Levi', role: 'academy_coach' }),
    athlete({ id: 'guy', name: 'Guy Ziv', role: 'runner', extra_roles: ['academy_coach'] }),
    athlete({ id: 'plain', name: 'Plain Runner' }),
    athlete({ id: 't1', name: 'Yoav Cohen', is_academy: true, academy_coach_id: 'dana', academy_joined_on: '2026-08-12', academy_band_id: 'b3' }),
    athlete({ id: 't2', name: 'Noa Barak', is_academy: true, academy_coach_id: 'dana', academy_joined_on: '2026-06-01' }),
    // Left in September, coached by Guy.
    athlete({ id: 'gone', name: 'Tal Ben', academy_joined_on: '2026-05-01' }),
    // The form's own account: never approved, nothing attached.
    athlete({ id: 'app', name: 'Lior Katz', approved: false, approved_at: null, status: 'invited', role: 'academy_user', is_academy: true, onboarding_status: 'academy_pending', created_at: '2026-10-04T08:00:00Z' }),
  ];
  db.academy_coach_history = [
    { athlete_id: 'gone', coach_id: 'guy', started_on: '2026-05-01', ended_on: '2026-09-09' },
    { athlete_id: 't1', coach_id: 'dana', started_on: '2026-08-12', ended_on: null },
  ];
  db.academy_bands = [{ id: 'b3', name: 'דבוקה 3', active: true }, { id: 'b4', name: 'דבוקה 4', active: true }];
  db.academy_candidates = [
    { id: 'c-app', name: 'Lior Katz', athlete_id: 'app', created_at: '2026-10-04', archived_at: null, accepted_at: null },
    { id: 'c-member', name: 'Plain Runner', athlete_id: 'plain', created_at: '2026-10-03', archived_at: null, accepted_at: null },
  ];
  db.academy_candidate_events = [
    { candidate_id: 'c-app', stage: 'form', occurred_at: '2026-10-04T08:00:00Z' },
    { candidate_id: 'c-member', stage: 'form', occurred_at: '2026-10-03T08:00:00Z' },
  ];
  db.athlete_activities = [{ athlete_id: 'plain', id: 'a1' }];
});

// ── Pure ────────────────────────────────────────────────────────────────────

const member = (o: Partial<AcademyMember>): AcademyMember => ({
  athleteId: 'x', name: 'X', email: '', avatarUrl: null, groupId: null, groupName: null,
  academyCoachId: 'dana', academyCoachName: 'Dana', band: null, paceOffsetSec: null, status: 'active', role: 'runner',
  approved: true, hasWatch: true, hasGarmin: true, hasStrava: false, joinedAt: null, academyJoinedOn: '2026-07-01',
  weekKm: 10, weekRuns: 2, weekDurationMin: 60, totalKm: 100, totalRuns: 10, lastActivityAt: null, daysSinceActivity: 1,
  plannedCount: 4, completedCount: 3, completionRate: 0.75, attention: [], ...o,
  academyCoachIds: o.academyCoachIds ?? ((o.academyCoachId === undefined ? 'dana' : o.academyCoachId) ? [o.academyCoachId === undefined ? 'dana' : o.academyCoachId!] : []),
  academyCoachNames: o.academyCoachNames ?? ((o.academyCoachId === undefined ? 'dana' : o.academyCoachId) ? [o.academyCoachName === undefined ? 'Dana' : o.academyCoachName || ''] : []),
});

describe('grouping the roster by coach', () => {
  it('puts the busiest coach first, sorts names, and the unpaired last', () => {
    const s = groupByCoach([
      member({ athleteId: '1', name: 'Zed', academyCoachId: 'guy', academyCoachName: 'Guy' }),
      member({ athleteId: '2', name: 'Bea', academyCoachId: 'dana', academyCoachName: 'Dana' }),
      member({ athleteId: '3', name: 'Ann', academyCoachId: 'dana', academyCoachName: 'Dana' }),
      member({ athleteId: '4', name: 'Raz', academyCoachId: null, academyCoachName: null }),
    ]);
    expect(s.map((x) => [x.coachId, x.members.map((m) => m.name)])).toEqual([
      ['dana', ['Ann', 'Bea']], ['guy', ['Zed']], [null, ['Raz']],
    ]);
  });
});

describe('the row line', () => {
  const today = '2026-10-06';
  it('says what needs attention before the routine numbers', () => {
    expect(rowLine(member({ hasWatch: false }), today)).toEqual({ kind: 'no_watch' });
    expect(rowLine(member({ daysSinceActivity: 6 }), today)).toEqual({ kind: 'inactive', days: 6 });
    expect(rowLine(member({ academyJoinedOn: '2026-10-02', academyCoachId: null }), today)).toEqual({ kind: 'new', days: 4 });
    expect(rowLine(member({ daysSinceActivity: null, totalRuns: 0 }), today)).toEqual({ kind: 'never_ran' });
  });
  it('otherwise since-when and this week', () => {
    expect(rowLine(member({}), today)).toEqual({ kind: 'week', since: '2026-07-01', done: 3, planned: 4 });
    expect(rowLine(member({ plannedCount: 0 }), today)).toEqual({ kind: 'since', since: '2026-07-01' });
  });
  it('counts days and months', () => {
    expect(daysBetween('2026-10-01', '2026-10-06')).toBe(5);
    expect(daysBetween('2026-10-06', '2026-10-01')).toBe(0);
    expect(monthsBetween('2026-05-01', '2026-09-09')).toBe(4);
  });
});

describe('who left', () => {
  it('reads the join stamp and the coach history; skips members, removed and unapproved accounts', () => {
    const left = deriveLeft(
      [
        { id: 'a', name: 'A', is_academy: false, academy_joined_on: '2026-05-01' },
        { id: 'b', name: 'B', is_academy: false, academy_joined_on: null },
        { id: 'c', name: 'C', is_academy: true, academy_joined_on: '2026-05-01' },
        { id: 'd', name: 'D', is_academy: false, academy_joined_on: '2026-01-01', status: 'removed' },
        { id: 'e', name: 'E', is_academy: false, academy_joined_on: null },
      ],
      [
        { athlete_id: 'a', coach_id: 'dana', started_on: '2026-05-01', ended_on: '2026-07-01' },
        { athlete_id: 'a', coach_id: 'guy', started_on: '2026-07-01', ended_on: '2026-09-09' },
        // Accepted from the funnel (no join stamp), then removed.
        { athlete_id: 'b', coach_id: 'dana', started_on: '2026-06-01', ended_on: '2026-08-02' },
      ],
      new Map([['dana', 'Dana Levi'], ['guy', 'Guy Ziv']]),
      '2026-10-06',
    );
    expect(left.map((l) => [l.athleteId, l.leftOn, l.previousCoachId, l.previousCoachName, l.monthsIn])).toEqual([
      ['a', '2026-09-09', 'guy', 'Guy Ziv', 4],
      ['b', '2026-08-02', 'dana', 'Dana Levi', 2],
    ]);
  });
});

describe('which applications may be deleted', () => {
  const form: ApplicantRow = { id: 'x', approved: false, approved_at: null, status: 'invited', role: 'academy_user', onboarding_status: 'academy_pending' };
  const facts = { dataRows: 0, coachesSomeone: false };
  it('only the form’s own, untouched account', () => {
    expect(applicationDeletable(form, facts)).toEqual({ ok: true });
  });
  it.each([
    ['approved', { approved: true }],
    ['approved', { approved: null }],
    ['approved', { approved: undefined }],
    ['approved', { approved_at: '2026-01-01' }],
    ['not_form_account', { onboarding_status: 'complete' }],
    ['not_form_account', { status: 'active' }],
    ['staff', { role: 'coach' }],
    ['staff', { extra_roles: ['academy_coach'] }],
    ['connected', { strava_auth: { token: 1 } }],
    ['paired', { academy_coach_id: 'dana' }],
    ['paired', { academy_joined_on: '2026-01-01' }],
  ])('refuses: %s', (reason, patch) => {
    expect(applicationDeletable({ ...form, ...patch } as ApplicantRow, facts)).toEqual({ ok: false, reason });
  });
  it('refuses when the account has data or coaches someone', () => {
    expect(applicationDeletable(form, { dataRows: 1, coachesSomeone: false })).toEqual({ ok: false, reason: 'has_data' });
    expect(applicationDeletable(form, { dataRows: 0, coachesSomeone: true })).toEqual({ ok: false, reason: 'coaches_someone' });
  });
});

describe('the bulk body', () => {
  it('validates the action, the ids and the fields each action needs', () => {
    expect(parseBulk({ action: 'nope', athleteIds: ['a'] })).toBe('Unknown action');
    expect(parseBulk({ action: 'remove', athleteIds: [] })).toBe('athleteIds is required');
    expect(parseBulk({ action: 'coach', athleteIds: ['a'] })).toMatch(/coachId or coachIds is required/);
    expect(parseBulk({ action: 'addCoach', athleteIds: ['a'] })).toMatch(/coachId or coachIds is required/);
    expect(parseBulk({ action: 'removeCoach', athleteIds: ['a'], coachId: null })).toMatch(/coachId is required/);
    expect(parseBulk({ action: 'coach', athleteIds: ['a'], coachIds: 'dana' })).toMatch(/must be an array/);
    expect(parseBulk({ action: 'coach', athleteIds: ['a'], coachIds: ['dana', 'a'] })).toMatch(/own coach/);
    expect(parseBulk({ action: 'coach', athleteIds: ['a'], coachIds: ['dana', ' guy ', 'dana', ''] })).toMatchObject({ coachIds: ['dana', 'guy'] });
    expect(parseBulk({ action: 'band', athleteIds: ['a'], bandId: null, coachIds: ['dana'] })).toMatchObject({ coachIds: null });
    expect(parseBulk({ action: 'band', athleteIds: ['a'] })).toMatch(/bandId is required/);
    expect(parseBulk({ action: 'coach', athleteIds: ['a'], coachId: 'a' })).toMatch(/own coach/);
    expect(parseBulk({ action: 'remove', athleteIds: Array.from({ length: 101 }, (_, i) => `i${i}`) })).toMatch(/At most/);
    expect(parseBulk({ action: 'coach', athleteIds: ['a', 'a', ' b '], coachId: null, notify: true })).toMatchObject({
      athleteIds: ['a', 'b'], coachId: null, notify: true, hasCoach: true,
    });
  });
});

describe('WhatsApp links', () => {
  it('turns an Israeli number into wa.me form, and drops what is not a phone', () => {
    expect(waPhone('054-123 4567')).toBe('972541234567');
    expect(waPhone('+972 54 123 4567')).toBe('972541234567');
    expect(waPhone('12')).toBeNull();
    expect(waShareUrl(null, 'a b')).toBe('https://wa.me/?text=a%20b');
  });
});

// ── Routes ──────────────────────────────────────────────────────────────────

describe('GET /api/academy/members/people', () => {
  it('is the manager’s', async () => {
    caller.mockReturnValue(coach);
    expect((await people.GET(new Request('http://x/api/academy/members/people'))).status).toBe(403);
  });

  it('lists who left with their last coach, who is waiting, and who could be added', async () => {
    caller.mockReturnValue(manager);
    const body = await (await people.GET(new Request('http://x/api/academy/members/people'))).json();
    expect(body.left).toEqual([expect.objectContaining({ athleteId: 'gone', leftOn: '2026-09-09', previousCoachId: 'guy', previousCoachName: 'Guy Ziv' })]);
    expect(body.pending).toEqual([
      expect.objectContaining({ athleteId: 'app', candidateId: 'c-app', clubMember: false, deletable: true }),
      expect.objectContaining({ athleteId: 'plain', candidateId: 'c-member', clubMember: true, deletable: false }),
    ]);
    const addable = body.addable.map((a: { athleteId: string }) => a.athleteId);
    expect(addable).toContain('plain');
    expect(addable).not.toContain('t1');
    expect(addable).not.toContain('app');
  });

  it('a list that was not read is an error, not "nobody left" or "nobody is waiting"', async () => {
    caller.mockReturnValue(manager);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const get = () => people.GET(new Request('http://x/api/academy/members/people'));
    for (const table of ['academy_coach_history', 'academy_candidates', 'academy_candidate_events', 'academy_trainee_coaches']) {
      failing[table] = { code: '57014', message: 'canceling statement due to statement timeout' };
      expect((await get()).status, table).toBe(500);
      // Not there yet is still nobody.
      failing[table] = { code: 'PGRST205', message: 'not found' };
      expect((await get()).status, table).toBe(200);
      delete failing[table];
    }
  });
});

describe('POST /api/academy/members/bulk', () => {
  const clubCoach = { athleteId: 'plain', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false, email: 'p' };
  const STAFF: [string, object][] = [['academy coach', coach], ['club coach', clubCoach]];

  it.each(STAFF)('%s: everything but the single move is refused and writes nothing', async (_n, who) => {
    caller.mockReturnValue(who);
    const one = { athleteIds: ['gone'], action: 'add' };
    for (const body of [
      { action: 'remove', athleteIds: ['t1', 't2'] }, { action: 'add', athleteIds: ['gone', 'guy'] },
      { ...one, coachId: 'guy' }, { ...one, coachIds: ['guy'] }, { ...one, bandId: 'b3' }, { ...one, existing: true },
      { ...one, existing: true, trainingSince: '2025-01' },
      { action: 'restore', athleteIds: ['gone'] }, { action: 'undoMove', athleteIds: ['t1'] },
      { action: 'coach', athleteIds: ['t1'], coachId: null }, { action: 'addCoach', athleteIds: ['t1'], coachId: 'guy' },
      { action: 'removeCoach', athleteIds: ['t1'], coachId: 'dana' }, { action: 'band', athleteIds: ['t1'], bandId: 'b4' },
      { action: 'nonsense', athleteIds: ['t1'] }, {},
    ]) expect((await post(body)).status, JSON.stringify(body)).toBe(403);
    expect(writes).toHaveLength(0);
    expect(pushes).toHaveLength(0);
  });

  it.each(STAFF)('%s moves one runner in, with no coach, and the runner is told also when the app did not ask', async (_n, who) => {
    caller.mockReturnValue(who);
    // As the app sends it, and without `notify`.
    expect((await (await post({ action: 'add', athleteIds: ['gone'], coachIds: [] })).json()).results).toEqual([{ athleteId: 'gone', ok: true, coachId: null, coachIds: [] }]);
    expect(db.athletes.find((a) => a.id === 'gone')).toMatchObject({ is_academy: true, academy_coach_id: null });
    expect(pushes.map((p) => `${p.athleteId}:${p.kind}`)).toEqual(['gone:academy_joined']);
  });

  it('a club coach moves one trainee out: the trainee and their coach are told', async () => {
    caller.mockReturnValue(clubCoach);
    expect((await (await post({ action: 'remove', athleteIds: ['t1'] })).json()).results).toEqual([{ athleteId: 't1', ok: true }]);
    expect(db.athletes.find((a) => a.id === 't1')).toMatchObject({ is_academy: false, academy_coach_id: null });
    expect(pushes.map((p) => `${p.athleteId}:${p.kind}`).sort()).toEqual(['dana:academy_trainee_removed', 't1:academy_removed']);
    // Out of the academy, by a coach: not "the manager changed the coaches".
    const toCoach = pushes.find((p) => p.athleteId === 'dana')!;
    expect(toCoach.title).toContain('כבר לא באקדמיה');
    expect(toCoach.body).toBe('השיוך אליך הסתיים.');
  });

  it('an applicant who was not approved is not let in by a coach', async () => {
    caller.mockReturnValue(coach);
    db.athletes.find((a) => a.id === 'app')!.is_academy = false;
    writes.length = 0;
    expect((await (await post({ action: 'add', athleteIds: ['app'] })).json()).results[0]).toMatchObject({ ok: false, error: 'not_club_member' });
    expect(writes).toHaveLength(0);
  });

  it.each([['a runner', 'runner'], ['a trainee', 'academy_user']])('%s: 403 both ways, on themselves too', async (_n, role) => {
    caller.mockReturnValue({ athleteId: 'plain', role, roles: [role], isStaff: false, isSuperUser: false, email: 'p' });
    for (const body of [{ action: 'add', athleteIds: ['plain'] }, { action: 'add', athleteIds: ['gone'] }, { action: 'remove', athleteIds: ['t1'] }]) expect((await post(body)).status).toBe(403);
    expect(writes).toHaveLength(0);
  });

  it('400s a bad body', async () => {
    caller.mockReturnValue(manager);
    expect((await post({ action: 'coach', athleteIds: ['t1'] })).status).toBe(400);
  });

  it('moves trainees to a coach with history, and tells each trainee and the coach once', async () => {
    caller.mockReturnValue(manager);
    const body = await (await post({ action: 'coach', athleteIds: ['t1', 't2', 'plain'], coachId: 'guy', notify: true })).json();
    expect(body.results).toEqual([
      { athleteId: 't1', ok: true, coachId: 'guy', coachIds: ['guy'] },
      { athleteId: 't2', ok: true, coachId: 'guy', coachIds: ['guy'] },
      { athleteId: 'plain', ok: false, error: 'not_member' },
    ]);
    expect(db.athletes.find((a) => a.id === 't1')!.academy_coach_id).toBe('guy');
    expect(db.academy_coach_history.find((h) => h.athlete_id === 't1' && h.coach_id === 'dana')!.ended_on).not.toBeNull();
    expect(writes.filter((w) => w.table === 'academy_coach_history' && w.op === 'insert').map((w) => w.row!.athlete_id)).toEqual(['t1', 't2']);
    expect(pushes.map((p) => [p.athleteId, p.kind])).toEqual([
      ['t1', 'academy_coach_assigned'], ['t2', 'academy_coach_assigned'],
      // The coach they left is told too (the sheet's "להודיע … שנוספו או הוסרו").
      ['dana', 'academy_trainee_removed'], ['guy', 'academy_trainee_assigned'],
    ]);
    expect(pushes[3].title).toContain('2');
    expect(pushes[2].title).toContain('2');
  });

  it('is idempotent on the coach a trainee already has, and silent without notify', async () => {
    caller.mockReturnValue(manager);
    const body = await (await post({ action: 'coach', athleteIds: ['t1'], coachId: 'dana' })).json();
    expect(body.results[0]).toMatchObject({ ok: true, unchanged: true });
    expect(writes).toHaveLength(0);
    expect(pushes).toHaveLength(0);
  });

  it('refuses a coach who is not an academy coach', async () => {
    caller.mockReturnValue(manager);
    expect((await post({ action: 'coach', athleteIds: ['t1'], coachId: 'plain' })).status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it('sets the band, and 404s an unknown one', async () => {
    caller.mockReturnValue(manager);
    expect((await post({ action: 'band', athleteIds: ['t2'], bandId: 'nope' })).status).toBe(404);
    const body = await (await post({ action: 'band', athleteIds: ['t1', 't2'], bandId: 'b4' })).json();
    expect(body.ok).toBe(2);
    expect(db.athletes.find((a) => a.id === 't2')!.academy_band_id).toBe('b4');
  });

  it('removes from the academy and ends the pair, keeping the band', async () => {
    caller.mockReturnValue(manager);
    const body = await (await post({ action: 'remove', athleteIds: ['t1'] })).json();
    expect(body.ok).toBe(1);
    const t1 = db.athletes.find((a) => a.id === 't1')!;
    expect(t1).toMatchObject({ is_academy: false, academy_coach_id: null, academy_band_id: 'b3' });
    expect(db.academy_coach_history.find((h) => h.athlete_id === 't1')!.ended_on).not.toBeNull();
  });

  it('adds an approved club member with a coach and band; refuses members and applicants', async () => {
    caller.mockReturnValue(manager);
    const body = await (await post({ action: 'add', athleteIds: ['plain', 't1', 'app'], coachId: 'guy', bandId: 'b3', notify: true })).json();
    expect(body.results.map((r: { error?: string; ok: boolean }) => r.error ?? r.ok)).toEqual([true, 'already_member', 'already_member']);
    expect(db.athletes.find((a) => a.id === 'plain')).toMatchObject({ is_academy: true, academy_coach_id: 'guy', academy_band_id: 'b3' });
    expect(db.athletes.find((a) => a.id === 'plain')!.academy_joined_on).toBeTruthy();
    expect(pushes.map((p) => p.athleteId)).toEqual(['plain', 'guy']);
  });

  it('brings someone back with the coach they had', async () => {
    caller.mockReturnValue(manager);
    const body = await (await post({ action: 'restore', athleteIds: ['gone'] })).json();
    expect(body.results[0]).toMatchObject({ ok: true, coachId: 'guy' });
    expect(db.athletes.find((a) => a.id === 'gone')).toMatchObject({ is_academy: true, academy_coach_id: 'guy' });
  });
});

describe('several coaches per trainee (migration 135)', () => {
  it('replaces the set with coachIds, keeps the first as the legacy coach, and history follows the first', async () => {
    caller.mockReturnValue(manager);
    const body = await (await post({ action: 'coach', athleteIds: ['t1'], coachIds: ['dana', 'guy'], notify: true })).json();
    expect(body.results[0]).toMatchObject({ ok: true, coachId: 'dana', coachIds: ['dana', 'guy'] });
    expect(db.athletes.find((a) => a.id === 't1')!.academy_coach_id).toBe('dana');
    expect(db.academy_trainee_coaches.map((r) => `${r.athlete_id}:${r.coach_id}`).sort()).toEqual(['t1:dana', 't1:guy']);
    // The first coach didn't change, so the one-open-row history is untouched.
    expect(writes.filter((w) => w.table === 'academy_coach_history')).toHaveLength(0);
    expect(pushes.map((p) => [p.athleteId, p.kind])).toEqual([['t1', 'academy_coach_added'], ['guy', 'academy_trainee_assigned']]);
    expect(pushes[0].title).toContain('Guy');
  });

  it('addCoach adds one coach across many and keeps who they had; removeCoach drops just that one', async () => {
    caller.mockReturnValue(manager);
    const add = await (await post({ action: 'addCoach', athleteIds: ['t1', 't2'], coachId: 'guy' })).json();
    expect(add.results.map((r: { coachIds: string[] }) => r.coachIds)).toEqual([['dana', 'guy'], ['dana', 'guy']]);
    const again = await (await post({ action: 'addCoach', athleteIds: ['t1'], coachId: 'guy' })).json();
    expect(again.results[0]).toMatchObject({ ok: true, unchanged: true });

    const rm = await (await post({ action: 'removeCoach', athleteIds: ['t1'], coachId: 'dana' })).json();
    expect(rm.results[0]).toMatchObject({ ok: true, coachId: 'guy', coachIds: ['guy'] });
    // The legacy column moves to the remaining coach, and the history with it.
    expect(db.athletes.find((a) => a.id === 't1')!.academy_coach_id).toBe('guy');
    expect(db.academy_coach_history.find((h) => h.athlete_id === 't1' && h.coach_id === 'dana')!.ended_on).not.toBeNull();
    expect(db.academy_coach_history.find((h) => h.athlete_id === 't1' && h.coach_id === 'guy' && h.ended_on == null)).toBeTruthy();
    expect(db.academy_trainee_coaches.filter((r) => r.athlete_id === 't1').map((r) => r.coach_id)).toEqual(['guy']);
  });

  it('before 135 is pasted: one coach works as today, a set of two is refused and nothing is written', async () => {
    caller.mockReturnValue(manager);
    failing.academy_trainee_coaches = { code: '42P01', message: 'relation "academy_trainee_coaches" does not exist' };
    const two = await (await post({ action: 'coach', athleteIds: ['t1'], coachIds: ['dana', 'guy'] })).json();
    expect(two.results[0]).toMatchObject({ ok: false, error: 'no_schema' });
    expect(writes).toHaveLength(0);
    const one = await (await post({ action: 'coach', athleteIds: ['t1'], coachIds: ['guy'] })).json();
    expect(one.results[0]).toMatchObject({ ok: true, coachIds: ['guy'] });
    expect(db.athletes.find((a) => a.id === 't1')!.academy_coach_id).toBe('guy');
  });

  it('a shared trainee sits under each coach, tagged with the others', () => {
    const shared = member({ athleteId: 's', name: 'Yoav', academyCoachId: 'dana', academyCoachName: 'Dana', academyCoachIds: ['dana', 'guy'], academyCoachNames: ['Dana', 'Guy'] });
    const s = groupByCoach([shared, member({ athleteId: 'm', name: 'Michal' })]);
    expect(s.map((x) => [x.coachId, x.members.map((m) => m.athleteId)])).toEqual([['dana', ['m', 's']], ['guy', ['s']]]);
    expect(otherCoachNames(shared, 'dana')).toEqual(['Guy']);
    expect(otherCoachNames(shared, 'guy')).toEqual(['Dana']);
    expect(otherCoachNames(member({}), 'dana')).toEqual([]);
  });

  it('a co-coach of a shared trainee is "coaching someone" for the delete gate', async () => {
    caller.mockReturnValue(manager);
    db.academy_trainee_coaches = [{ athlete_id: 't1', coach_id: 'app' }];
    const res = await del({ athleteId: 'app', confirm: 'delete' });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('coaches_someone');
  });
});

describe('DELETE /api/academy/members/application', () => {
  it('is the manager’s, and needs the confirmation', async () => {
    caller.mockReturnValue(coach);
    expect((await del({ athleteId: 'app', confirm: 'delete' })).status).toBe(403);
    caller.mockReturnValue(manager);
    expect((await del({ athleteId: 'app' })).status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it('deletes the card and the form’s account', async () => {
    caller.mockReturnValue(manager);
    const res = await del({ athleteId: 'app', confirm: 'delete' });
    expect(res.status).toBe(200);
    expect(db.athletes.some((a) => a.id === 'app')).toBe(false);
    expect(db.academy_candidates.some((c) => c.id === 'c-app')).toBe(false);
  });

  it('never deletes an approved club member, by athlete or by card', async () => {
    caller.mockReturnValue(manager);
    for (const body of [{ athleteId: 'plain' }, { candidateId: 'c-member' }, { athleteId: 't1' }]) {
      const res = await del({ ...body, confirm: 'delete' });
      expect(res.status).toBe(409);
    }
    expect(writes.filter((w) => w.op === 'delete')).toHaveLength(0);
    expect(db.athletes.some((a) => a.id === 'plain')).toBe(true);
  });

  it('refuses an applicant account that already has data in any of the data tables', async () => {
    caller.mockReturnValue(manager);
    for (const table of APPLICANT_DATA_TABLES) {
      db[table] = [{ athlete_id: 'app' }];
      const res = await del({ athleteId: 'app', confirm: 'delete' });
      expect(res.status, table).toBe(409);
      expect((await res.json()).code).toBe('has_data');
      db[table] = [];
    }
    expect(writes.filter((w) => w.op === 'delete')).toHaveLength(0);
  });

  it('treats an unreadable data table as data, and a missing one as empty', async () => {
    caller.mockReturnValue(manager);
    failing.shoes = { code: '57014', message: 'timeout' };
    expect((await del({ athleteId: 'app', confirm: 'delete' })).status).toBe(409);
    failing.shoes = { code: '42P01', message: 'relation "shoes" does not exist' };
    expect((await del({ athleteId: 'app', confirm: 'delete' })).status).toBe(200);
  });

  it('refuses a card that points at somebody else', async () => {
    caller.mockReturnValue(manager);
    expect((await del({ athleteId: 'app', candidateId: 'c-member', confirm: 'delete' })).status).toBe(409);
  });
});

describe('moving in an existing trainee (the migration path)', () => {
  it('adds them, closes their open card as existing, keeps "training since", and says the academy is moving in', async () => {
    caller.mockReturnValue(manager);
    const body = await (await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'], existing: true, trainingSince: '2026-03', notify: true })).json();
    expect(body.results[0]).toMatchObject({ athleteId: 'plain', ok: true, coachIds: ['dana'] });
    const card = db.academy_candidates.find((c) => c.athlete_id === 'plain')!;
    expect(card.source).toBe('existing');
    expect(card.accepted_at).toBeTruthy();
    expect(db.athletes.find((a) => a.id === 'plain')!.academy_training_since).toBe('2026-03-01');
    const toTrainee = pushes.find((p) => p.athleteId === 'plain')!;
    expect(toTrainee.title).toContain('האקדמיה עוברת לאפליקציה');
  });

  it('a second run is "unchanged", not a failure', async () => {
    caller.mockReturnValue(manager);
    await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'], existing: true });
    const again = await (await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'], existing: true })).json();
    expect(again.results[0]).toMatchObject({ ok: true, unchanged: true });
  });

  it('opens a card that says so for somebody who never had one', async () => {
    caller.mockReturnValue(manager);
    await post({ action: 'add', athleteIds: ['gone'], existing: true });
    const card = db.academy_candidates.find((c) => c.athlete_id === 'gone')!;
    expect(card).toMatchObject({ source: 'existing', name: 'Tal Ben' });
  });

  it('undo puts it back silently: no "removed" message, no history left behind', async () => {
    caller.mockReturnValue(manager);
    await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'], existing: true, notify: true });
    pushes.length = 0;
    const undo = await (await post({ action: 'undoMove', athleteIds: ['plain'] })).json();
    expect(undo.results[0]).toMatchObject({ ok: true });
    const row = db.athletes.find((a) => a.id === 'plain')!;
    expect(row.is_academy).toBe(false);
    expect(row.academy_joined_on).toBeNull();
    expect(pushes).toHaveLength(0);
  });

  it('will not undo somebody who joined on another day', async () => {
    caller.mockReturnValue(manager);
    const undo = await (await post({ action: 'undoMove', athleteIds: ['t1'] })).json();
    expect(undo.results[0]).toMatchObject({ ok: false, error: 'not_undoable' });
    expect(db.athletes.find((a) => a.id === 't1')!.is_academy).toBe(true);
  });

  it('undoes the return of somebody who was here before, and keeps their first join date', async () => {
    caller.mockReturnValue(manager);
    await post({ action: 'add', athleteIds: ['gone'], coachIds: ['dana'], existing: true });
    pushes.length = 0;
    const undo = await (await post({ action: 'undoMove', athleteIds: ['gone'] })).json();
    expect(undo.results[0]).toMatchObject({ ok: true });
    expect(db.athletes.find((a) => a.id === 'gone')).toMatchObject({ is_academy: false, academy_coach_id: null, academy_joined_on: '2026-05-01' });
    expect(db.academy_coach_history.filter((h) => h.athlete_id === 'gone')).toEqual([
      { athlete_id: 'gone', coach_id: 'guy', started_on: '2026-05-01', ended_on: '2026-09-09' },
    ]);
    expect(pushes).toHaveLength(0);
  });

  it('the same when no coach came with them, when the move closed a card they had', async () => {
    caller.mockReturnValue(manager);
    db.athletes.find((a) => a.id === 'guy')!.extra_roles = null; // their old coach no longer coaches
    db.academy_candidates.push({ id: 'c-gone', name: 'Tal Ben', athlete_id: 'gone', created_at: '2026-04-20', archived_at: null, accepted_at: null });
    await post({ action: 'add', athleteIds: ['gone'], existing: true });
    const undo = await (await post({ action: 'undoMove', athleteIds: ['gone'] })).json();
    expect(undo.results[0]).toMatchObject({ ok: true });
  });

  it('a trainee who only got a new coach today is not a move', async () => {
    caller.mockReturnValue(manager);
    await post({ action: 'coach', athleteIds: ['t1'], coachId: 'guy' });
    const undo = await (await post({ action: 'undoMove', athleteIds: ['t1'] })).json();
    expect(undo.results[0]).toMatchObject({ ok: false, error: 'not_undoable' });
    expect(db.athletes.find((a) => a.id === 't1')!.is_academy).toBe(true);
  });

  it('refuses "existing" on anything but add', () => {
    expect(parseBulk({ action: 'remove', athleteIds: ['t1'], existing: true })).toBe('existing and trainingSince go with add');
    expect(parseBulk({ action: 'add', athleteIds: ['t1'], existing: true, trainingSince: 'March' })).toMatch(/trainingSince/);
  });
});

describe('undo takes out only what a move of today put in', () => {
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
  const now = () => new Date().toISOString();
  const person = (id: string) => db.athletes.find((a) => a.id === id)!;
  const cardOf = (id: string) => db.academy_candidates.find((c) => c.athlete_id === id);
  const undo = async (id: string) => (await (await post({ action: 'undoMove', athleteIds: [id] })).json()).results[0];
  /** What the four questions (characterization/self) write for a trainee with no card. */
  const answers = (id: string) => {
    db.academy_candidates.push({ id: `own-${id}`, name: 'x', source: 'existing', athlete_id: id, created_at: now(), accepted_at: now() });
    db.academy_characterizations = [{ candidate_id: `own-${id}`, available_days: [1] }];
  };
  const refused = async (id: string) => {
    const before = JSON.stringify(db);
    expect(await undo(id)).toMatchObject({ ok: false, error: 'not_undoable' });
    expect(JSON.stringify(db)).toBe(before);
  };
  beforeEach(() => { caller.mockReturnValue(manager); });

  it('a trainee of long standing with only closed history, who answered the four questions today', async () => {
    Object.assign(person('gone'), { is_academy: true });
    answers('gone');
    await refused('gone');
  });

  it('the same card with no answers (the coach opened the set-up)', async () => {
    Object.assign(person('gone'), { is_academy: true });
    answers('gone');
    db.academy_characterizations = [];
    await refused('gone');
  });

  it.each([
    { action: 'restore' }, { action: 'add', coachIds: ['dana'] }, { action: 'add', existing: true, coachIds: ['guy'] },
  ])('taken out and brought back on the same day: %j', async (back) => {
    await post({ action: 'remove', athleteIds: ['t1'] });
    expect((await (await post({ ...back, athleteIds: ['t1'] })).json()).results[0]).toMatchObject({ ok: true });
    await refused('t1');
  });

  it('moved in today, taken out, and moved in again', async () => {
    const move = { action: 'add', athleteIds: ['plain'], coachIds: ['dana'], existing: true };
    await post(move);
    await post({ action: 'remove', athleteIds: ['plain'] });
    await post(move);
    await refused('plain');
  });

  it('"bring back" is not a move', async () => {
    await post({ action: 'restore', athleteIds: ['gone'] });
    await refused('gone');
  });

  it('accepted from the funnel today, or invited today', async () => {
    Object.assign(person('plain'), { is_academy: true, academy_joined_on: today() });
    Object.assign(cardOf('plain')!, { source: 'instagram', accepted_at: now() });
    await refused('plain');
    Object.assign(cardOf('plain')!, { source: 'existing', accepted_at: null, invited_at: now() });
    db.academy_coach_history.push({ athlete_id: 'plain', coach_id: 'dana', started_on: today(), ended_on: null, reason: 'עבר לאפליקציה' });
    await refused('plain');
  });

  it('moved in today and already answered: their answers are not deleted', async () => {
    db.academy_candidates = [];
    await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'] });
    answers('plain');
    await refused('plain');
  });

  it.each(['academy_coach_history', 'academy_candidates', 'academy_candidate_events', 'academy_characterizations'])('%s not read: refused', async (table) => {
    db.academy_candidates = [];
    await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'], existing: true });
    failing[table] = { code: '57014', message: 'timeout' };
    await refused('plain');
  });

  it('still undone: added with a coach, moved in with none, and a new coach after the move', async () => {
    await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'] });
    expect(await undo('plain')).toMatchObject({ ok: true });
    db.academy_candidates = [];
    await post({ action: 'add', athleteIds: ['plain'], existing: true });
    expect(await undo('plain')).toMatchObject({ ok: true });
    expect(cardOf('plain')).toBeUndefined();
    await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'], existing: true });
    await post({ action: 'coach', athleteIds: ['plain'], coachId: 'guy' });
    expect(await undo('plain')).toMatchObject({ ok: true });
    expect(person('plain')).toMatchObject({ is_academy: false, academy_joined_on: null });
  });

  it.each([
    ['its history row still open', [{ coach_id: 'dana', started_on: '2026-08-12', ended_on: null }]],
    ['no history at all', []],
    ['only closed history, the coach set without a row', [{ coach_id: 'guy', started_on: '2026-05-01', ended_on: '2026-06-01' }]],
  ])('a trainee of long standing accepted again today with the same coach: %s', async (_, rows) => {
    db.academy_coach_history = rows.map((r) => ({ athlete_id: 't1', ...r }));
    db.academy_trainee_coaches = [{ athlete_id: 't1', coach_id: 'dana' }];
    // The card of an earlier move or invitation; accepting again (admit-server.ts) only stamps it.
    db.academy_candidates.push({ id: 'c-t1', name: 'Yoav Cohen', source: 'existing', athlete_id: 't1', created_at: '2026-08-12T08:00:00Z', accepted_at: now() });
    await refused('t1');
  });

  it.each([
    ['a phone', { phone: '0500000000' }, false], ['a goal', { goal: '10 km' }, false], ['a step in the funnel', {}, true],
  ])('a card of today with %s stays, back in the funnel', async (_, on, step) => {
    Object.assign(cardOf('plain')!, { created_at: now(), ...on });
    db.academy_candidate_events = step ? [{ candidate_id: 'c-member', stage: 'intro' }] : [];
    await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'], existing: true });
    expect(await undo('plain')).toMatchObject({ ok: true });
    expect(cardOf('plain')).toMatchObject({ ...on, source: 'instagram', accepted_at: null });
  });

  it('a form sent in this morning goes back to the funnel, not away', async () => {
    Object.assign(cardOf('plain')!, { created_at: now(), email: 'p@x.co' });
    await post({ action: 'add', athleteIds: ['plain'], existing: true });
    expect(await undo('plain')).toMatchObject({ ok: true });
    expect(cardOf('plain')).toMatchObject({ email: 'p@x.co', source: 'instagram', accepted_at: null });
  });
});

describe('undoing a move of somebody who had a form card', () => {
  it('puts the card back into the funnel', async () => {
    caller.mockReturnValue(manager);
    await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'], existing: true });
    await post({ action: 'undoMove', athleteIds: ['plain'] });
    const card = db.academy_candidates.find((c) => c.id === 'c-member')!;
    expect(card.accepted_at).toBeNull();
    expect(card.source).not.toBe('existing');
  });
});

describe('POST /api/academy/members/invite (an existing trainee not in the app yet)', () => {
  const invite = async (body: unknown) => {
    const route = await import('@/app/api/academy/members/invite/route');
    return route.POST(new Request('http://x/api/academy/members/invite', { method: 'POST', body: JSON.stringify(body) }));
  };
  it('is the manager’s', async () => {
    caller.mockReturnValue(coach);
    expect((await invite({ name: 'מיכל', email: 'm@x.co' })).status).toBe(403);
  });
  it('needs an email — it is how they sign in', async () => {
    caller.mockReturnValue(manager);
    expect((await invite({ name: 'מיכל', email: '' })).status).toBe(400);
  });
  it('sends somebody already in the app to the move-in tab instead', async () => {
    caller.mockReturnValue(manager);
    db.athletes.push(athlete({ id: 'dup', name: 'Already Here', email: 'here@x.co' }));
    const res = await invite({ name: 'X', email: 'Here@X.co' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('already_in_app');
  });
  it('opens a row waiting for the form and the approval, and an "existing" card with the form link', async () => {
    caller.mockReturnValue(manager);
    const res = await invite({ name: 'מיכל רז', email: 'Michal@X.co', phone: '054-3329911', bandId: null, trainingSince: '2026-01', sendEmail: false });
    expect(res.status).toBe(200);
    expect((await res.json()).url).toMatch(/\/academy-register\?i=[0-9a-f]{32}$/);
    const row = writes.find((w) => w.table === 'athletes' && w.op === 'insert')!.row!;
    expect(row).toMatchObject({ email: 'michal@x.co', status: 'invited', approved: false, is_academy: true, onboarding_status: 'academy_pending', academy_training_since: '2026-01-01' });
    const card = writes.find((w) => w.table === 'academy_candidates' && w.op === 'insert')!.row!;
    expect(card).toMatchObject({ source: 'existing', name: 'מיכל רז', invite_token: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(card).not.toHaveProperty('accepted_at');
  });
});

describe('the invite form warns about a name already in the club', () => {
  it('matches a full name regardless of case and spacing, and never a first name alone', async () => {
    const { sameNameMember } = await import('@/lib/academy/manage');
    const members = [{ athleteId: 'a', name: 'Dana  Levi' }, { athleteId: 'b', name: 'Dana Cohen' }] as never[];
    expect(sameNameMember(' dana levi ', members)).toMatchObject({ athleteId: 'a' });
    expect(sameNameMember('Dana', members)).toBeNull();
    expect(sameNameMember('Dana Mizrahi', members)).toBeNull();
  });
});

describe('an applicant who was turned down', () => {
  const registered = async (q = '') => {
    caller.mockReturnValue(manager);
    const registrations = await import('@/app/api/academy/registrations/route');
    return (await (await registrations.GET(new Request(`http://x/api/academy/registrations${q}`))).json()).registrations.map((r: { id: string }) => r.id);
  };
  const waiting = async () => {
    const list = await registered();
    const tab = await (await people.GET(new Request('http://x/api/academy/members/people'))).json();
    return { tab: tab.pending.map((p: { athleteId: string }) => p.athleteId), list, all: await registered('?all=1') };
  };
  const card = () => db.academy_candidates.find((c) => c.id === 'c-app')!;

  it('leaves both waiting lists with nobody told, and is back when the card is', async () => {
    expect(await waiting()).toMatchObject({ tab: ['app', 'plain'], list: ['app'] });
    card().archived_at = '2026-10-06T08:00:00Z';
    const after = await waiting();
    expect(after).toMatchObject({ tab: ['plain'], list: [] });
    expect(after.all).toContain('app');
    expect(pushes).toHaveLength(0);
    card().archived_at = null;
    expect(await waiting()).toMatchObject({ tab: ['app', 'plain'], list: ['app'] });
  });

  it('an account with no card, or cards that cannot be read, still waits', async () => {
    db.academy_candidates = [];
    expect((await waiting()).list).toEqual(['app']);
    failing.academy_candidates = { code: '57014', message: 'timeout' };
    expect(await registered()).toEqual(['app']); // the tab says it could not be loaded
  });
});

describe('the shared conversation', () => {
  it('somebody taken out, and a move-in that is undone: their coaches leave it', async () => {
    vi.stubEnv('STREAM_API_KEY', 'k'); vi.stubEnv('STREAM_API_SECRET', 's');
    caller.mockReturnValue(manager);
    await post({ action: 'remove', athleteIds: ['t1'] });
    await post({ action: 'add', athleteIds: ['plain'], coachIds: ['dana'], existing: true });
    await post({ action: 'undoMove', athleteIds: ['plain'] });
    expect(leftThread.mock.calls.map((c) => c.slice(2))).toEqual([['t1', ['dana']], ['plain', ['dana']]]);
    vi.unstubAllEnvs();
  });
});

// B17 (`merge_moves_apple`): two rows of one person become one, and the Apple sign-in stays with the row that stays. The real
// merge helper and the real staff route on an in-memory DB. `merge_athlete_rows_with_apple` is a stand-in with the rules of the
// SQL file: one transaction, so a failure at any step puts everything back. FIXTURE people only.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type MemoryDbOptions } from './helpers/memory-db';

const [DUP, REAL, THIRD] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
const [APPLE, OTHER_APPLE] = ['fixture-apple-one', 'fixture-apple-two'];
const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'name', 'email', 'status', 'role', 'extra_roles', 'group_id', 'approved', 'is_youth', 'birth_date', 'apple_sub', 'strava_athlete_id', 'is_academy', 'academy_band_id', 'academy_joined_on', 'academy_training_since', 'academy_pace_offset_sec', 'academy_coach_id', 'is_super_user', 'created_at', 'strava_auth', 'garmin_auth', 'onboarding_status', 'last_seen_at'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  athlete_merge_log: ['duplicate_id', 'real_id', 'reason', 'table_name', 'moved', 'discarded'],
  signup_requests: ['id', 'email', 'status', 'athlete_id', 'group_id', 'created_at', 'approved_at', 'approved_by', 'rejected_at', 'rejected_by', 'invite_token', 'full_name'],
};
type Step = 'checks' | 'off' | 'on' | 'note' | 'join' | 'answer';
let db = createMemoryDb({ schema: SCHEMA });
let calls: string[] = [];
let failAt: Step | null = null;
let installed = true;
const said: unknown[] = [];

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { athleteId: 'staff', canApprove: true, email: 'staff@example.test' } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/auth/row-powers', () => ({ rowGivesMore: async () => false }));
const told = vi.fn(async () => ({}));
vi.mock('@/lib/push', () => ({ notifyAthlete: () => told() }));
const { movesAppleFor } = await import('@/lib/auth/merge-apple');
const { GET } = await import('@/app/api/admin/registrations/route');
const { mergeAthleteRows } = await import('@/lib/auth/merge-athletes');
const { POST } = await import('@/app/api/admin/registrations/link/route');

const row = (id: string) => db.tables.athletes.find((a) => a.id === id);
const holders = (sub = APPLE) => db.tables.athletes.filter((a) => a.apple_sub === sub).map((a) => a.id);
const add = (id: string, over: object = {}) => db.tables.athletes.push({ id, name: 'Fixture', email: id === DUP ? 'strava_7@strava.madregot.local' : `${id}@example.test`, status: 'active', role: 'runner', extra_roles: [], approved: true, is_youth: false, birth_date: null, apple_sub: null, strava_athlete_id: null, is_academy: false, ...over });
const turnOn = (scope_type = 'club', scope_id = '*') => { db.tables.feature_enablements = [{ feature: 'merge_moves_apple', scope_type, scope_id, enabled: true }]; };

type Args = { p_dup: string; p_real: string; p_reason: string; p_require_synthetic_dup: boolean };
const raise = (text: string) => Object.assign(new Error(text), { code: 'P0001' });
/** 097: the Strava account goes along, the row goes. */
const join097 = (a: Args) => {
  const dup = row(a.p_dup);
  if (!dup) return { skipped: 'no_duplicate' };
  if (a.p_require_synthetic_dup && !String(dup.email).startsWith('strava_')) throw raise(`refusing to merge away ${dup.email}`);
  if (dup.is_super_user) throw raise('refusing the super-user row');
  row(a.p_real)!.strava_athlete_id ??= dup.strava_athlete_id;
  db.tables.athletes = db.tables.athletes.filter((r) => r.id !== a.p_dup);
  return { merged: true };
};
const stravaOf = (r: Record<string, unknown>) => (r.strava_athlete_id ?? /^strava_([0-9]+)@/.exec(String(r.email))?.[1])?.toString();
const under21 = (r: Record<string, unknown>) => {
  const edge = new Date(); edge.setFullYear(edge.getFullYear() - 21);
  return r.is_youth || r.role === 'u21' || (r.extra_roles as string[]).includes('u21') || (!!r.birth_date && String(r.birth_date) > edge.toISOString().slice(0, 10));
};
const withApple = (a: Args) => {
  const at = (s: Step) => { if (failAt === s) throw Object.assign(new Error(`Key (apple_sub)=(${APPLE})`), { code: '57014' }); };
  at('checks');
  const dup = row(a.p_dup); const kept = row(a.p_real);
  if (!dup) return { skipped: 'no_duplicate' };
  const apple = dup.apple_sub;
  if (apple) {
    if (kept!.apple_sub) return { refused: 'apple_on_both' };
    if ([dup, kept!].some((r) => ['removed', 'disconnected'].includes(String(r.status)) || String(r.email).startsWith('deleted+') || under21(r))) return { refused: 'not_clear' };
    const [one, two] = [stravaOf(dup), stravaOf(kept!)];
    if (one && two && one !== two) return { refused: 'not_clear' };
    dup.apple_sub = null; at('off');
    kept!.apple_sub = apple; at('on');
    db.tables.athlete_merge_log.push({ duplicate_id: a.p_dup, real_id: a.p_real, reason: a.p_reason.split(':')[0], table_name: 'apple_sign_in', moved: 1, discarded: 0 }); at('note');
  }
  const done = join097(a); at('join');
  return { ...done, apple_moved: !!apple };
};
const start = (o: Partial<MemoryDbOptions> = {}) => {
  db = createMemoryDb({ schema: SCHEMA, ...o });
  (db.client as unknown as { rpc: unknown }).rpc = async (name: string, a: Args) => {
    calls.push(name);
    if (name === 'merge_athlete_rows') {
      try { return { data: join097(a), error: null }; } catch (e) { return { data: null, error: { code: 'P0001', message: (e as Error).message } }; }
    }
    if (!installed) return { data: null, error: { code: 'PGRST202', message: 'no function' } };
    const before = structuredClone(db.tables);
    try {
      const data = withApple(a);
      if (failAt === 'answer') throw new TypeError('fetch failed');
      return { data, error: null };
    } catch (e) {
      if (failAt === 'answer') throw e;
      Object.assign(db.tables, before);
      return { data: null, error: { code: (e as { code?: string }).code, message: (e as Error).message } };
    }
  };
  calls = [];
};
const merge = (duplicateId = DUP, realId = REAL) => mergeAthleteRows(db.client as never, { duplicateId, realId, reason: 'admin-link:staff@example.test', moveApple: true });
const press = async () => {
  if (!db.tables.signup_requests.length) db.tables.signup_requests.push({ id: 'r', email: 'x', status: 'pending', athlete_id: DUP });
  const r = await POST(new Request('https://x.test/', { method: 'POST', body: JSON.stringify({ id: 'r', athleteId: REAL }) }));
  return { status: r.status, body: await r.json() };
};

beforeEach(() => {
  failAt = null; installed = true; said.length = 0; told.mockClear();
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { said.push(...a); });
  start();
});
const quiet = () => { const all = said.map((s) => (s instanceof Error ? s.message : JSON.stringify(s))).join(' '); expect(all).not.toContain(APPLE); expect(all).not.toContain(OTHER_APPLE); };

describe('off', () => {
  it('the merge as before: the same call, nothing of Apple read or moved', async () => {
    add(DUP, { apple_sub: APPLE }); add(REAL);
    expect(await merge()).toEqual({ merged: true });
    expect(calls).toEqual(['merge_athlete_rows']);
    expect(holders()).toEqual([]);
    expect(db.log.some((q) => `${q.columns} ${q.filters.join(' ')}`.includes('apple_sub'))).toBe(false);
    expect(db.tables.athlete_merge_log).toEqual([]);
  });
  it('on for somebody else is off', async () => {
    add(DUP, { apple_sub: APPLE }); add(REAL); add(THIRD); turnOn('athlete', THIRD);
    await merge();
    expect(calls).toEqual(['merge_athlete_rows']);
  });
  it('a switch that was not read: a row with an Apple sign-in waits, any other is merged as before', async () => {
    start({ fail: (q) => (q.table === 'feature_enablements' ? { code: '57014', message: 'timeout' } : null) });
    add(DUP, { apple_sub: APPLE }); add(REAL);
    expect(await merge()).toMatchObject({ merged: false, stop: 'merge_try_again' });
    expect([calls, holders()]).toEqual([[], [DUP]]);
    row(DUP)!.apple_sub = null;
    expect(await merge()).toEqual({ merged: true });
  });
});

describe('on', () => {
  it('the Apple sign-in is on the row that stays and nowhere else; what moved is written, ids only', async () => {
    add(DUP, { apple_sub: APPLE, strava_athlete_id: 7 }); add(REAL); turnOn('athlete', REAL);
    expect(await merge()).toEqual({ merged: true });
    expect(calls).toEqual(['merge_athlete_rows_with_apple']);
    expect([holders(), row(DUP), row(REAL)!.strava_athlete_id]).toEqual([[REAL], undefined, 7]);
    expect(db.tables.athlete_merge_log).toEqual([{ duplicate_id: DUP, real_id: REAL, reason: 'admin-link', table_name: 'apple_sign_in', moved: 1, discarded: 0 }]);
    quiet();
  });
  it('the other way round: the row that stays keeps its own, and nothing is written down', async () => {
    add(DUP); add(REAL, { apple_sub: APPLE }); turnOn();
    expect(await merge()).toEqual({ merged: true });
    expect([holders(), db.tables.athlete_merge_log]).toEqual([[REAL], []]);
  });
  it('whichever row is kept, it is the one that has it', async () => {
    add(DUP, { apple_sub: APPLE }); add(REAL); turnOn();
    await merge(REAL, DUP);
    expect(holders()).toEqual([DUP]);
  });
  it('neither has one: only the merge', async () => {
    add(DUP); add(REAL); turnOn();
    expect(await merge()).toEqual({ merged: true });
    expect(db.tables.athlete_merge_log).toEqual([]);
  });

  it.each([
    ['each has its own', {}, { apple_sub: OTHER_APPLE }], ['the row that stays is removed', {}, { status: 'removed' }], ['the row that goes is disconnected', { status: 'disconnected' }, {}],
    ['a deleted account', {}, { email: 'deleted+x@invalid' }], ['under 21', {}, { is_youth: true }],
    ['under 21 by one of the roles', {}, { role: 'coach', extra_roles: ['academy_coach', 'u21'] }], ['under 21 by one of the roles, the other row', { extra_roles: ['u21'] }, {}],
    ['under 21 by the birth date', {}, { birth_date: `${new Date().getFullYear() - 20}-01-01` }],
    ['two Strava accounts', {}, { strava_athlete_id: 8 }], ['two Strava accounts, one only in the address', { strava_athlete_id: null }, { strava_athlete_id: 8 }],
    ['a real address on the row that goes', { email: 'other@example.test' }, {}], ['the super-user', { is_super_user: true }, {}],
  ])('%s: stopped before anything moves, and staff are told in plain words', async (_n, dup, kept) => {
    add(DUP, { apple_sub: APPLE, strava_athlete_id: 7, ...dup }); add(REAL, kept); turnOn();
    const before = JSON.stringify(db.tables.athletes);
    const r = await press();
    expect(r).toMatchObject({ status: 409, body: { code: 'merge_by_hand' } });
    expect(r.body.error).not.toMatch(/apple|strava|אפל|21/i);
    expect(JSON.stringify(db.tables.athletes)).toBe(before);
    expect(calls).toEqual(['merge_athlete_rows_with_apple']);
    expect(db.tables.signup_requests[0].status).toBe('pending');
    expect(told).not.toHaveBeenCalled();
    quiet();
  });
});

describe('goes on', () => {
  it.each([
    ['the same Strava account on both', {}, { strava_athlete_id: 7 }], ['no Strava account on the kept row', { strava_athlete_id: null }, {}],
    ['21 and over, with another role', {}, { birth_date: '1980-01-01', extra_roles: ['coach'] }],
  ])('%s', async (_n, dup, kept) => {
    add(DUP, { apple_sub: APPLE, ...dup }); add(REAL, kept); turnOn();
    expect(await merge()).toEqual({ merged: true });
    expect(holders()).toEqual([REAL]);
  });
});

describe('only the staff button asks for it', () => {
  it.each(['claim-member', 'strava-invite-reconcile', 'strava-login-reconcile'])('%s, on for the whole club: the call as before, the switch not even read', async (reason) => {
    add(DUP, { apple_sub: APPLE, strava_athlete_id: 8 }); add(REAL, { apple_sub: OTHER_APPLE, is_youth: true }); turnOn();
    expect(await mergeAthleteRows(db.client as never, { duplicateId: DUP, realId: REAL, reason })).toEqual({ merged: true });
    expect(calls).toEqual(['merge_athlete_rows']);
    expect(db.log.some((q) => q.table === 'feature_enablements')).toBe(false);
    expect(holders(OTHER_APPLE)).toEqual([REAL]);
  });
  it('and a switch that cannot be read stops none of them', async () => {
    start({ fail: (q) => (q.table === 'feature_enablements' ? { code: '57014', message: 'timeout' } : null) });
    add(DUP, { apple_sub: APPLE }); add(REAL);
    expect(await mergeAthleteRows(db.client as never, { duplicateId: DUP, realId: REAL, reason: 'claim-member' })).toEqual({ merged: true });
  });
  it('no other file passes `moveApple`', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.name === '__tests__' ? [] : f.isDirectory() ? files(join(dir, f.name)) : /\.tsx?$/.test(f.name) ? [join(dir, f.name)] : []));
    expect(files('src').filter((f) => /moveApple\s*:/.test(readFileSync(f, 'utf8')))).toEqual(['src/app/api/admin/registrations/link/route.ts']);
  });
});

describe('what the staff screen is told before the press', () => {
  const list = async () => (await (await GET(new Request('https://x.test/?status=pending'))).json()).requests[0].matchCandidates;
  const waiting = () => {
    add(DUP, { name: 'Dana Fixture', apple_sub: APPLE }); add(REAL, { name: 'Dana Fixture' });
    db.tables.signup_requests.push({ id: 'r', email: 'strava_7@strava.madregot.local', status: 'pending', athlete_id: DUP, group_id: null });
  };
  it('off, or on for somebody else: the list as before', async () => {
    waiting(); add(THIRD, { name: 'Another Person' });
    expect(await list()).toEqual([{ id: REAL, name: 'Dana Fixture', confidence: 'exact' }]);
    turnOn('athlete', THIRD);
    expect(await list()).toEqual([{ id: REAL, name: 'Dana Fixture', confidence: 'exact' }]);
  });
  it('on for the member who stays: `movesAll`', async () => {
    waiting(); turnOn('athlete', REAL);
    expect(await list()).toEqual([{ id: REAL, name: 'Dana Fixture', confidence: 'exact', movesAll: true }]);
  });
  it('not read: none', async () => {
    start({ fail: (q) => (q.table === 'feature_enablements' ? { code: '57014', message: 'timeout' } : null) });
    expect(await movesAppleFor(db.client as never, [REAL])).toEqual(new Set());
  });
});

describe('the database function was not run yet', () => {
  it('"not ready" for a row with an Apple sign-in; every other merge as before', async () => {
    installed = false;
    add(DUP, { apple_sub: APPLE }); add(REAL); turnOn();
    expect(await press()).toMatchObject({ status: 503, body: { code: 'merge_not_ready' } });
    expect([calls, holders()]).toEqual([['merge_athlete_rows_with_apple'], [DUP]]);
    row(DUP)!.apple_sub = null; calls = [];
    expect((await press()).status).toBe(200);
    expect(calls).toEqual(['merge_athlete_rows_with_apple', 'merge_athlete_rows']);
  });
  it('not known whether the row has one: it waits', async () => {
    installed = false;
    start({ fail: (q) => (q.filters.some((f) => f.includes('apple_sub')) ? { code: '57014', message: 'timeout' } : null) });
    add(DUP); add(REAL); turnOn();
    expect(await merge()).toMatchObject({ merged: false, stop: 'merge_try_again' });
    expect(row(DUP)).toBeDefined();
  });
});

describe('a failure in the middle', () => {
  it.each(['checks', 'off', 'on', 'note', 'join'] as const)('at "%s": everything is where it was, both ways in work, and a second press finishes it', async (step) => {
    add(DUP, { apple_sub: APPLE, strava_athlete_id: 7 }); add(REAL); turnOn();
    const before = JSON.stringify([db.tables.athletes, db.tables.athlete_merge_log]);
    failAt = step;
    expect(await press()).toMatchObject({ status: 503, body: { code: 'merge_not_known' } });
    expect(JSON.stringify([db.tables.athletes, db.tables.athlete_merge_log])).toBe(before);
    expect(told).not.toHaveBeenCalled();
    failAt = null;
    expect((await press()).status).toBe(200);
    expect(holders()).toEqual([REAL]);
    expect(db.tables.athlete_merge_log).toHaveLength(1);
    quiet();
  });

  it('done, and the answer was lost: the row that went is gone, so it is a merge, with its academy', async () => {
    add(DUP, { apple_sub: APPLE, is_academy: true, academy_joined_on: '2026-03-01' }); add(REAL); turnOn();
    failAt = 'answer';
    expect((await press()).status).toBe(200);
    expect([holders(), row(REAL)!.academy_joined_on]).toEqual([[REAL], '2026-03-01']);
    expect(told).toHaveBeenCalledTimes(1);
  });
  it('the answer was lost and the row cannot be read either: said as not known', async () => {
    let down = false;
    start({ fail: (q) => (down && q.table === 'athletes' ? { code: '57014', message: 'timeout' } : null) });
    add(DUP, { apple_sub: APPLE }); add(REAL); turnOn();
    const rpc = (db.client as unknown as { rpc: (...a: unknown[]) => unknown }).rpc;
    (db.client as unknown as { rpc: unknown }).rpc = async (...a: unknown[]) => { down = true; return rpc(...a); };
    failAt = 'answer';
    expect(await merge()).toMatchObject({ merged: false, stop: 'merge_not_known' });
  });
});

describe('pressed twice', () => {
  it('one after the other: the second changes nothing', async () => {
    add(DUP, { apple_sub: APPLE }); add(REAL); turnOn();
    await merge();
    const after = JSON.stringify(db.tables);
    expect(await merge()).toMatchObject({ merged: false, stop: 'merge_already' });
    expect(JSON.stringify(db.tables)).toBe(after);
  });
  it('at once: one merge, one row in the log, one holder', async () => {
    add(DUP, { apple_sub: APPLE }); add(REAL); turnOn();
    const all = await Promise.all([press(), press()]);
    expect(all.map((r) => r.status).sort()).toEqual([200, 409]);
    expect([holders(), db.tables.athlete_merge_log.length, told.mock.calls.length]).toEqual([[REAL], 1, 1]);
  });
});

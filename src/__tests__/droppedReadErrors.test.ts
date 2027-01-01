import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { WATCH_TABLES } from '@/lib/watch/schema';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

/**
 * A read that failed used to come out as "there is none": a watch signed out, "nobody is waiting", "no test yet",
 * "no such card". Each of these now says that it does not know. A table that is not there yet stays "none".
 */

let fails: (q: QueryLog) => boolean = () => false;
const db = createMemoryDb({
  schema: {
    athletes: ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'is_academy', 'approved', 'status', 'group_id', 'invite_token'],
    academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'intake', 'athlete_id', 'invite_token', 'accepted_at', 'archived_at', 'created_at', 'updated_at'],
    academy_candidate_events: ['id', 'candidate_id', 'stage', 'recorded_by', 'note'],
    academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'status', 'excluded_reason', 'duration_sec', 'distance_m'],
    [WATCH_TABLES.tokens]: ['id', 'device_id', 'token_hash', 'expires_at', 'used_at', 'revoked_at', 'replaced_by'],
    [WATCH_TABLES.devices]: ['id', 'athlete_id', 'revoked_at'],
  },
  fail: (q) => (fails(q) ? { code: '57014', message: 'canceling statement due to statement timeout' } : null),
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const mailed = vi.fn(async () => ({ ok: true }));
vi.mock('@/lib/email', () => ({ notifyAcademyExistingForm: mailed, notifyAcademyMoveIn: mailed }));

const down = (table: string, op = 'select') => { fails = (q) => q.table === table && q.op === op; };
const NOW = Date.parse('2026-12-24T10:00:00Z');

beforeEach(() => {
  fails = () => false;
  mailed.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const t of Object.keys(db.tables)) db.tables[t] = [];
});

describe('the watch app exchanges its token', () => {
  let token: string;
  let rotate: typeof import('@/lib/watch/device-auth').rotateRefreshToken;
  beforeEach(async () => {
    const auth = await import('@/lib/watch/device-auth');
    rotate = auth.rotateRefreshToken;
    token = auth.newRefreshToken();
    db.tables[WATCH_TABLES.devices] = [{ id: 'd1', athlete_id: 'a1', revoked_at: null }];
    db.tables[WATCH_TABLES.tokens] = [{ id: 't1', device_id: 'd1', token_hash: auth.hashToken(token), expires_at: '2027-05-01T00:00:00Z', used_at: null, revoked_at: null, replaced_by: null }];
  });

  it.each([
    ['the token', WATCH_TABLES.tokens, 'select'],
    ['the device', WATCH_TABLES.devices, 'select'],
    ['the claim', WATCH_TABLES.tokens, 'update'],
  ])('%s was not read: an error to try again, and the same token still works after it', async (_what, table, op) => {
    down(table, op);
    expect(await rotate(db.client as never, token, NOW)).toEqual({ ok: false, reason: 'error' });
    fails = () => false;
    expect(await rotate(db.client as never, token, NOW + 1000)).toMatchObject({ ok: true, deviceId: 'd1', athleteId: 'a1' });
  });

  it('the next token could not be made: the spent one is given back, so it works long after the grace window', async () => {
    down(WATCH_TABLES.tokens, 'insert');
    expect(await rotate(db.client as never, token, NOW)).toEqual({ ok: false, reason: 'error' });
    expect(db.tables[WATCH_TABLES.tokens][0].used_at).toBeNull();
    fails = () => false;
    expect(await rotate(db.client as never, token, NOW + 3_600_000)).toMatchObject({ ok: true });
    expect(db.tables[WATCH_TABLES.devices][0].revoked_at).toBeNull();
  });

  it('a retry in the grace window that fails leaves the first answer in force', async () => {
    const first = await rotate(db.client as never, token, NOW);
    down(WATCH_TABLES.tokens, 'insert');
    expect(await rotate(db.client as never, token, NOW + 1000)).toEqual({ ok: false, reason: 'error' });
    fails = () => false;
    expect(first).toMatchObject({ ok: true });
    expect(await rotate(db.client as never, (first as { refreshToken: string }).refreshToken, NOW + 2000)).toMatchObject({ ok: true });
    // And the spent token does not come back to life: its successor was used, so this is a copy.
    expect(await rotate(db.client as never, token, NOW + 3000)).toEqual({ ok: false, reason: 'reused' });
  });

  it('whether the account is active is asked before the token is spent', async () => {
    const ask = (mayUse: () => Promise<boolean>, at: number) => rotate(db.client as never, token, at, mayUse);
    expect(await ask(async () => { throw new Error('not read'); }, NOW)).toEqual({ ok: false, reason: 'error' });
    expect(await ask(async () => false, NOW)).toEqual({ ok: false, reason: 'inactive' });
    expect(db.tables[WATCH_TABLES.tokens][0].used_at).toBeNull();
    expect(await ask(async () => true, NOW + 3_600_000)).toMatchObject({ ok: true });
  });

  it('a token nobody was given is still unknown', async () => {
    expect(await rotate(db.client as never, 'wrt1.nobody', NOW)).toEqual({ ok: false, reason: 'unknown' });
  });
});

it('the club members, not read: an error, not an empty club', async () => {
  const { allAthleteIds } = await import('@/lib/push');
  db.tables.athletes = [{ id: 'a1', coach_id: COACH_ID, role: null }];
  expect(await allAthleteIds()).toEqual(['a1']);
  down('athletes');
  await expect(allAthleteIds()).rejects.toMatchObject({ code: '57014' });
});

it('who waits for an answer: the trainees were not read, so the list says that it is not whole', async () => {
  const { loadUnhandled } = await import('@/lib/academy/ask-coach-unhandled-server');
  expect(await loadUnhandled(db.client as never)).toEqual({ rows: [], degraded: false }); // read, and there are none
  down('athletes');
  expect(await loadUnhandled(db.client as never)).toEqual({ rows: [], degraded: true });
});

it("a trainee's tests, not read: an error for the caller that asks for it, \"none\" for the rest", async () => {
  const { loadTestState } = await import('@/lib/academy/test-state');
  const read = (orThrow: boolean) => loadTestState(db.client as never, 't1', '2026-12-24', { orThrow });
  expect(await read(true)).toEqual({ kind: 'none' }); // read, and there are none
  down('academy_tests');
  await expect(read(true)).rejects.toMatchObject({ code: '57014' });
  expect(await read(false)).toEqual({ kind: 'none' });
});

it('an invitation is sent again: a card that was not read is not a card that is gone, and nothing is sent', async () => {
  const { resendInviteMail } = await import('@/lib/academy/invite-email');
  const send = () => resendInviteMail(db.client as never, { athleteId: 'mgr' } as never, 'c1', 'install', NOW);
  expect(await send()).toMatchObject({ status: 404 });
  down('academy_candidates');
  await expect(send()).rejects.toMatchObject({ code: '57014' });
  expect(mailed).not.toHaveBeenCalled();
});

it('the form of somebody whose card came from a file: not read, the card keeps what the file said', async () => {
  const { recordFormCandidate } = await import('@/lib/academy/intake-server');
  const stored = { _import: { row: 1 }, imported: { goal: 'from the file' } };
  db.tables.academy_candidates = [{ id: 'c1', name: 'Noa', email: 'noa@example.com', phone: null, source: 'existing', athlete_id: null, archived_at: null, intake: stored }];
  const submit = () => recordFormCandidate(db.client as never, { name: 'Noa', email: 'noa@example.com', phone: null, athleteId: null, intake: { goal: 'half' } });
  fails = (q) => q.table === 'academy_candidates' && q.op === 'select' && q.columns === 'intake';
  expect(await submit()).toBe('c1');
  expect(db.tables.academy_candidates[0].intake).toEqual(stored);
  fails = () => false;
  expect(await submit()).toBe('c1');
  expect(db.tables.academy_candidates).toHaveLength(1);
  expect(db.tables.academy_candidates[0].intake).toEqual({ goal: 'half', ...stored });
});

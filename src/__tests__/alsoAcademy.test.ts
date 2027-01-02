import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';

// One person on two lists (2.1.2027): signed up for the club and for the academy, and was let into a club pack by
// somebody who saw only the first. The approval asks first; "academy" lets nobody in and leaves one account.
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/apple-signup', () => ({ carryAppleSubToAthlete: async () => 'none' }));
vi.mock('@/lib/academy/u21', () => ({ u21Among: async () => new Set() }));
const powers = vi.hoisted(() => ({ more: false }));
vi.mock('@/lib/auth/row-powers', () => ({ rowGivesMore: async () => powers.more }));
vi.mock('@/lib/stream/end-chat', () => ({ endChatSession: async () => undefined }));
const { academyWait, askWhereFirst } = await import('@/lib/academy/also-academy');
const { linkCard, MERGED_REASON } = await import('@/lib/academy/link-card');

const caller = { athleteId: 'boss', email: 'boss@example.test', isSuperUser: true } as unknown as VerifiedCaller;
const athlete = (row: object) => db.tables.athletes.push({ coach_id: COACH_ID, role: 'runner', extra_roles: null, approved: null, status: 'active', invite_token: null, is_academy: false, onboarding_status: null, group_id: null, academy_band_id: null, academy_intake: null, phone: null, ...row });
const card = (row: object) => db.tables.academy_candidates.push({ name: null, email: null, phone: null, source: 'instagram', athlete_id: null, invited_at: null, accepted_at: null, archived_at: null, archived_reason: null, intake: null, created_at: '2027-01-01T16:39:00Z', ...row });
const request = (row: object) => db.tables.signup_requests.push({ status: 'pending', group_id: null, athlete_id: null, full_name: null, phone: null, notify_email: null, intake: null, source: null, ...row });
const one = (t: string, id: string) => db.tables[t].find((r) => r.id === id) as Record<string, unknown> | undefined;
const ask = async (who: object, place?: unknown) => { const r = await askWhereFirst(db.client as never, who, place, caller); return r ? { status: r.status, ...(await r.json() as Record<string, unknown>) } : null; };

const STRAVA = 'strava_1@strava.madregot.local';
/** As it was: a Strava sign-in that waits, and the academy's form with the account it opened. */
function bothLists() {
  athlete({ id: 'real', name: 'Omer Weisman', email: STRAVA, group_id: 'g3' });
  athlete({ id: 'made', name: 'עומר וייסמן', email: 'omer@example.test', is_academy: true, role: 'academy_user', onboarding_status: 'academy_pending', academy_intake: { goal: 'x' } });
  card({ id: 'form', name: 'עומר וייסמן', email: 'omer@example.test', athlete_id: 'made' });
}

beforeEach(() => {
  powers.more = false;
  db = createMemoryDb({
    schema: {
      signup_requests: ['id', 'email', 'group_id', 'status', 'athlete_id', 'full_name', 'phone', 'notify_email', 'intake', 'invite_token', 'status_grant_used_at', 'source'],
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'status', 'role', 'extra_roles', 'approved', 'invite_token', 'is_academy', 'onboarding_status', 'group_id', 'academy_band_id', 'academy_intake', 'gender'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'athlete_id', 'invited_at', 'accepted_at', 'archived_at', 'archived_reason', 'intake', 'created_at', 'updated_at'],
      academy_candidate_events: ['id', 'candidate_id', 'stage'],
    },
    unique: { athletes: [['email']], academy_candidates: [['athlete_id']] },
  });
});

describe('who also waits for the academy', () => {
  it('nobody: the approval goes on', async () => {
    athlete({ id: 'real', name: 'Dana Levi', email: 'dana@example.test' });
    card({ id: 'c', name: 'Somebody Else', email: 'else@example.test' });
    expect(await ask({ athleteId: 'real' })).toBeNull();
  });
  it('the same mail or phone is sure; the same name, in either script, is a guess', async () => {
    athlete({ id: 'real', name: 'Omer Weisman', email: STRAVA });
    card({ id: 'c', name: 'עומר וייסמן' });
    expect(await academyWait(db.client as never, { athleteId: 'real' })).toMatchObject({ cardId: 'c', from: 'form', sure: false });
    request({ id: 'r', email: 'a@example.test', full_name: 'אחר לגמרי', phone: '050-1234567' });
    card({ id: 'p', name: 'x', phone: '+972501234567' });
    expect(await academyWait(db.client as never, { requestId: 'r' })).toMatchObject({ cardId: 'p', sure: true });
    request({ id: 'r2', email: 'B@example.test', full_name: 'y' });
    card({ id: 'm', name: 'z', email: 'b@Example.test' });
    expect(await academyWait(db.client as never, { requestId: 'r2' })).toMatchObject({ cardId: 'm', sure: true });
    request({ id: 'r3', email: 'd@example.test', full_name: 'דנה  לוי' });
    card({ id: 'h', name: 'דנה לוי' });
    expect(await academyWait(db.client as never, { requestId: 'r3' })).toMatchObject({ cardId: 'h', sure: false });
  });
  it('a card that was accepted or archived does not wait', async () => {
    athlete({ id: 'real', name: 'דנה לוי', email: 'dana@example.test' });
    card({ id: 'a', name: 'דנה לוי', accepted_at: 'x' });
    card({ id: 'b', name: 'דנה לוי', archived_at: 'x' });
    expect(await ask({ athleteId: 'real' })).toBeNull();
  });
  it('the form they sent comes before their line in the file, also when only the line is linked', async () => {
    bothLists();
    card({ id: 'file', name: 'עומר וייסמן', source: 'import', athlete_id: 'real' });
    expect(await academyWait(db.client as never, { athleteId: 'real' })).toMatchObject({ cardId: 'form', from: 'form' });
    one('academy_candidates', 'form')!.archived_at = 'x';
    expect(await academyWait(db.client as never, { athleteId: 'real' })).toMatchObject({ cardId: 'file', from: 'file', sure: true });
  });
  it('asks, and writes nothing; no mail, phone or id of theirs in the answer', async () => {
    bothLists();
    const before = JSON.stringify(db.tables);
    const a = await ask({ athleteId: 'real' });
    expect(a).toMatchObject({ status: 409, code: 'waits_for_academy', academy: { name: 'עומר וייסמן', from: 'form', sure: false } });
    expect(JSON.stringify(a)).not.toMatch(/omer@|made|cardId/);
    expect(JSON.stringify(db.tables)).toBe(before);
  });
  it('a failed read is an error, never "nobody waits"', async () => {
    bothLists();
    const real = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => { if (t === 'academy_candidates') throw new Error('down'); return real(t); }) as never);
    await expect(ask({ athleteId: 'real' })).rejects.toThrow('down');
  });
});

describe('to the academy', () => {
  it('one account is left, off the club list, with the form on it; the line in the file steps aside; nobody is let in', async () => {
    bothLists();
    card({ id: 'file', name: 'עומר וייסמן', source: 'import', athlete_id: 'real' });
    expect(await ask({ athleteId: 'real' }, 'academy')).toMatchObject({ status: 200, placed: 'academy' });
    expect(one('athletes', 'real')).toMatchObject({ is_academy: true, group_id: null, approved: null, onboarding_status: null, academy_intake: { goal: 'x' } });
    expect(one('athletes', 'made')).toBeUndefined();
    expect(one('academy_candidates', 'form')).toMatchObject({ athlete_id: 'real', archived_at: null });
    expect(one('academy_candidates', 'file')).toMatchObject({ athlete_id: null, archived_reason: MERGED_REASON });
  });
  it('only a line in the file, already on their account: it becomes an applicant and they leave the club list', async () => {
    athlete({ id: 'real', name: 'Omer', email: STRAVA, group_id: 'g3' });
    card({ id: 'file', name: 'עומר', source: 'import', athlete_id: 'real' });
    await ask({ athleteId: 'real' }, 'academy');
    expect(one('athletes', 'real')).toMatchObject({ is_academy: true, group_id: null });
    expect(one('academy_candidates', 'file')).toMatchObject({ source: 'club', athlete_id: 'real' });
  });
  it('a club request goes onto the account of the form, still open for the acceptance to close', async () => {
    bothLists();
    request({ id: 'r', email: 'omer@example.test', full_name: 'עומר וייסמן', phone: '0501234567' });
    await ask({ requestId: 'r' }, 'academy');
    expect(one('signup_requests', 'r')).toMatchObject({ status: 'pending', athlete_id: 'made' });
    expect(one('athletes', 'made')).toMatchObject({ is_academy: true, approved: null });
  });
  it('a request and a line in the file, no account at all: one is opened, and the line gets their mail and phone', async () => {
    request({ id: 'r', email: 'dana@example.test', full_name: 'דנה לוי', phone: '0501234567' });
    card({ id: 'file', name: 'דנה לוי', source: 'import' });
    expect(await ask({ requestId: 'r' }, 'academy')).toMatchObject({ status: 200 });
    const made = db.tables.athletes[0];
    expect(made).toMatchObject({ email: 'dana@example.test', is_academy: true });
    expect(made.approved).not.toBe(true);
    expect(one('academy_candidates', 'file')).toMatchObject({ source: 'club', athlete_id: made.id, email: 'dana@example.test', phone: '0501234567' });
    expect(one('signup_requests', 'r')).toMatchObject({ status: 'pending', athlete_id: made.id });
  });
  it('the account holds another form: refused, and everything is as it was', async () => {
    bothLists();
    card({ id: 'other', name: 'q', athlete_id: 'real', created_at: '2026-12-01T00:00:00Z' });
    one('academy_candidates', 'other')!.accepted_at = 'x';
    request({ id: 'r', email: 'omer@example.test', full_name: 'עומר', athlete_id: 'real' });
    expect(await ask({ requestId: 'r', athleteId: 'real' }, 'academy')).toMatchObject({ status: 409 });
    expect(one('athletes', 'real')).toMatchObject({ is_academy: false, group_id: 'g3' });
    expect(one('athletes', 'made')).toBeDefined();
    expect(one('academy_candidates', 'form')).toMatchObject({ athlete_id: 'made' });
  });
  it('an account that gives more than the approver has, or that was approved meanwhile: refused', async () => {
    bothLists();
    powers.more = true;
    expect(await ask({ athleteId: 'real' }, 'academy')).toMatchObject({ status: 403 });
    powers.more = false;
    one('athletes', 'real')!.approved = true;
    expect(await ask({ athleteId: 'real' }, 'academy')).toMatchObject({ status: 409 });
    expect(one('athletes', 'real')).toMatchObject({ is_academy: false, group_id: 'g3' });
  });
});

describe('to the club', () => {
  it('two accounts: the approval goes on, and the academy card is untouched', async () => {
    bothLists();
    expect(await ask({ athleteId: 'real' }, 'club')).toBeNull();
    expect(one('academy_candidates', 'form')).toMatchObject({ athlete_id: 'made', archived_at: null });
  });
  it('one account for both: it leaves the academy first, so they are not let in as a trainee with no coach', async () => {
    bothLists();
    request({ id: 'r', email: 'omer@example.test', full_name: 'עומר וייסמן' });
    expect(await ask({ requestId: 'r' }, 'club')).toBeNull();
    expect(one('athletes', 'made')).toMatchObject({ is_academy: false, role: 'runner' });
    expect(one('academy_candidates', 'form')!.archived_at).toBeTruthy();
    expect(db.tables.signup_requests).toHaveLength(1);
  });
});

describe('linking a card to an account that has a line of the file', () => {
  it('a line somebody invited, or another form: taken, and nothing moves', async () => {
    bothLists();
    card({ id: 'file', source: 'import', athlete_id: 'real', invited_at: 'x' });
    expect(await linkCard(db.client as never, 'form', { id: 'real' }, {})).toEqual({ result: 'taken' });
    Object.assign(one('academy_candidates', 'file')!, { invited_at: null, source: 'instagram' });
    expect(await linkCard(db.client as never, 'form', { id: 'real' }, {})).toEqual({ result: 'taken' });
    expect(one('athletes', 'made')).toBeDefined();
    expect(one('academy_candidates', 'file')).toMatchObject({ athlete_id: 'real', archived_at: null });
  });
});

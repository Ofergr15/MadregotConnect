// Who hears of an answer to a test invitation when it is sent again: whoever was not told. Invented people; nothing is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let caller: Record<string, unknown>;
let lost = false;
const pushes: Array<{ athleteId: string; kind: string }> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/academy/testReminders-server', async (o) => ({ ...(await o<object>()), reminderIdsFor: async () => ({ before: null, after: null }), armTestReminders: async () => ({ before: null, after: null }), disarmTestReminders: async () => {} }));
vi.mock('@/lib/academy/trainee-coaches', async (o) => ({ ...(await o<object>()), coachIdsOf: async () => ['c1', 'c2'] }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { athleteId: string; kind: string; dedupKey?: string }) => {
  pushes.push(p);
  if (p.dedupKey && !lost) db.tables.scheduled_notifications.push({ dedup_key: p.dedupKey, created_at: new Date().toISOString() });
} }));
const { PATCH } = await import('@/app/api/academy/test-invitation/route');

const A = '2099-09-17T04:00:00.000Z', B = '2099-09-18T04:00:00.000Z';
const patch = async (body: object) => expect((await PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ id: 'inv', ...body }) }))).status).toBe(200);
const trainee = () => { caller = { athleteId: 't', role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false }; };
const staff = () => { caller = { athleteId: 'c1', role: 'academy_coach', roles: ['academy_coach'], isStaff: true, isSuperUser: false }; };
const yes = (slot = A) => patch({ action: 'confirm', slot });
const heard = (kind: string) => pushes.filter((p) => p.kind === kind).map((p) => p.athleteId).sort();
const later = (min: number) => vi.setSystemTime(Date.now() + min * 60_000);
const CONFIRMED = 'academy_test_confirmed', BOTH = ['c1', 'c2'];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  pushes.length = 0; lost = false; trainee();
  db = createMemoryDb({ schema: {
    academy_test_invitations: ['id', 'athlete_id', 'protocol', 'proposed_slots', 'confirmed_slot', 'confirmed_at', 'status', 'requested_note', 'test_id', 'created_at', 'updated_at', 'reminder_before_id', 'reminder_after_id'],
    athletes: ['id', 'name', 'coach_id', 'is_academy', 'academy_coach_id', 'approved', 'status', 'role', 'extra_roles', 'email'],
    academy_candidates: ['id', 'athlete_id', 'stage', 'status'], scheduled_notifications: ['dedup_key', 'created_at'],
  } });
  db.tables.athletes.push({ id: 't', name: 'Trainee', is_academy: true, academy_coach_id: 'c1', approved: true, status: 'active', role: 'runner', extra_roles: [] });
  db.tables.academy_test_invitations.push({ id: 'inv', athlete_id: 't', protocol: '30min', proposed_slots: [A, B], confirmed_slot: null, confirmed_at: null, status: 'proposed', requested_note: null, test_id: null });
});
afterEach(() => vi.useRealTimers());

describe("the trainee's yes", () => {
  it('said twice, also much later: the coaches hear it once', async () => {
    await yes(); await yes(); later(60); await yes(); later(60); await yes();
    expect(heard(CONFIRMED)).toEqual(BOTH);
  });
  it('after staff set the same time: the coaches hear it, a moment later or days later, and once', async () => {
    staff(); await yes();
    expect(pushes).toEqual([]);
    trainee(); await yes(); await yes();
    expect(heard(CONFIRMED)).toEqual(BOTH);
  });
  it('said, moved, and set back by staff: the yes to it is told again', async () => {
    await yes(A); later(5); await yes(B); later(5);
    staff(); await yes(A); later(1);
    pushes.length = 0; trainee(); await yes(A);
    expect(heard(CONFIRMED)).toEqual(BOTH);
  });
  it('told already, and staff set the same time again: not told twice', async () => {
    await yes(); later(5); staff(); await yes(); later(5); trainee(); await yes();
    expect(heard(CONFIRMED)).toEqual(BOTH);
  });
  it('another time, and back: each is told', async () => {
    await yes(A); await yes(B); await yes(A);
    expect(heard(CONFIRMED)).toHaveLength(6);
  });
  it('saved, and the server stopped: said again, the coaches hear it', async () => {
    lost = true; await yes(); lost = false;
    pushes.length = 0; await yes();
    expect(heard(CONFIRMED)).toEqual(BOTH);
  });
});

describe('another time, and offered times', () => {
  it('the same request at once is told once; after a while it is asked again', async () => {
    const ask = (note: string) => patch({ action: 'other', note });
    await ask('morning'); await ask('morning');
    expect(heard('academy_test_other_time')).toEqual(BOTH);
    await ask('evening');
    expect(heard('academy_test_other_time')).toHaveLength(4);
    later(3); await ask('evening');
    expect(heard('academy_test_other_time')).toHaveLength(6);
  });
  it('the same times at once are told once; sent again after days, or in another order, the trainee hears', async () => {
    staff();
    const offer = (slots: string[]) => patch({ action: 'offer', slots });
    const n = () => heard('academy_test_invite').length;
    await offer([B]); await offer([B]);
    expect(n()).toBe(1);
    later(3 * 24 * 60); await offer([B]);
    expect(n()).toBe(2);
    await offer([A, B]); await offer([B, A]); await offer([B, B]);
    expect(n()).toBe(5);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { rsvpClosed } from '@/lib/events/rsvp';

/** POST /api/events/[id]/register read neither the event's date nor its registration_deadline. */
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/auth-session', () => ({
  requireAthlete: async () => ({ ok: true, user: { athleteId: 'a1', isStaff: false } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const route = await import('@/app/api/events/[id]/register/route');
const ctx = { params: Promise.resolve({ id: 'e1' }) };
const post = () => route.POST(new Request('http://x', { method: 'POST' }), ctx);
const rows = () => db.tables.event_registrations;

function seed(event: Record<string, unknown>, mine?: string) {
  db = createMemoryDb({
    schema: {
      events: ['id', 'name', 'date', 'end_date', 'registration_deadline', 'capacity', 'status'],
      event_registrations: ['id', 'event_id', 'athlete_id', 'status', 'created_at'],
    },
    unique: { event_registrations: [['event_id', 'athlete_id']] },
  });
  db.client.rpc = async () => ({ data: true, error: null });
  db.tables.events.push({ id: 'e1', name: 'x', end_date: null, registration_deadline: null, capacity: null, status: 'published', ...event });
  if (mine) rows().push({ id: 'r1', event_id: 'e1', athlete_id: 'a1', status: mine, created_at: '2026-12-01T00:00:00.000Z' });
}
const at = (iso: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)); };
beforeEach(() => at('2026-12-24T10:00:00Z'));
afterEach(() => vi.useRealTimers());

describe('registering', () => {
  it('an event that is over → 409 event_over, nobody is added', async () => {
    seed({ date: '2026-12-23' });
    const r = await post();
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: expect.stringMatching(/הסתיים/), code: 'event_over' });
    expect(rows()).toHaveLength(0);
  });

  it('registration that closed yesterday → 409 registration_closed', async () => {
    seed({ date: '2027-01-10', registration_deadline: '2026-12-23' });
    const r = await post();
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe('registration_closed');
    expect(rows()).toHaveLength(0);
  });

  it.each<[string, Record<string, unknown>]>([
    ['the day of the event', { date: '2026-12-24' }],
    ['the last day of registration', { date: '2027-01-10', registration_deadline: '2026-12-24' }],
    ['the last day of an event of several days', { date: '2026-12-22', end_date: '2026-12-24' }],
    ['an event with no deadline', { date: '2027-01-10' }],
  ])('%s → registered', async (_n, event) => {
    seed(event);
    expect((await post()).status).toBe(200);
    expect(rows()).toHaveLength(1);
  });

  it("the day changes at midnight in Israel, not in UTC", async () => {
    seed({ date: '2026-12-24' });
    at('2026-12-24T21:59:00Z'); // 23:59 in Israel
    expect((await post()).status).toBe(200);
    seed({ date: '2026-12-24' });
    at('2026-12-24T22:01:00Z'); // 00:01 on the 25th
    expect((await post()).status).toBe(409);
  });

  it('somebody already in, or waiting, gets their own state back (a resend), unchanged', async () => {
    for (const status of ['registered', 'waitlisted']) {
      seed({ date: '2027-01-10', registration_deadline: '2026-12-23', capacity: 10 }, status);
      const r = await post();
      expect(r.status).toBe(200);
      expect((await r.json()).registration.status).toBe(status);
      expect(rows()[0].created_at).toBe('2026-12-01T00:00:00.000Z');
    }
  });

  it('somebody who cancelled cannot come back after it closed', async () => {
    seed({ date: '2027-01-10', registration_deadline: '2026-12-23' }, 'cancelled');
    expect((await post()).status).toBe(409);
    expect(rows()[0].status).toBe('cancelled');
  });

  it('cancelling stays possible after it closed and after the event', async () => {
    for (const event of [{ date: '2027-01-10', registration_deadline: '2026-12-23' }, { date: '2026-12-20' }]) {
      seed(event, 'registered');
      expect((await route.DELETE(new Request('http://x', { method: 'DELETE' }), ctx)).status).toBe(200);
      expect(rows()[0].status).toBe('cancelled');
    }
  });
});

describe('rsvpClosed', () => {
  it('over comes before closed; a row with no date stays open', () => {
    expect(rsvpClosed({ date: '2026-12-01', registration_deadline: '2026-11-30' }, '2026-12-24')).toBe('event_over');
    expect(rsvpClosed({}, '2026-12-24')).toBeNull();
    // An end before the start is a typing mistake: the start still counts.
    expect(rsvpClosed({ date: '2026-12-25', end_date: '2026-12-20' }, '2026-12-24')).toBeNull();
  });
});

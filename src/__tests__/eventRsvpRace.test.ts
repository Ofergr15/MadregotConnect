import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

// Q-178 race sweep: two RSVPs for the LAST spot in the same instant, and two cancels at once.
// The memory db yields between every query, so Promise.all interleaves the two requests the
// way two serverless invocations do: both count before either writes.

let callers: string[] = [];
vi.mock('@/lib/auth-session', () => ({
  // Each request takes the next identity in line at the moment it authenticates.
  requireAthlete: async () => ({ ok: true, user: { athleteId: callers.shift()!, isStaff: false } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/events/lifecycle', async (orig) => ({ ...(await orig<object>()), isVisibleTo: () => true }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const reg = await import('@/app/api/events/[id]/register/route');

const ctx = { params: Promise.resolve({ id: 'e1' }) };
const post = () => reg.POST(new Request('http://x', { method: 'POST' }), ctx);
const del = () => reg.DELETE(new Request('http://x', { method: 'DELETE' }), ctx);
const rows = () => db.tables.event_registrations;
const registered = () => rows().filter((r) => r.status === 'registered').map((r) => r.athlete_id);

/** Migration 355's lease, in memory: one holder per name, release by the holder only. */
function withLeaseRpc() {
  const leases = new Map<string, string>();
  db.client.rpc = async (fn: string, args: Record<string, unknown>) => {
    const name = String(args.p_name);
    if (fn === 'cron_lock_acquire') {
      if (leases.has(name)) return { data: false, error: null };
      leases.set(name, String(args.p_holder));
      return { data: true, error: null };
    }
    if (leases.get(name) === args.p_holder) leases.delete(name);
    return { data: true, error: null };
  };
  return leases;
}

function seed(capacity: number | null) {
  db = createMemoryDb({
    schema: { events: ['id', 'capacity'], event_registrations: ['id', 'event_id', 'athlete_id', 'status', 'created_at'] },
    unique: { event_registrations: [['event_id', 'athlete_id']] },
  });
  db.tables.events.push({ id: 'e1', capacity });
}

describe('RSVP race (Q-178)', () => {
  beforeEach(() => seed(1));

  it('two members tapping for the last spot at once: one registered, one waitlisted', async () => {
    const leases = withLeaseRpc();
    callers = ['a1', 'a2'];
    const [r1, r2] = await Promise.all([post(), post()]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const [b1, b2] = await Promise.all([r1.json(), r2.json()]);
    expect(registered()).toHaveLength(1);
    expect(rows().filter((r) => r.status === 'waitlisted')).toHaveLength(1);
    expect([b1.registration.status, b2.registration.status].sort()).toEqual(['registered', 'waitlisted']);
    // The loser's answer is the true state, not a stale "you're in".
    expect(b2.registeredCount).toBe(1);
    expect(b2.waitlistCount).toBe(1);
    expect(leases.size).toBe(0);
  });

  it('without the lease (355 not applied) it still answers — fail open, as before', async () => {
    callers = ['a1', 'a2'];
    const res = await Promise.all([post(), post()]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    // This is the race the lease closes: unlocked, both counted the spot free.
    expect(registered()).toHaveLength(2);
  });

  it('a double tap by the same member writes one row', async () => {
    withLeaseRpc();
    callers = ['a1', 'a1'];
    const res = await Promise.all([post(), post()]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect(rows()).toHaveLength(1);
    expect(registered()).toEqual(['a1']);
  });

  it('two cancels at once free the spot once and promote one waiter once', async () => {
    seed(1);
    withLeaseRpc();
    db.tables.event_registrations.push(
      { id: 'r1', event_id: 'e1', athlete_id: 'a1', status: 'registered', created_at: '2026-12-01T00:00:00Z' },
      { id: 'w1', event_id: 'e1', athlete_id: 'w1', status: 'waitlisted', created_at: '2026-12-02T00:00:00Z' },
      { id: 'w2', event_id: 'e1', athlete_id: 'w2', status: 'waitlisted', created_at: '2026-12-03T00:00:00Z' },
    );
    callers = ['a1', 'a1'];
    const [x, y] = await Promise.all([del(), del()]);
    const [bx, by] = await Promise.all([x.json(), y.json()]);
    expect([x.status, y.status]).toEqual([200, 200]);
    expect([...bx.promotedAthleteIds, ...by.promotedAthleteIds]).toEqual(['w1']);
    expect(registered()).toEqual(['w1']);
    expect(rows().find((r) => r.id === 'w2')!.status).toBe('waitlisted');
  });

  it('a lease held past the wait answers 503 retryable, and writes nothing', async () => {
    const leases = withLeaseRpc();
    leases.set('event-rsvp:e1', 'someone-else');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
    try {
      callers = ['a1'];
      const p = post();
      await vi.advanceTimersByTimeAsync(6000);
      const res = await p;
      expect(res.status).toBe(503);
      expect(res.headers.get('Retry-After')).toBe('1');
      expect(await res.json()).toMatchObject({ error: 'busy', retryable: true });
      expect(rows()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

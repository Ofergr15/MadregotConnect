import { describe, it, expect, vi } from 'vitest';
import { withEventRsvpLock, RSVP_LOCK_TTL_SECONDS } from '../rsvp-lock';

type Rpc = { fn: string; args: Record<string, unknown> };

/** An in-memory lease table, like migration 355: one holder per name, released by the holder only. */
function leaseDb(preheld: string[] = []) {
  const leases = new Map<string, string>(preheld.map((n) => [n, 'someone-else']));
  const calls: Rpc[] = [];
  const db = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      const name = String(args.p_name);
      if (fn === 'cron_lock_acquire') {
        if (leases.has(name)) return { data: false, error: null };
        leases.set(name, String(args.p_holder));
        return { data: true, error: null };
      }
      if (leases.get(name) === args.p_holder) leases.delete(name);
      return { data: true, error: null };
    },
  };
  return { db, leases, calls };
}

describe('withEventRsvpLock', () => {
  it('runs the job under a per-event lease and releases it', async () => {
    const { db, leases, calls } = leaseDb();
    const out = await withEventRsvpLock(db, 'evt-1', async () => 42);
    expect(out).toEqual({ ok: true, value: 42 });
    const acquire = calls.find((c) => c.fn === 'cron_lock_acquire')!;
    expect(acquire.args.p_name).toBe('event-rsvp:evt-1');
    expect(acquire.args.p_ttl_seconds).toBe(RSVP_LOCK_TTL_SECONDS);
    expect(leases.size).toBe(0);
  });

  it('does not block a different event', async () => {
    const { db } = leaseDb(['event-rsvp:evt-1']);
    const out = await withEventRsvpLock(db, 'evt-2', async () => 'ok', { waitMs: 0 });
    expect(out).toEqual({ ok: true, value: 'ok' });
  });

  it('answers busy, without running the job, when the lease stays held past waitMs', async () => {
    const { db } = leaseDb(['event-rsvp:evt-1']);
    const job = vi.fn(async () => 1);
    const out = await withEventRsvpLock(db, 'evt-1', job, { waitMs: 30, stepMs: 5 });
    expect(out).toEqual({ ok: false, reason: 'busy' });
    expect(job).not.toHaveBeenCalled();
  });

  it('waits its turn and runs once the lease is freed', async () => {
    const { db, leases } = leaseDb(['event-rsvp:evt-1']);
    setTimeout(() => leases.delete('event-rsvp:evt-1'), 20);
    const out = await withEventRsvpLock(db, 'evt-1', async () => 'late', { waitMs: 1000, stepMs: 5 });
    expect(out).toEqual({ ok: true, value: 'late' });
  });

  it('serialises two callers for the same event', async () => {
    const { db } = leaseDb();
    let running = 0; let maxRunning = 0;
    const job = async () => {
      running++; maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 15));
      running--;
      return true;
    };
    const [a, b] = await Promise.all([
      withEventRsvpLock(db, 'evt-1', job, { stepMs: 5 }),
      withEventRsvpLock(db, 'evt-1', job, { stepMs: 5 }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(maxRunning).toBe(1);
  });

  it('fails open: an rpc error runs the job unlocked', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = { rpc: async () => ({ data: null, error: { code: '42883', message: 'missing' } }) };
    const out = await withEventRsvpLock(db, 'evt-1', async () => 'unlocked');
    expect(out).toEqual({ ok: true, value: 'unlocked' });
    err.mockRestore();
  });

  it('releases the lease even when the job throws', async () => {
    const { db, leases } = leaseDb();
    await expect(withEventRsvpLock(db, 'evt-1', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(leases.size).toBe(0);
  });
});

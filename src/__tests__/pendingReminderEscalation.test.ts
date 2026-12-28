import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tickLedger } from '@/lib/cron/tick-ledger';

/**
 * The approvers' "still waiting" reminder escalates (2026-10-19): mornings for a
 * wait past a day; evenings, and by email, past two; it lands on the funnel's
 * approval step; and a request whose person is already approved rings nobody.
 */
let requests: Array<{ id: string; full_name: string | null; created_at: string; athlete_id: string | null }>;
let athletes: Array<{ id: string; name: string | null; approved: boolean | null }>;
const pushes: Array<{ url: string; body: string }> = [];
const digests: Array<{ count: number; day: string }> = [];
let pushFails = false;
let readFails = false;
/** What the ledger held when the mail went out. */
let onDigest: () => void = () => {};

vi.mock('@/lib/notifications/staff', () => ({
  notifyStaff: async (o: { url: string; copy: (l: 'he') => { body: string } }) => { if (pushFails) throw new Error('push'); pushes.push({ url: o.url, body: o.copy('he').body }); return { sent: 1 }; },
}));
vi.mock('@/lib/email', () => ({ notifyAdminPendingDigest: async (p: { count: number; day: string }) => { digests.push(p); onDigest(); return { ok: true }; } }));

const NOW = new Date('2026-10-19T16:00:00Z');
const db = {
  from(table: string) {
    let cutoff = '';
    const chain: Record<string, unknown> = {};
    Object.assign(chain, {
      select: () => chain, eq: () => chain,
      lte: (_c: string, v: string) => { cutoff = v; return chain; },
      order: () => chain,
      range: async () => (readFails ? { data: null, error: new Error('read') } : { data: requests.filter((r) => r.created_at <= cutoff), error: null }),
      in: async () => ({ data: athletes, error: null }),
    });
    void table;
    return chain;
  },
};
/** The tick's own ledger over a table in memory. `read: null` = cannot be read, `write: false` = cannot be written. */
const ledger = (o: { read?: null; write?: false } = {}) => {
  const rows = new Map<string, string>();
  const failures: string[] = [];
  const cond = (done: (id: string) => object) => {
    let id = '';
    const q = { eq: (c: string, v: string) => { if (c === 'id') id = v; return q; }, then: (ok: (r: object) => void) => ok(done(id)) };
    return q;
  };
  const table = {
    select: () => {
      let tag = '';
      const q = { eq: (c: string, v: string) => { if (c === 'url') tag = v.replace('#ledger:', ''); return q; },
        then: (ok: (r: object) => void) => ok(o.read === null ? { count: null, error: { message: 'read' } } : { count: [...rows.values()].includes(tag) ? 1 : 0, error: null }) };
      return q;
    },
    insert: async (r: { id: string; body_he: string }) => {
      if (o.write === false) return { error: { message: 'write' } };
      if (rows.has(r.id)) return { error: { code: '23505' } };
      rows.set(r.id, r.body_he);
      return { error: null };
    },
    update: () => cond(() => ({ error: null })),
    delete: () => cond((id) => { rows.delete(id); return { error: null }; }),
  };
  return Object.assign(tickLedger({ from: () => table } as never, (step) => { failures.push(step); }), { failures, fired: () => [...rows.values()] });
};
const { runPendingReminders, PENDING_REMINDER_URL } = await import('@/lib/onboarding/pending-reminder');

beforeEach(() => {
  pushes.length = 0; digests.length = 0; pushFails = false; readFails = false; onDigest = () => {};
  requests = [
    { id: 'r1', full_name: 'Omer Weisman', created_at: '2026-10-13T08:00:00Z', athlete_id: 'a1' },
    { id: 'r2', full_name: 'Yoav Shachaf', created_at: '2026-10-13T07:00:00Z', athlete_id: 'a2' },
    { id: 'r3', full_name: 'Noa Levi', created_at: '2026-10-18T10:00:00Z', athlete_id: null },
  ];
  athletes = [{ id: 'a1', name: 'Omer Weisman', approved: false }, { id: 'a2', name: 'Yoav Shachaf', approved: true }];
});

describe('the escalating approval reminder', () => {
  it('morning: everyone past a day, minus the already-approved, onto the funnel step', async () => {
    const n = await runPendingReminders(db as never, NOW, ledger());
    expect(n).toBe(2);
    expect(pushes[0].url).toBe(PENDING_REMINDER_URL);
    expect(pushes[0].body).toContain('Omer Weisman');
    expect(pushes[0].body).not.toContain('Yoav');
    expect(digests).toHaveLength(0);
  });

  it('evening: only waits past two days, and the approvers get the email too', async () => {
    const n = await runPendingReminders(db as never, NOW, ledger(), 'evening');
    expect(n).toBe(1);
    expect(pushes[0].body).not.toContain('Noa');
    expect(digests).toEqual([expect.objectContaining({ count: 1 })]);
  });

  const evening = (l: ReturnType<typeof ledger>) => runPendingReminders(db as never, NOW, l, 'evening');

  it('the digest goes out once: claimed before it is sent, with the day for its key', async () => {
    const l = ledger();
    let claimed: string[] = [];
    onDigest = () => { claimed = l.fired(); };
    await evening(l); await evening(l);
    expect(digests).toEqual([expect.objectContaining({ day: '2026-10-19' })]);
    expect(pushes).toHaveLength(1);
    expect(claimed).toEqual(['pendingReminder:2026-10-19:evening']);
  });

  it.each([['read', { read: null }], ['written', { write: false }]] as const)('a ledger that cannot be %s sends nothing and is reported', async (_n, o) => {
    const l = ledger(o);
    expect(await evening(l)).toBe(0);
    expect(l.failures).toEqual([expect.stringMatching(/^ledger not/)]);
    expect([pushes, digests]).toEqual([[], []]);
  });

  it('requests that cannot be read leave the evening open for the next tick', async () => {
    const l = ledger();
    readFails = true;
    await expect(evening(l)).rejects.toThrow('read');
    readFails = false;
    expect(await evening(l)).toBe(1);
    expect(digests).toHaveLength(1);
  });

  it('a morning push that reached nobody is tried again by the next tick', async () => {
    const l = ledger();
    pushFails = true;
    await expect(runPendingReminders(db as never, NOW, l)).rejects.toThrow('push');
    pushFails = false;
    expect(await runPendingReminders(db as never, NOW, l)).toBe(2);
    expect(pushes).toHaveLength(1);
  });

  it('a push that fails is reported, the mail still goes, and neither goes again', async () => {
    const l = ledger();
    pushFails = true;
    await expect(evening(l)).rejects.toThrow('push');
    pushFails = false;
    expect(await evening(l)).toBe(0);
    expect(digests).toHaveLength(1);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answeredByEvent, athletesWithPush, firedTags, IN_CHUNK, readIn, registeredByEvent } from '@/lib/cron/tick-batch';
import { dev, fakeDb, newHarnessState } from './helpers/notifSenderHarness';

/** Q-048: the cron tick asks once per list, not once per event / push / athlete. */

type Row = Record<string, unknown>;

/** A filtering stand-in (eq / in / range) that records every read it answers. */
function tableDb(tables: Record<string, Row[]>, failing: Set<string> = new Set()) {
  const reads: string[] = [];
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    const q = {
      select: () => q,
      order: () => q,
      eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
      in: (k: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[k])); return q; },
      range: async (a: number, b: number) => {
        reads.push(table);
        return failing.has(table) ? { data: null, error: { message: 'down' } } : { data: rows.slice(a, b + 1), error: null };
      },
    };
    return q;
  };
  return { db: { from } as never, reads };
}

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('readIn', () => {
  it('asks nothing for an empty list', async () => {
    const page = vi.fn();
    expect(await readIn('x', [], page)).toEqual([]);
    expect(page).not.toHaveBeenCalled();
  });

  it('de-duplicates, and splits a long list into chunks', async () => {
    const ids = Array.from({ length: IN_CHUNK + 1 }, (_, i) => `id${i}`);
    const page = vi.fn(async (chunk: string[]) => ({ data: chunk, error: null }));
    expect(await readIn<string>('x', [...ids, ...ids], page)).toEqual(ids);
    expect(page.mock.calls.map(([c]) => c.length)).toEqual([IN_CHUNK, 1]);
  });

  it('a failed chunk answers nothing for its own ids only, and does not throw', async () => {
    const ids = Array.from({ length: IN_CHUNK + 1 }, (_, i) => `id${i}`);
    const rows = await readIn<string>('x', ids, async (chunk) => (chunk.length > 1 ? { data: null, error: { message: 'down' } } : { data: chunk, error: null }));
    expect(rows).toEqual([`id${IN_CHUNK}`]);
  });
});

describe('the tick reads', () => {
  it('firedTags: one read; only sent rows of the asked kind count', async () => {
    const { db, reads } = tableDb({ scheduled_notifications: [
      { kind: 'training_before', status: 'sent', url: '#ledger:a' },
      { kind: 'training_before', status: 'failed', url: '#ledger:b' },
      { kind: 'setup_snapshot', status: 'sent', url: '#ledger:c' },
    ] });
    expect(await firedTags(db, ['a', 'b', 'c', 'd'])).toEqual(new Set(['a']));
    expect(reads).toHaveLength(1);
    expect(await firedTags(db, ['a', 'c'], 'setup_snapshot')).toEqual(new Set(['c']));
  });

  it('registeredByEvent: grouped per event, cancelled left out, past 1000 rows', async () => {
    const many = Array.from({ length: 1001 }, (_, i) => ({ event_id: 'e1', athlete_id: `a${i}`, status: 'registered' }));
    const { db } = tableDb({ event_registrations: [...many,
      { event_id: 'e2', athlete_id: 'w', status: 'waitlisted' },
      { event_id: 'e2', athlete_id: 'x', status: 'cancelled' },
      { event_id: 'other', athlete_id: 'y', status: 'registered' }] });
    const got = await registeredByEvent(db, ['e1', 'e2', 'e3']);
    expect(got.get('e1')).toHaveLength(1001);
    expect(got.get('e2')).toEqual(['w']);
    expect([...got.keys()]).toEqual(['e1', 'e2']);
  });

  it('answeredByEvent: a cancelled row counts as an answer; a failed read throws', async () => {
    const tables = { event_registrations: [
      { event_id: 'e1', athlete_id: 'in', status: 'registered' },
      { event_id: 'e1', athlete_id: 'wait', status: 'waitlisted' },
      { event_id: 'e1', athlete_id: 'no', status: 'cancelled' },
      { event_id: 'other', athlete_id: 'y', status: 'registered' }] };
    const got = await answeredByEvent(tableDb(tables).db, ['e1', 'e2']);
    expect([...got]).toEqual([['e1', ['in', 'wait', 'no']]]);
    await expect(answeredByEvent(tableDb(tables, new Set(['event_registrations'])).db, ['e1'])).rejects.toThrow();
  });

  it('athletesWithPush: each athlete once; a failed read is nobody', async () => {
    const tables = { push_subscriptions: [{ athlete_id: 'a' }, { athlete_id: 'a' }, { athlete_id: 'z' }] };
    const { db, reads } = tableDb(tables);
    expect(await athletesWithPush(db, ['a', 'b'])).toEqual(new Set(['a']));
    expect(reads).toHaveLength(1);
    expect(await athletesWithPush(tableDb(tables, new Set(['push_subscriptions'])).db, ['a'])).toEqual(new Set());
  });
});

const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', async () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));

describe('the route, 09:00, three events each way', () => {
  it('reads registrations once per stage, and each event still reaches exactly its own people', async () => {
    Object.assign(h, newHarnessState());
    h.audience['all:'] = ['r1', 'r2', 'u1'];
    delete process.env.CRON_SECRET;
    for (const m of ['info', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T07:00:00Z')); // 09:00 Israel
    let registrationReads = 0;
    const list = ['e1', 'e2', 'e3'].map((id) => ({ id, name: id }));
    (globalThis as { __db?: unknown }).__db = fakeDb({
      events: (f: unknown[][]) => (f.some((x) => x[0] !== 'neq' && (x[1] === 'date' || x[1] === 'registration_deadline')) ? list : []),
      event_registrations: (f: unknown[][]) => {
        registrationReads += 1;
        const statuses = f.find((x) => x[0] === 'in' && x[1] === 'status')?.[2] as string[];
        return [
          { event_id: 'e1', athlete_id: 'r1', status: 'registered' }, { event_id: 'e1', athlete_id: 'r2', status: 'registered' },
          { event_id: 'e2', athlete_id: 'r2', status: 'registered' }, { event_id: 'e3', athlete_id: 'r1', status: 'cancelled' },
        ].filter((r) => statuses.includes(r.status));
      },
      // e1's tomorrow reminder already went out.
      scheduled_notifications: (f: unknown[][]) => (f.some((x) => x[0] === 'in' && x[1] === 'url' && (x[2] as string[]).includes('#ledger:eventReminder:e1:2026-12-02'))
        ? [{ url: '#ledger:eventReminder:e1:2026-12-02' }] : []),
    });
    await (await import('@/app/api/cron/tick/route')).GET(new Request('http://localhost/api/cron/tick'));

    const sent = (h.calls as Array<[string, unknown, { tag?: string }]>)
      .filter((c) => c[0] === 'sendPushLocalized' && /^(eventReminder|regDeadline):/.test(String(c[2]?.tag)))
      .map((c) => [c[2].tag, c[1]]);
    expect(sent).toEqual([
      ['eventReminder:e2:2026-12-02', [dev('r2')]],
      ['regDeadline:e1:2026-12-02', [dev('u1')]],
      ['regDeadline:e2:2026-12-02', [dev('r1'), dev('u1')]],
      // r1 answered "not coming" to e3: no last call, and no reminder of it either.
      ['regDeadline:e3:2026-12-02', [dev('r2'), dev('u1')]],
    ]);
    expect(registrationReads).toBe(2);
  }, 30_000);
});

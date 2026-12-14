import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => { throw new Error('no DB in this test'); } }));

import { sendNotification, type SendDeps } from '@/lib/notifications/send';

/**
 * sendNotification EXACT mode (d0112 notif_unified_senders): the former direct senders hand over the push they
 * built and the devices / audience they resolved; the transport must see exactly the calls the direct sender
 * made. One test per option, plus: dedup is never consulted, and a transport throw reaches the sender.
 */

type Sub = { id: string; athlete_id: string };
const sub = (a: string, n = 1): Sub => ({ id: `${a}-${n}`, athlete_id: a });

function fakes(over: Partial<SendDeps> = {}) {
  const calls: unknown[] = [];
  const result = (subs: Sub[]) => ({ sent: subs.length, byAthlete: Object.fromEntries(subs.map((s) => [s.athlete_id, 1])) });
  const deps: Partial<SendDeps> = {
    resolveAudience: vi.fn(async (t: string, id: string | null) => { calls.push(['resolveAudience', t, id]); return [sub('a'), sub('b')] as never; }),
    sendPushLocalized: vi.fn(async (subs: Sub[], build: (l: 'he' | 'en') => unknown) => { calls.push(['localized', subs, build('he'), build('en')]); return result(subs); }) as never,
    sendPushDetailed: vi.fn(async (subs: Sub[], p: unknown) => { calls.push(['detailed', subs, p]); return result(subs); }) as never,
    persistNotifications: vi.fn(async (rows: unknown, by: unknown) => { calls.push(['persist', rows, by]); }) as never,
    notifyAthlete: vi.fn(async () => { throw new Error('exact mode must not use notifyAthlete'); }) as never,
    notifyStaff: vi.fn(async () => { throw new Error('exact mode must not use notifyStaff'); }) as never,
    alreadySentKeys: vi.fn(async () => { throw new Error('exact mode must not read dedup'); }) as never,
    recipientsForKind: vi.fn(async () => { throw new Error('exact mode must not narrow by routing'); }) as never,
    ...over,
  };
  return { deps, calls };
}

const push = (l: 'he' | 'en') => ({ title: l === 'he' ? 'שלום' : 'Hi', body: 'b', url: '/x', tag: 't', category: 'news' as const });

describe('sendNotification exact mode', () => {
  it('devices → sendPushLocalized(devices, push) as built: no kind, no category stamped from the kind', async () => {
    const { deps, calls } = fakes();
    const pushNoCat = (l: 'he' | 'en') => ({ title: l, body: 'b', url: '/x' });
    const r = await sendNotification('training_before', { devices: [sub('a')] as never }, { push: pushNoCat }, deps);
    expect(calls).toEqual([['localized', [sub('a')], { title: 'he', body: 'b', url: '/x' }, { title: 'en', body: 'b', url: '/x' }]]);
    expect(r).toMatchObject({ mode: 'exact', recipients: 1, sent: 1, deduped: 0, byAthlete: { a: 1 } });
  });

  it('audience → the same resolveAudience(type, id ?? null) the broadcast senders made, then the push', async () => {
    const { deps, calls } = fakes();
    await sendNotification('custom', { audience: 'group', id: 'g1' }, { push }, deps);
    await sendNotification('custom', { audience: 'all' }, { push }, deps);
    expect(calls[0]).toEqual(['resolveAudience', 'group', 'g1']);
    expect(calls[2]).toEqual(['resolveAudience', 'all', null]);
    expect(calls[1]).toEqual(['localized', [sub('a'), sub('b')], push('he'), push('en')]);
  });

  it("transport 'single' → one payload for every device, built once in the default locale (sendPushDetailed)", async () => {
    const { deps, calls } = fakes();
    await sendNotification('move_check', { devices: [sub('a'), sub('a', 2)] as never }, { push, transport: 'single' }, deps);
    expect(calls).toEqual([['detailed', [sub('a'), sub('a', 2)], push('he')]]);
  });

  it("quietHours 'exempt' → deferred: true on the payload (the quiet-hours re-send); default respects them", async () => {
    const { deps, calls } = fakes();
    await sendNotification('quiet_deferred', { devices: [sub('a')] as never }, { push, transport: 'single', quietHours: 'exempt' }, deps);
    await sendNotification('custom', { devices: [sub('a')] as never }, { push }, deps);
    expect(calls[0]).toEqual(['detailed', [sub('a')], { ...push('he'), deferred: true }]);
    expect((calls[1] as unknown[])[2]).not.toHaveProperty('deferred');
  });

  it('skipEmptyPush → no transport call for no devices; without it the call is made (as the direct senders did)', async () => {
    const { deps, calls } = fakes();
    const r = await sendNotification('event_new', { devices: [] }, { push, skipEmptyPush: true }, deps);
    expect(calls).toEqual([]);
    expect(r).toMatchObject({ sent: 0, byAthlete: {} });
    await sendNotification('event_tomorrow', { devices: [] }, { push }, deps);
    expect(calls).toEqual([['localized', [], push('he'), push('en')]]);
  });

  it('inbox → persistNotifications(rows, byAthlete) AFTER the push; a row function runs after the push too', async () => {
    const order: string[] = [];
    const { deps, calls } = fakes();
    const rows = async () => { order.push('rows'); return [{ athleteId: 'a', kind: 'day_session', title: 't', body: 'b', url: '/feed' }]; };
    const wrapped = deps.sendPushLocalized!;
    deps.sendPushLocalized = (async (...a: Parameters<typeof wrapped>) => { order.push('push'); return wrapped(...a); }) as never;
    await sendNotification('day_session', { devices: [sub('a')] as never }, { push, inbox: { rows } }, deps);
    expect(order).toEqual(['push', 'rows']);
    expect(calls[1]).toEqual(['persist', [{ athleteId: 'a', kind: 'day_session', title: 't', body: 'b', url: '/feed' }], { a: 1 }]);
  });

  it('inbox with a skipped push → rows still written, with an empty count map (the day-session shape)', async () => {
    const { deps, calls } = fakes();
    await sendNotification('day_session', { devices: [] }, { push, skipEmptyPush: true, inbox: { rows: [{ athleteId: 'x', kind: 'day_session', title: 't', body: 'b', url: '/feed' }] } }, deps);
    expect(calls).toEqual([['persist', [{ athleteId: 'x', kind: 'day_session', title: 't', body: 'b', url: '/feed' }], {}]]);
  });

  it('dedup is off: the same send twice reaches the transport twice, and no dedup read is made', async () => {
    const { deps, calls } = fakes();
    await sendNotification('custom', { devices: [sub('a')] as never }, { push }, deps);
    await sendNotification('custom', { devices: [sub('a')] as never }, { push }, deps);
    expect(calls).toHaveLength(2);
    expect(deps.alreadySentKeys).not.toHaveBeenCalled();
  });

  it('a transport throw reaches the sender (its own try/catch decides, as with the direct call)', async () => {
    const { deps } = fakes({ sendPushLocalized: vi.fn(async () => { throw new Error('push down'); }) as never });
    await expect(sendNotification('custom', { devices: [sub('a')] as never }, { push }, deps)).rejects.toThrow('push down');
  });

  it('the routed / members modes are untouched by exact mode (no `push` → the old modes)', async () => {
    const { deps } = fakes({ notifyAthlete: vi.fn(async () => ({ subscriptions: 1, delivered: 1 })) as never, recipientsForKind: vi.fn(async () => null) });
    const r = await sendNotification('cheer', ['a'], { title: 't', body: 'b', url: '/x' }, deps);
    expect(r.mode).toBe('members');
    expect(deps.notifyAthlete).toHaveBeenCalledTimes(1);
  });
});

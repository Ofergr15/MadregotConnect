import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * lib/notifications/legacy-transport: the flag-OFF shim over lib/push. lib/push is mocked at the
 * module boundary (no web-push, no APNs, no DB): each `legacyPush.*` must pass its arguments through
 * word for word, return what lib/push returns, and resolve lib/push at call time so a later spy or
 * re-implementation still sees the call.
 */

const sendPushLocalized = vi.fn();
const sendPushDetailed = vi.fn();
const persistNotifications = vi.fn();
vi.mock('@/lib/push', () => ({
  sendPushLocalized: (...a: unknown[]) => sendPushLocalized(...a),
  sendPushDetailed: (...a: unknown[]) => sendPushDetailed(...a),
  persistNotifications: (...a: unknown[]) => persistNotifications(...a),
}));

const { legacyPush } = await import('@/lib/notifications/legacy-transport');
const push = await import('@/lib/push');

const subs = [{ id: 's1', athlete_id: 'a1', endpoint: 'https://push.invalid/1', p256dh: 'k', auth: 'x' }] as any;

beforeEach(() => {
  sendPushLocalized.mockReset();
  sendPushDetailed.mockReset();
  persistNotifications.mockReset();
});

describe('legacyPush', () => {
  it('exposes exactly the three old transports', () => {
    expect(Object.keys(legacyPush).sort()).toEqual(['detailed', 'localized', 'persist']);
    for (const f of Object.values(legacyPush)) expect(typeof f).toBe('function');
  });

  it('localized forwards every argument to sendPushLocalized and returns its result', async () => {
    const result = { sent: 2, byAthlete: { a1: 2 } };
    sendPushLocalized.mockResolvedValueOnce(result);
    const build = vi.fn();
    const extra = { category: 'coach' };
    await expect((legacyPush.localized as any)(subs, build, extra)).resolves.toBe(result);
    expect(sendPushLocalized).toHaveBeenCalledTimes(1);
    expect(sendPushLocalized.mock.calls[0]).toEqual([subs, build, extra]);
    expect(sendPushLocalized.mock.calls[0][1]).toBe(build);
    expect(sendPushDetailed).not.toHaveBeenCalled();
    expect(persistNotifications).not.toHaveBeenCalled();
  });

  it('detailed forwards to sendPushDetailed with the same payload object', async () => {
    const payload = { title: 'T', body: 'B', url: '/x', kind: 'event_published' } as any;
    const result = { sent: 1, byAthlete: { a1: 1 } };
    sendPushDetailed.mockResolvedValueOnce(result);
    await expect(legacyPush.detailed(subs, payload)).resolves.toBe(result);
    expect(sendPushDetailed).toHaveBeenCalledWith(subs, payload);
    expect(sendPushDetailed.mock.calls[0][1]).toBe(payload);
    expect(sendPushLocalized).not.toHaveBeenCalled();
  });

  it('persist forwards the rows to persistNotifications', async () => {
    const rows = [{ athleteId: 'a1', kind: 'admin_message', title: 'T', body: 'B' }] as any;
    persistNotifications.mockResolvedValueOnce(undefined);
    await expect(legacyPush.persist(rows)).resolves.toBeUndefined();
    expect(persistNotifications).toHaveBeenCalledTimes(1);
    expect(persistNotifications.mock.calls[0][0]).toBe(rows);
  });

  it('passes through extra trailing arguments unchanged', async () => {
    persistNotifications.mockResolvedValueOnce('ok');
    const rows: any[] = [];
    await (legacyPush.persist as any)(rows, { dedupe: true }, 3);
    expect(persistNotifications.mock.calls[0]).toEqual([rows, { dedupe: true }, 3]);
  });

  it('works with no subscriptions (the empty call still reaches lib/push)', async () => {
    sendPushDetailed.mockResolvedValueOnce({ sent: 0, byAthlete: {} });
    await expect(legacyPush.detailed([], { title: 'T', body: 'B' } as any)).resolves.toEqual({ sent: 0, byAthlete: {} });
    expect(sendPushDetailed).toHaveBeenCalledWith([], { title: 'T', body: 'B' });
  });

  it('lets a lib/push rejection propagate', async () => {
    const boom = new Error('push failed');
    sendPushDetailed.mockRejectedValueOnce(boom);
    await expect(legacyPush.detailed(subs, { title: 'T', body: 'B' } as any)).rejects.toBe(boom);
    const boom2 = new Error('localized failed');
    sendPushLocalized.mockRejectedValueOnce(boom2);
    await expect(legacyPush.localized(subs, vi.fn() as any)).rejects.toBe(boom2);
    const boom3 = new Error('insert failed');
    persistNotifications.mockRejectedValueOnce(boom3);
    await expect(legacyPush.persist([] as any)).rejects.toBe(boom3);
  });

  it('resolves lib/push at call time, so a spy set after import still sees the call', async () => {
    const spy = vi.spyOn(push, 'sendPushDetailed').mockResolvedValue({ sent: 7, byAthlete: {} } as any);
    try {
      await expect(legacyPush.detailed(subs, { title: 'T', body: 'B' } as any)).resolves.toEqual({ sent: 7, byAthlete: {} });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(sendPushDetailed).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    sendPushDetailed.mockResolvedValueOnce({ sent: 1, byAthlete: {} });
    await legacyPush.detailed(subs, { title: 'T', body: 'B' } as any);
    expect(sendPushDetailed).toHaveBeenCalledTimes(1);
  });
});

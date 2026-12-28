import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => { throw new Error('no DB in this test'); } }));

import { BROADCAST_INBOX_FEATURE, broadcastInboxOn, categoryForKind, sendNotification, type SendDeps } from '@/lib/notifications/send';
import { FEATURES } from '@/lib/features/flags';

/**
 * SC-3 (15.12 gaps): a club / group / academy broadcast also writes an inbox row per recipient (flag
 * notif_broadcast_inbox), under the push's own kind — so the inbox reads the same category as the push — and to
 * exactly the members the push was addressed to. The push call itself is unchanged. Transports injected.
 */

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

function fakes(over: Partial<SendDeps> = {}) {
  const calls = {
    pushed: [] as Array<{ subs: unknown[]; payload: Record<string, unknown> }>,
    rows: [] as Array<{ rows: Array<Record<string, unknown>>; byAthlete?: Record<string, number> }>,
    notifyAthlete: 0,
  };
  const deps: Partial<SendDeps> = {
    // Two devices for A (one counted twice by the transport), one for B.
    resolveAudience: vi.fn(async () => [{ athlete_id: A, id: 's1' }, { athlete_id: A, id: 's2' }, { athlete_id: B, id: 's3' }] as never),
    sendPushLocalized: vi.fn(async (subs: Array<{ athlete_id: string }>, build: (l: 'he' | 'en') => Record<string, unknown>) => {
      calls.pushed.push({ subs, payload: build('he') });
      return { sent: 3, byAthlete: { [A]: 2, [B]: 0 } };
    }) as never,
    persistNotifications: vi.fn(async (rows, byAthlete) => { calls.rows.push({ rows: rows as never, byAthlete }); }) as never,
    localesForAthletes: vi.fn(async () => new Map([[A, 'en' as const]])) as never,
    notifyAthlete: vi.fn(async () => { calls.notifyAthlete++; return { subscriptions: 0, delivered: 0 }; }) as never,
    broadcastInboxOn: vi.fn(async () => true),
    ...over,
  };
  return { deps, calls };
}

const copy = (l: 'he' | 'en') => (l === 'en' ? { title: 'New perk', body: 'Open it' } : { title: 'הטבה חדשה', body: 'לפתיחה' });

describe('SC-3: broadcast inbox rows', () => {
  it('the flag is server-side and default off', () => {
    expect(BROADCAST_INBOX_FEATURE).toBe('notif_broadcast_inbox');
    expect(FEATURES.notif_broadcast_inbox.defaultEnabled).toBe(false);
  });

  it('flag off: push-only, exactly as before (no inbox write at all)', async () => {
    const { deps, calls } = fakes({ broadcastInboxOn: vi.fn(async () => false) });
    const r = await sendNotification('perk_new', { audience: 'all' }, { copy, url: '/perks' }, deps);
    expect(calls.pushed).toHaveLength(1);
    expect(calls.rows).toEqual([]);
    expect(r).toMatchObject({ mode: 'broadcast', recipients: 2, sent: 3 });
  });

  it('flag on: one row per recipient (not per device), in their language, with the real per-athlete counts', async () => {
    const { deps, calls } = fakes();
    await sendNotification('perk_new', { audience: 'all' }, { copy, url: '/perks' }, deps);
    expect(calls.rows).toHaveLength(1);
    expect(calls.rows[0].rows).toEqual([
      { athleteId: A, kind: 'perk_new', actorAthleteId: null, title: 'New perk', body: 'Open it', url: '/perks' },
      { athleteId: B, kind: 'perk_new', actorAthleteId: null, title: 'הטבה חדשה', body: 'לפתיחה', url: '/perks' },
    ]);
    expect(calls.rows[0].byAthlete).toEqual({ [A]: 2, [B]: 0 });
  });

  it('the row kind is the push kind, so the inbox category equals the push category', async () => {
    for (const kind of ['cheer', 'club_story', 'perk_new', 'photos_import']) {
      const { deps, calls } = fakes();
      await sendNotification(kind, { audience: 'all' }, { title: 't', body: 'b', url: '/x' }, deps);
      const push = calls.pushed[0].payload;
      expect(push.category).toBe(categoryForKind(kind));
      expect(calls.rows[0].rows.every((r) => r.kind === kind && categoryForKind(String(r.kind)) === push.category)).toBe(true);
    }
  });

  it('no widening: rows only for the resolved audience; a group broadcast stays the group', async () => {
    const resolve = vi.fn(async () => [{ athlete_id: B, id: 's3' }] as never);
    const { deps, calls } = fakes({ resolveAudience: resolve });
    await sendNotification('club_story', { audience: 'group', id: 'g2' }, { title: 't', body: 'b', url: '/feed' }, deps);
    expect(resolve).toHaveBeenCalledWith('group', 'g2', { someWillDo: true });
    expect(calls.rows[0].rows.map((r) => r.athleteId)).toEqual([B]);
    expect(calls.notifyAthlete).toBe(0);
  });

  it('nothing else changes: the push is the same call with the same payload, flag on or off', async () => {
    const on = fakes();
    const off = fakes({ broadcastInboxOn: vi.fn(async () => false) });
    const payload = { title: 't', body: 'b', url: '/x', tag: 'cheer-1', actorAthleteId: A };
    await sendNotification('cheer', { audience: 'all' }, payload, on.deps);
    await sendNotification('cheer', { audience: 'all' }, payload, off.deps);
    expect(on.calls.pushed).toEqual(off.calls.pushed);
    expect(on.calls.rows[0].rows.every((r) => r.actorAthleteId === A)).toBe(true);
  });

  it('pushOnly still means no row; an empty audience writes nothing', async () => {
    const a = fakes();
    await sendNotification('perk_new', { audience: 'all' }, { title: 't', body: 'b', url: '/x', pushOnly: true }, a.deps);
    expect(a.calls.rows).toEqual([]);
    const b = fakes({ resolveAudience: vi.fn(async () => [] as never) });
    await sendNotification('perk_new', { audience: 'all' }, { title: 't', body: 'b', url: '/x' }, b.deps);
    expect(b.calls.rows).toEqual([]);
  });

  it('a failing inbox write never fails the send', async () => {
    const { deps } = fakes({ persistNotifications: vi.fn(async () => { throw new Error('boom'); }) as never });
    await expect(sendNotification('perk_new', { audience: 'all' }, { title: 't', body: 'b', url: '/x' }, deps)).resolves.toMatchObject({ mode: 'broadcast', sent: 3 });
  });

  it('the live flag read fails closed (no DB → off)', async () => {
    await expect(broadcastInboxOn()).resolves.toBe(false);
  });
});

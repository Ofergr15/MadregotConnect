import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => { throw new Error('no DB in this test'); } }));

import {
  categoryForKind,
  isRoutedKind,
  planMemberSend,
  pushDecision,
  sendNotification,
  type SendDeps,
} from '@/lib/notifications/send';
import { dedupKey, dedupWindowFor, DEFAULT_DEDUP_WINDOW_MS } from '@/lib/notifications/dedup';

/**
 * lib/notifications/send.ts — one test block per rule (d0112). Transports are injected, so this pins the
 * decisions, not Supabase.
 */

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

function fakes(over: Partial<SendDeps> = {}) {
  const calls = {
    notifyAthlete: [] as Array<Record<string, unknown>>,
    notifyStaff: [] as Array<Record<string, unknown>>,
    broadcast: [] as Array<{ audience: string; id: string | null }>,
    pushed: [] as Array<Record<string, unknown>>,
    dedupRead: [] as Array<{ keys: string[]; since: string }>,
  };
  const deps: Partial<SendDeps> = {
    notifyAthlete: vi.fn(async (o) => { calls.notifyAthlete.push(o as never); return { subscriptions: 1, delivered: 1 }; }) as never,
    notifyStaff: vi.fn(async (o) => { calls.notifyStaff.push(o as never); return { recipients: 2, sent: 2 }; }) as never,
    resolveAudience: vi.fn(async (t: string, id: string | null) => { calls.broadcast.push({ audience: t, id }); return [{ athlete_id: A }, { athlete_id: B }] as never; }),
    subscriptionsForAthletes: vi.fn(async (ids: string[]) => ids.map((id) => ({ athlete_id: id })) as never),
    sendPushLocalized: vi.fn(async (subs: Array<{ athlete_id: string }>, build: (l: 'he') => Record<string, unknown>) => {
      calls.pushed.push(build('he'));
      return { sent: subs.length, byAthlete: Object.fromEntries(subs.map((s) => [s.athlete_id, 1])) };
    }) as never,
    suppressedForTestActor: vi.fn(async () => false),
    recipientsForKind: vi.fn(async () => null),
    alreadySentKeys: vi.fn(async (keys: string[], since: string) => { calls.dedupRead.push({ keys, since }); return new Set<string>(); }),
    now: () => Date.parse('2026-12-01T10:00:00Z'),
    ...over,
  };
  return { deps, calls };
}

describe('rule 1 — the category comes from the kind, never the caller', () => {
  it('maps known kinds and leaves uncategorised kinds always-on', () => {
    expect(categoryForKind('workout_share')).toBe('sharing');
    expect(categoryForKind('workout_share_response')).toBe('sharing');
    expect(categoryForKind('cheer')).toBe('teammates');
    expect(categoryForKind('approval')).toBeUndefined();
  });

  it('a broadcast push carries the kind and its category', async () => {
    const { deps, calls } = fakes();
    await sendNotification('club_story', { audience: 'all' }, { title: 't', body: 'b', url: '/feed', tag: 'x' }, deps);
    expect(calls.pushed[0]).toMatchObject({ kind: 'club_story', category: 'news', url: '/feed', tag: 'x', title: 't', body: 'b' });
  });

  it('a member send passes the kind\'s category to notifyAthlete', async () => {
    const { deps, calls } = fakes();
    await sendNotification('workout_share', [A], { title: 't', body: 'b', url: '/x' }, deps);
    expect(calls.notifyAthlete[0]).toMatchObject({ athleteId: A, kind: 'workout_share', category: 'sharing' });
  });
});

describe('rule 2 — per-member preferences (same rule as the transport)', () => {
  const now = Date.parse('2026-12-01T10:00:00Z'); // 12:00 Israel — outside the default quiet window
  it('a muted category reads muted', () => {
    expect(pushDecision('workout_share', { id: A, role: 'runner', notification_prefs: { sharing: false } }, now)).toBe('muted');
  });
  it('an untouched category is the reader\'s baseline (on for a member)', () => {
    expect(pushDecision('workout_share', { id: A, role: 'runner', notification_prefs: {} }, now)).toBe('send');
  });
  it('staff start social-quiet (teammates), the club account hears only management', () => {
    expect(pushDecision('cheer', { id: A, role: 'coach', notification_prefs: null }, now)).toBe('muted');
    expect(pushDecision('workout_share', { id: A, role: 'admin', notification_prefs: null }, now)).toBe('muted');
  });
  it('switching a group off mutes its kinds (categories.ts → prefs)', () => {
    expect(pushDecision('workout_share', { id: A, notification_prefs: { sharing: false, teammates: true } }, now)).toBe('muted');
    expect(pushDecision('cheer', { id: A, notification_prefs: { sharing: false, teammates: true } }, now)).toBe('send');
  });
});

describe('rule 3 — quiet hours (same rule as the transport)', () => {
  const night = Date.parse('2026-12-01T21:30:00Z'); // 23:30 Israel
  it('inside the window a social push is dropped (the inbox row is still written)', () => {
    expect(pushDecision('workout_share', { id: A, notification_prefs: {} }, night)).toBe('quiet');
  });
  it('a coach message breaks through, a pain alert is deferred', () => {
    expect(pushDecision('coach_message', { id: A, notification_prefs: {} }, night)).toBe('send');
    expect(pushDecision('pain_report', { id: A, role: 'admin', notification_prefs: {} }, night)).toBe('defer');
  });
  it('quiet hours switched off → sent', () => {
    expect(pushDecision('workout_share', { id: A, notification_prefs: { quietHours: { enabled: false, from: '22:00', to: '07:00' } } }, night)).toBe('send');
  });
});

describe('rule 4 — no double push per (kind, object, recipient) inside the window', () => {
  it('builds the key and the per-kind window', () => {
    expect(dedupKey('workout_share', 's1', A)).toBe(`workout_share:s1:${A}`);
    expect(dedupKey('workout_share', '', A)).toBeNull();
    expect(dedupKey('workout_share', null, A)).toBeNull();
    expect(dedupWindowFor('workout_share')).toBe(24 * 60 * 60 * 1000);
    expect(dedupWindowFor('like')).toBe(DEFAULT_DEDUP_WINDOW_MS);
    expect(dedupWindowFor('like', 5000)).toBe(5000);
  });

  it('planMemberSend drops a recipient whose key is already sent, and duplicates in the list', () => {
    const plan = planMemberSend({ kind: 'workout_share', recipients: [A, B, A, ''], objectId: 's1', routed: null, alreadySent: new Set([`workout_share:s1:${A}`]) });
    expect(plan.send.map((p) => p.id)).toEqual([B]);
    expect(plan.send[0].key).toBe(`workout_share:s1:${B}`);
    expect(plan.deduped).toEqual([A]);
  });

  it('sendNotification reads the keys inside the window and skips the sent ones', async () => {
    const { deps, calls } = fakes({ alreadySentKeys: vi.fn(async () => new Set([`workout_share:s1:${A}`])) });
    const r = await sendNotification('workout_share', [A, B], { title: 't', body: 'b', url: '/x', objectId: 's1' }, deps);
    expect(r).toMatchObject({ mode: 'members', recipients: 1, deduped: 1 });
    expect(calls.notifyAthlete.map((c) => c.athleteId)).toEqual([B]);
    expect(calls.notifyAthlete[0]).toMatchObject({ objectId: 's1', dedupKey: `workout_share:s1:${B}` });
  });

  it('the window starts now − the kind\'s window', async () => {
    const { deps, calls } = fakes();
    await sendNotification('workout_share', [A], { title: 't', body: 'b', url: '/x', objectId: 's1' }, deps);
    expect(calls.dedupRead[0].since).toBe('2026-11-30T10:00:00.000Z');
  });

  it('without an objectId nothing is read and nothing is keyed (every existing sender)', async () => {
    const { deps, calls } = fakes();
    await sendNotification('like', [A], { title: 't', body: 'b', url: '/x' }, deps);
    expect(calls.dedupRead).toEqual([]);
    expect(calls.notifyAthlete[0]).toMatchObject({ objectId: null, dedupKey: null });
  });

  it('a push-only or broadcast send with an object says its dedup is unrecorded', async () => {
    const { deps } = fakes();
    expect((await sendNotification('photos_tagged', [A], { pushOnly: true, title: 't', body: 'b', url: '/x', objectId: 'o' }, deps)).dedupUnrecorded).toBe(true);
    expect((await sendNotification('cheer', { audience: 'all' }, { title: 't', body: 'b', url: '/x', objectId: 'o' }, deps)).dedupUnrecorded).toBe(true);
  });
});

describe('rule 5 — management kinds go through notification_routing', () => {
  it('knows the routed kinds', () => {
    expect(isRoutedKind('problem_report')).toBe(true);
    expect(isRoutedKind('workout_share')).toBe(false);
  });

  it('{ routed: true } hands the kind to notifyStaff with the kind\'s category and the dedup key', async () => {
    const { deps, calls } = fakes();
    const r = await sendNotification('problem_report', { routed: true, extraRecipientIds: [C] }, { title: 't', body: 'b', url: '/dashboard/feedback', objectId: 'f1' }, deps);
    expect(r).toMatchObject({ mode: 'routed', recipients: 2, sent: 2 });
    expect(calls.notifyStaff[0]).toMatchObject({ kind: 'problem_report', category: 'management', tag: 'problem_report', extraRecipientIds: [C], objectId: 'f1' });
  });

  it('an explicit list for a routed kind is NARROWED to the routed people, never widened', async () => {
    const { deps, calls } = fakes({ recipientsForKind: vi.fn(async () => [A, C]) });
    const r = await sendNotification('pain_report', [A, B], { title: 't', body: 'b', url: '/coach/pain' }, deps);
    expect(calls.notifyAthlete.map((c) => c.athleteId)).toEqual([A]);
    expect(r.notRouted).toBe(1);
  });

  it('no routing rows (null) → the explicit list stands', async () => {
    const { deps, calls } = fakes({ recipientsForKind: vi.fn(async () => null) });
    await sendNotification('pain_report', [A, B], { title: 't', body: 'b', url: '/coach/pain' }, deps);
    expect(calls.notifyAthlete.map((c) => c.athleteId)).toEqual([A, B]);
  });

  it('a non-routed kind never asks the routing table', async () => {
    const read = vi.fn(async () => [A]);
    const { deps } = fakes({ recipientsForKind: read });
    await sendNotification('workout_share', [B], { title: 't', body: 'b', url: '/x' }, deps);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('delivery shapes', () => {
  it('broadcast resolves the audience and is push-only', async () => {
    const { deps, calls } = fakes();
    const r = await sendNotification('perk_new', { audience: 'group', id: 'g2' }, { copy: () => ({ title: 'T', body: 'B' }), url: '/b' }, deps);
    expect(calls.broadcast).toEqual([{ audience: 'group', id: 'g2' }]);
    expect(calls.notifyAthlete).toEqual([]);
    expect(r).toMatchObject({ mode: 'broadcast', recipients: 2, sent: 2 });
  });

  it('push-only member send skips a QA test actor\'s other recipients', async () => {
    const { deps, calls } = fakes({ suppressedForTestActor: vi.fn(async (_a, id) => id === B) });
    const r = await sendNotification('workout_share', [A, B], { pushOnly: true, actorAthleteId: C, title: 't', body: 'b', url: '/x' }, deps);
    expect(r.recipients).toBe(1);
    expect(calls.notifyAthlete).toEqual([]);
  });

  it('never throws: a failing transport is a zero result', async () => {
    const { deps } = fakes({ notifyAthlete: vi.fn(async () => { throw new Error('boom'); }) as never });
    await expect(sendNotification('workout_share', [A], { title: 't', body: 'b', url: '/x' }, deps)).resolves.toMatchObject({ mode: 'members' });
  });

  it('copy builders get the recipient language through notifyAthlete', async () => {
    const { deps, calls } = fakes();
    await sendNotification('workout_share', [A], { copy: (l) => ({ title: l, body: l }), url: '/x' }, deps);
    const copy = calls.notifyAthlete[0].copy as (l: string) => { title: string };
    expect(copy('en').title).toBe('en');
  });
});

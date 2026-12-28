import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/** The number on the app icon leaves out an old shoe alert while the shoes are hidden for that person, as the site's lists do (app 46.25 still lists it). */
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
const { computeUnreadCounts, unreadCountForAthlete } = await import('@/lib/push');

const [A, B, C] = [uid(), uid(), uid()];
const athlete = (id: string, over: Record<string, unknown> = {}) => ({
  id, group_id: null, role: 'runner', extra_roles: null, is_academy: false, notification_prefs: null,
  last_seen_at: '2026-12-01T00:00:00Z', notifications_seen_at: '2026-12-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z', ...over,
});
const sent = (kind: string, to: string) => db.tables.scheduled_notifications.push({
  id: uid(), kind, url: '/x', audience_type: 'athlete', audience_id: to, status: 'sent', last_sent_at: '2026-12-20T00:00:00Z',
});
const row = (scope_type: string, scope_id: string, enabled: boolean) => db.tables.feature_enablements.push({
  feature: 'native_shoes_hidden', scope_type, scope_id, enabled, set_by: null, set_at: null,
});
const reads = (table: string) => db.log.filter((l) => l.table === table).length;
const setUp = (withSwitches = true) => {
  const athletes = Object.keys(athlete(A));
  const scheduled_notifications = ['id', 'kind', 'url', 'audience_type', 'audience_id', 'status', 'last_sent_at', 'created_by', 'actor_athlete_id'];
  const feature_enablements = ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'];
  db = createMemoryDb({ schema: withSwitches ? { athletes, scheduled_notifications, feature_enablements } : { athletes, scheduled_notifications } });
  db.tables.athletes.push(athlete(A), athlete(B), athlete(C, { extra_roles: ['coach'] }));
};
beforeEach(() => setUp());

describe('one person (the number the app asks for)', () => {
  it('hidden, which is the default: the shoe alert is not counted, the rest is', async () => {
    sent('shoe_limit', A); sent('coach_reply', A);
    expect(await unreadCountForAthlete(A)).toBe(1);
  });

  it('the shoes are back for this person: counted', async () => {
    sent('shoe_limit', A); row('club', '*', true); row('athlete', A, false);
    expect(await unreadCountForAthlete(A)).toBe(1);
  });

  it('the switch was not read: the count stays as it was', async () => {
    setUp(false);
    sent('shoe_limit', A);
    expect(await unreadCountForAthlete(A)).toBe(1);
  });

  it('no shoe alert: the switch is not read at all', async () => {
    sent('coach_reply', A);
    expect(await unreadCountForAthlete(A)).toBe(1);
    expect(reads('feature_enablements')).toBe(0);
  });
});

describe('a push to many (+1 is the push itself)', () => {
  it('each by their own switch, with one read for all of them', async () => {
    for (const id of [A, B, C]) sent('shoe_limit', id);
    row('athlete', B, false);
    expect(await computeUnreadCounts([A, B, C])).toEqual({ [A]: 1, [B]: 2, [C]: 1 });
    expect(reads('feature_enablements')).toBe(1);
    expect(reads('athletes')).toBe(2); // as before: the rows and the settings
  });

  it('a row by role reaches a second role too, with one more read for all', async () => {
    for (const id of [A, B, C]) sent('shoe_limit', id);
    row('role', 'coach', false);
    expect(await computeUnreadCounts([A, B, C])).toEqual({ [A]: 1, [B]: 1, [C]: 2 });
    expect(reads('athletes')).toBe(3);
  });

  it('nobody has a shoe alert: the switch is not read', async () => {
    sent('coach_reply', A);
    expect(await computeUnreadCounts([A, B])).toEqual({ [A]: 2, [B]: 1 });
    expect(reads('feature_enablements')).toBe(0);
  });

  it('the switch was not read: every count stays as it was', async () => {
    setUp(false);
    sent('shoe_limit', A);
    expect(await computeUnreadCounts([A])).toEqual({ [A]: 2 });
  });
});

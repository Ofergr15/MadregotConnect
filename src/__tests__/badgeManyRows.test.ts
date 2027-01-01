import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/** The number on the app icon when more notifications were sent than one answer of the database holds (1000): Sentry MADREGOT-WEB-S. */
const CAP = 1000;
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
const { computeUnreadCounts, unreadCountForAthlete } = await import('@/lib/push');

const [A, B] = [uid(), uid()];
const athlete = (id: string) => ({
  id, group_id: null, role: 'runner', extra_roles: null, is_academy: false, notification_prefs: null,
  last_seen_at: '2026-12-01T00:00:00Z', notifications_seen_at: '2026-12-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z',
});
const send = (to: string, times: number) => {
  for (let i = 0; i < times; i++) {
    db.tables.scheduled_notifications.push({
      id: uid(), kind: 'coach_reply', url: '/x', audience_type: 'athlete', audience_id: to, status: 'sent', last_sent_at: '2026-12-20T00:00:00Z',
    });
  }
};

beforeEach(() => {
  db = createMemoryDb({
    maxRows: CAP,
    counts: true,
    schema: {
      athletes: Object.keys(athlete(A)),
      scheduled_notifications: ['id', 'kind', 'url', 'audience_type', 'audience_id', 'status', 'last_sent_at', 'created_by', 'actor_athlete_id'],
    },
  });
  db.tables.athletes.push(athlete(A), athlete(B));
});

describe('more rows than one answer holds', () => {
  it('a push to many: whoever comes after the first thousand rows is counted too (+1 is the push itself)', async () => {
    send(A, 1100); send(B, 3);
    expect(await computeUnreadCounts([A, B])).toEqual({ [A]: 1101, [B]: 4 });
  });

  it('one person: all of theirs', async () => {
    send(A, 1100);
    expect(await unreadCountForAthlete(A)).toBe(1100);
  });
});

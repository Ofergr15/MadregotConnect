import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { dedupKey } from '@/lib/notifications/dedup';

/** Goal A, then B, then A again, and the server stopped before telling: the repeat tells A, once. */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let failLast = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { stillToTell } = await import('@/lib/notifications/told');
const KIND = 'academy_goal_set';
const [COACH, SECOND] = [uid(), uid()];
const heard = (who: string, content: string, at: string, about = 'T') => db.tables.scheduled_notifications.push({
  id: uid(), kind: KIND, audience_id: who, dedup_key: dedupKey(KIND, `${about}:${content}`, who), created_at: `2026-12-24T${at}:00Z`,
});
const ask = (content = 'a', byLast?: true) => stillToTell(KIND, { objectId: `T:${content}`, ...(byLast ? { byLast } : {}) }, [COACH, SECOND]);

beforeEach(() => {
  failLast = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, unique: { scheduled_notifications: [['id']] }, fail: (q) => (failLast && q.table === 'scheduled_notifications' && !!q.columns?.includes('audience_id') ? { code: '57014', message: 'timeout' } : null) });
  db.tables.scheduled_notifications ??= []; db.tables.feature_enablements ??= [];
  heard(COACH, 'a', '08:00'); heard(COACH, 'b', '09:00');
  heard(SECOND, 'b', '08:00'); heard(SECOND, 'a', '09:00');
});

it('off: as before, whoever ever heard A is not told', async () => {
  expect(await ask('a', true)).toEqual([]);
});

describe('on', () => {
  beforeEach(() => { db.tables.feature_enablements.push({ feature: 'told_by_last_message', scope_type: 'club', scope_id: '*', enabled: true }); });

  it('whoever last heard of B is told of A; whoever last heard of A is not', async () => {
    expect(await ask('a', true)).toEqual([COACH]);
  });
  it('once, also from two servers', async () => {
    const both = await Promise.all([ask('a', true), ask('a', true)]);
    expect(both.flat()).toEqual([COACH]);
    expect(await ask('a', true)).toEqual([]);
  });
  it('B again after that is another change', async () => {
    await ask('a', true); heard(COACH, 'a', '10:00');
    expect(await ask('b', true)).toEqual([COACH, SECOND]);
  });
  it('whoever never heard is told as before, and a message about something else says nothing', async () => {
    db.tables.scheduled_notifications.length = 0;
    heard(COACH, 'a', '08:00'); heard(COACH, 'z', '09:00', 'OTHER');
    expect(await ask('a', true)).toEqual([SECOND]);
  });
  it('the last message not read: as before', async () => {
    failLast = true;
    expect(await ask('a', true)).toEqual([]);
  });
  it('a sender that did not ask for it is as before', async () => {
    expect(await ask('a')).toEqual([]);
  });
});

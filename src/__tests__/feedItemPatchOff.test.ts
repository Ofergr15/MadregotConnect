import { expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb } from './helpers/memory-db';

/**
 * PATCH /api/feed/items/:id while `pack_pace_view` is off and nobody ever hid a result: the same answer, the same stored row and the same reads and
 * writes as before the pack's card. This file runs as it is on the commit before the card too (0c8b14d6b). The table of the pack's marks can't be
 * read here at all, so one look at it would show.
 */
type Row = Record<string, any>;
const ME = '00000000-0000-4000-9000-000000000001', CARD = '00000000-0000-4000-9000-000000000011', RUN = '00000000-0000-4000-9000-000000000012';
const SCHEMA = Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
const user = { athleteId: ME, groupId: null, isStaff: false, isSuperUser: false, name: 'x', athleteStatus: 'active' };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }), requireAthlete: async () => ({ ok: true, user }) }));
vi.mock('@/lib/feed/context', () => ({ loadFeedContext: async () => ({ viewerAthleteId: ME, viewerIsStaff: false, likedItemIds: new Set() }) }));
vi.mock('@/lib/feed/only-me', async (orig) => ({ ...(await orig<object>()), onlyMeOn: async () => false }));

const READ = 'select feed_items', WRITE = 'update feed_items';
it.each<[string, Row, Row, string[]]>([
  ['the whole list with a pace entry (dropped on write)', { hiddenFields: ['pace', 'calories'] }, { tag: 'x', hiddenFields: ['calories'] }, [READ, WRITE]],
  ['the whole list without pace', { hiddenFields: [] }, { tag: 'x', hiddenFields: [] }, [READ, WRITE]],
  ['a change that hides pace (dropped on write)', { hiddenChange: { hide: ['pace'] } }, { tag: 'x', hiddenFields: ['calories'] }, [READ, WRITE]],
  ['a change that shows pace', { hiddenChange: { show: ['pace'] } }, { tag: 'x', hiddenFields: ['calories'] }, [READ, WRITE]],
  ['a tag', { tag: 'y' }, { tag: 'y', hiddenFields: ['calories'] }, [READ, WRITE]],
  ['the words', { body: 'new' }, { tag: 'x', hiddenFields: ['calories'] }, [READ, WRITE]],
])('%s: as before', async (_n, body, payload, ops) => {
  const seen: string[] = [];
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => { seen.push(`${q.op} ${q.table}`); return q.table === 'app_settings' ? { code: '57014', message: 'canceled' } : null; } });
  db.tables.feed_items.push({ id: CARD, type: 'activity', activity_id: RUN, author_athlete_id: ME, body: 'words', payload: { tag: 'x', hiddenFields: ['calories'] }, media: null, visibility: 'club', deleted_at: null, occurred_at: '2026-12-01T08:00:00Z', like_count: 0, comment_count: 0 });
  const { PATCH } = await import('@/app/api/feed/items/[id]/route');
  const res = await PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }), { params: Promise.resolve({ id: CARD }) });
  const answer = await res.json() as Row;
  expect(res.status).toBe(200);
  expect(seen).toEqual(ops);
  expect(db.tables.feed_items[0].payload).toEqual(payload);
  expect(answer.item).toMatchObject({ id: CARD, payload, visibility: 'club' });
  expect(answer.hiddenFields).toEqual(body.hiddenChange ? payload.hiddenFields : undefined);
}, 60_000);

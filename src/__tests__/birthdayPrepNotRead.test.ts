// What was prepared for a birthday could not be read. The admin gets an error, never an empty form (saving it erases the
// message, the photos and "do not show"), and a story that was switched off does not open. Synthetic people.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { israelToday } from '@/lib/utils';
import { createMemoryDb } from './helpers/memory-db';

const A = '11111111-1111-4111-8111-111111111111';
const today = israelToday();
const KEY = `birthday_year:${A}:${today}`;
let db: ReturnType<typeof createMemoryDb>;
let failTable: string | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/birthday-year/access', () => ({ requireBirthdayAdmin: async () => ({ denied: null }) }));
vi.mock('@/lib/stories/gate', async (orig) => ({ ...(await orig<object>()), readStorySettings: async () => ({ state: 'on' }) }));

const get = async () => (await import('@/app/api/admin/birthdays/route')).GET(new Request('http://x/api/admin/birthdays'));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  failTable = null;
  db = createMemoryDb({
    fail: (q) => (q.table === failTable && q.op === 'select' ? { message: 'timeout', code: '57014' } : null),
    schema: { app_settings: ['key', 'value', 'updated_at'], athletes: ['id', 'coach_id', 'name', 'avatar_url', 'birth_date', 'gender', 'status'] },
  });
  db.tables.athletes.push({ id: A, coach_id: COACH_ID, name: 'Dana', avatar_url: null, gender: null, status: 'active', birth_date: `1990-${today.slice(5) === '02-29' ? '02-28' : today.slice(5)}` });
});

describe('birthday preparation', () => {
  it.each(['app_settings', 'athletes'])('%s not read: an error, with no rows to edit', async (table) => {
    db.tables.app_settings.push({ key: KEY, value: JSON.stringify({ message: 'mazal tov', published: false }), updated_at: null });
    failTable = table;
    const res = await get();
    expect(res.status).toBe(503);
    expect(await res.json()).not.toHaveProperty('rows');
  });
  it('read: what was prepared; nothing prepared yet is an empty form as before', async () => {
    expect((await (await get()).json()).rows).toEqual([expect.objectContaining({ athleteId: A, config: {} })]);
    db.tables.app_settings.push({ key: KEY, value: JSON.stringify({ message: 'mazal tov', published: false }), updated_at: null });
    expect((await (await get()).json()).rows[0].config).toEqual({ message: 'mazal tov', published: false });
  });
  it('the reader itself throws, so a story switched off is not taken for one that is on', async () => {
    const { readConfig } = await import('@/lib/birthday-year/server');
    failTable = 'app_settings';
    await expect(readConfig(db.client as never, A, today)).rejects.toMatchObject({ code: '57014' });
  });
});

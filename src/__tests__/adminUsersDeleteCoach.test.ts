// DELETE /api/admin/users: a person with a `coaches` row is refused, because athletes.coach_id cascades (hotfix 22.12).
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Result = { data: unknown; error: unknown };
let athlete: { email: string; role: string } | null;
let coach: Result;
let deleted: string[];

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({ single: async () => ({ data: athlete, error: null }), maybeSingle: async () => coach }),
      }),
      delete: () => ({
        eq: async () => {
          deleted.push(table);
          return { error: null };
        },
      }),
    }),
  }),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { isStaff: true, isSuperUser: false } }),
}));

const { DELETE } = await import('@/app/api/admin/users/route');
const del = () => DELETE(new Request('http://x/api/admin/users?id=a1', { method: 'DELETE' }));

beforeEach(() => {
  athlete = { email: 'person@example.test', role: 'runner' };
  coach = { data: null, error: null };
  deleted = [];
});

describe('DELETE /api/admin/users and the coach cascade', () => {
  it('refuses a person with a coach row and removes nothing', async () => {
    coach = { data: { id: 'c1' }, error: null };
    expect((await del()).status).toBe(409);
    expect(deleted).toEqual([]);
  });
  it('removes nothing when the coach lookup fails', async () => {
    coach = { data: null, error: { message: 'down' } };
    expect((await del()).status).toBe(500);
    expect(deleted).toEqual([]);
  });
  it('still deletes an ordinary member, and never a coach row', async () => {
    expect((await del()).status).toBe(200);
    expect(deleted).toEqual(['athlete_activities', 'workout_deliveries', 'athletes']);
  });
  it('still refuses an admin', async () => {
    athlete = { email: 'admin@example.test', role: 'admin' };
    expect((await del()).status).toBe(403);
    expect(deleted).toEqual([]);
  });
});

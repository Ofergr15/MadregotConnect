// Who has the "אינסטגרם" switch could not be read. The roles list is an error, not "off for everybody": the app sends
// the whole set with every save, so the next change of a role would switch it off. Synthetic people; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const K = '11111111-1111-4111-8111-111111111111';
let db: ReturnType<typeof createMemoryDb>;
let failWith: { code: string; message: string } | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { email: 'boss@x', isSuperUser: true, canApprove: true, isStaff: true, athleteId: 'boss', role: 'admin', roles: ['admin'] } }),
}));
const list = async () => (await import('@/app/api/admin/roles/route')).GET(new Request('http://x/api/admin/roles'));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  failWith = null;
  db = createMemoryDb({
    fail: (q) => (failWith && q.table === 'athletes' && q.filters.includes('is_story_editor=eq.true') ? failWith : null),
    schema: {
      app_settings: ['key', 'value', 'updated_at'], notification_deliveries: ['athlete_id', 'kind', 'created_at', 'tag', 'status'],
      athletes: ['id', 'coach_id', 'name', 'email', 'avatar_url', 'status', 'role', 'extra_roles', 'is_academy', 'is_core_runner', 'is_story_editor', 'is_super_user'],
    },
  });
  db.tables.athletes.push(
    { id: K, coach_id: COACH_ID, name: 'Dana', email: 'k@x', status: 'active', role: 'runner', extra_roles: [], is_story_editor: true, is_super_user: false },
    { id: 'boss', coach_id: COACH_ID, name: 'Boss', email: 'boss@x', status: 'active', role: 'admin', extra_roles: [], is_story_editor: false, is_super_user: true },
  );
});

describe('the Instagram switch on the roles screen', () => {
  it('read: on for who has it', async () => {
    const body = await (await list()).json();
    expect(body.storyMigrated).toBe(true);
    expect(body.people.find((p: { id: string }) => p.id === K).storyEditor).toBe(true);
  });
  it('not read: the list is an error, with nobody in it', async () => {
    failWith = { code: '57014', message: 'timeout' };
    const res = await list();
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty('people');
  });
  it.each(['42703', 'PGRST204'])('the column is not there yet (%s): the list opens without the switch, as before', async (code) => {
    failWith = { code, message: 'column is_story_editor does not exist' };
    const res = await list();
    expect(res.status).toBe(200);
    expect((await res.json()).storyMigrated).toBe(false);
  });
  it('the quality morning still reaches the super users when the editors were not read', async () => {
    const { qualitySessionRecipientIds } = await import('@/lib/quality-session/access');
    expect((await qualitySessionRecipientIds(db.client as never, 'boss@x')).sort()).toEqual([K, 'boss'].sort());
    failWith = { code: '57014', message: 'timeout' };
    expect(await qualitySessionRecipientIds(db.client as never, 'boss@x')).toEqual(['boss']);
  });
});

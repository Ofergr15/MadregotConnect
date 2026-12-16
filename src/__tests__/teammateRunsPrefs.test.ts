import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import {
  isKindMuted, isPushCategoryMuted, readTeammateRuns, readTeammateRunsPatch, teammateRunAllowed, TEAMMATE_RUNS_CATEGORY,
} from '@/lib/notifications/prefs';

/**
 * "Mark a runner, get a push every time they finish" (Ofer 12.12). `teammateRuns` in
 * notification_prefs: unset = the calm default, `picked` with nobody picked (Q-014), unless `teammates`
 * was set explicitly or the reader is staff; `off` / `all` / `picked` once the member chooses.The route stores it; the send path honours it.
 */

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';

describe('teammate_runs category', () => {
  it('unset is muted only where teammates is (picked is a filter, not a mute)', () => {
    expect(isPushCategoryMuted(TEAMMATE_RUNS_CATEGORY, {})).toBe(false);
    expect(isPushCategoryMuted(TEAMMATE_RUNS_CATEGORY, { teammates: false })).toBe(true);
    expect(isPushCategoryMuted(TEAMMATE_RUNS_CATEGORY, {}, true)).toBe(true);   // staff baseline: social quiet
    expect(isKindMuted('kudos_activity', { teammates: false })).toBe(true);
    expect(isKindMuted('kudos_activity', {})).toBe(false);
  });

  it('an explicit choice splits it from likes and comments', () => {
    const p = { teammates: false, teammateRuns: { scope: 'picked', picked: [A] } };
    expect(isPushCategoryMuted(TEAMMATE_RUNS_CATEGORY, p)).toBe(false);
    expect(isPushCategoryMuted('teammates', p)).toBe(true);
    expect(isPushCategoryMuted(TEAMMATE_RUNS_CATEGORY, { teammateRuns: { scope: 'off', picked: [] } })).toBe(true);
  });

  it('picked: only the runners chosen', () => {
    const p = { teammateRuns: { scope: 'picked', picked: [A] } };
    expect(teammateRunAllowed(A, p)).toBe(true);
    expect(teammateRunAllowed(B, p)).toBe(false);
    expect(teammateRunAllowed(B, { teammateRuns: { scope: 'all', picked: [] } })).toBe(true);
    expect(teammateRunAllowed(A, { teammateRuns: { scope: 'off', picked: [A] } })).toBe(false);
    expect(teammateRunAllowed(A, { teammateRuns: { scope: 'all', picked: [] } }, false, 'admin')).toBe(false);   // club account
  });

  it('effective read for the screen', () => {
    expect(readTeammateRuns({ teammates: false })).toEqual({ scope: 'off', picked: [] });
    expect(readTeammateRuns({ teammateRuns: { scope: 'nope' } })).toEqual({ scope: 'picked', picked: [] });
  });

  it('Q-014: a member who never chose gets picked runners only, nobody yet', () => {
    for (const p of [null, undefined, {}, { language: 'he', workouts: true, coach: false }]) {
      expect(readTeammateRuns(p)).toEqual({ scope: 'picked', picked: [] });
      expect(teammateRunAllowed(A, p)).toBe(false);
    }
    // The rest of the social channel keeps its default.
    expect(isKindMuted('like', {})).toBe(false);
    expect(isKindMuted('comment', {})).toBe(false);
  });

  it('Q-014: an explicit choice always beats the default', () => {
    expect(readTeammateRuns({ teammates: true })).toEqual({ scope: 'all', picked: [] });
    expect(readTeammateRuns({ teammates: true }, true, 'coach')).toEqual({ scope: 'all', picked: [] });
    expect(teammateRunAllowed(A, { teammates: true })).toBe(true);
    expect(teammateRunAllowed(A, { teammates: false })).toBe(false);
    expect(readTeammateRuns({ teammateRuns: { scope: 'all', picked: [] } })).toEqual({ scope: 'all', picked: [] });
    expect(readTeammateRuns({ teammates: true, teammateRuns: { scope: 'picked', picked: [A] } })).toEqual({ scope: 'picked', picked: [A] });
    // Staff who never chose stay off, as before.
    expect(readTeammateRuns({}, true, 'coach')).toEqual({ scope: 'off', picked: [] });
  });

  it('Q-014: a caller cannot mutate the shared default', () => {
    readTeammateRuns({}).picked.push(A);
    expect(readTeammateRuns({}).picked).toEqual([]);
  });

  it('patch validation', () => {
    expect(readTeammateRunsPatch({ scope: 'picked', picked: [A, A] })).toEqual({ scope: 'picked', picked: [A] });
    expect(readTeammateRunsPatch({ scope: 'x', picked: [] })).toBeNull();
    expect(readTeammateRunsPatch({ scope: 'all' })).toBeNull();
    expect(readTeammateRunsPatch({ scope: 'all', picked: ['<script>'] })).toBeNull();
    expect(readTeammateRunsPatch({ scope: 'all', picked: Array.from({ length: 101 }, () => A) })).toBeNull();
  });
});

const ME = uid();
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
  mayActFor: (c: { athleteId: string }, id: string) => c.athleteId === id,
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET, PATCH } = await import('@/app/api/athletes/notification-prefs/route');
const { followersWhoPickedOrAll } = await import('@/lib/push');
const get = async (id = ME) => (await GET(new Request(`http://x/api/athletes/notification-prefs?athleteId=${id}`))).json();
const patch = (body: unknown) => PATCH(new Request('http://x/api/athletes/notification-prefs', { method: 'PATCH', body: JSON.stringify(body) }));
const saved = () => db.tables.athletes.find((a) => a.id === ME)!.notification_prefs;

beforeEach(() => {
  db = createMemoryDb({ schema: { athletes: ['id', 'role', 'name', 'avatar_url', 'approved', 'is_test_account', 'notification_prefs'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'] } });
  db.tables.athletes.push(
    { id: ME, role: 'runner', name: 'Me', notification_prefs: { teammates: true, quietHours: { enabled: true, from: '22:00', to: '07:00' } } },
    { id: A, role: 'runner', name: 'Noa', avatar_url: null, approved: true },
    { id: B, role: 'runner', name: 'Test', is_test_account: true },
  );
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: ME } });
});

describe('PATCH teammateRuns', () => {
  it('stores scope + known picked runners, keeps every other key', async () => {
    const r = await patch({ athleteId: ME, teammateRuns: { scope: 'picked', picked: [A, B, ME] } });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.teammateRuns).toEqual({ scope: 'picked', picked: [A] });   // test account and self dropped
    expect(body.pickedRunners).toEqual([{ id: A, name: 'Noa', avatarUrl: null }]);
    expect(saved().quietHours).toEqual({ enabled: true, from: '22:00', to: '07:00' });
    expect(saved().teammates).toBe(true);
    const g = await get();
    expect(g.teammateRuns).toEqual({ scope: 'picked', picked: [A] });
    expect(g.pickedRunners[0].name).toBe('Noa');
  });

  it('400 on a bad body, 403 for someone else', async () => {
    expect((await patch({ athleteId: ME, teammateRuns: { scope: 'bad', picked: [] } })).status).toBe(400);
    expect((await patch({ athleteId: A, teammateRuns: { scope: 'all', picked: [] } })).status).toBe(403);
  });
});

describe('GET default (Q-014)', () => {
  it('an untouched member sees picked/empty, and reading writes nothing', async () => {
    db.tables.athletes.find((a) => a.id === ME)!.notification_prefs = null;
    const g = await get();
    expect(g.teammateRuns).toEqual({ scope: 'picked', picked: [] });
    expect(g.pickedRunners).toEqual([]);
    expect(saved()).toBeNull();
  });
});

describe('send filter', () => {
  it('drops a picked-scope follower who did not pick this runner, the default included; keeps the rest', async () => {
    const F1 = uid(), F2 = uid(), F3 = uid(), F4 = uid(), F5 = uid(), F6 = uid(), F7 = uid();
    db.tables.athletes.push(
      { id: F1, notification_prefs: { teammateRuns: { scope: 'picked', picked: [A] } } },
      { id: F2, notification_prefs: { teammateRuns: { scope: 'picked', picked: [] } } },
      { id: F3, role: 'runner', notification_prefs: null }, // never chose: the calm default
      { id: F4, role: 'runner', notification_prefs: { teammates: true } }, // explicitly on
      { id: F5, role: 'runner', notification_prefs: { teammateRuns: { scope: 'all', picked: [] } } },
      { id: F6, role: 'runner', notification_prefs: { teammates: false } }, // off: row kept, the category filter stops the push
      { id: F7, role: 'coach', notification_prefs: null }, // staff baseline: same
    );
    expect(await followersWhoPickedOrAll(db.client as never, [F1, F2, F3, F4, F5, F6, F7], A)).toEqual([F1, F4, F5, F6, F7]);
  });
});

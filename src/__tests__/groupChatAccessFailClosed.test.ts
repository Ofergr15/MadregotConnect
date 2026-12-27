import { describe, expect, it, vi } from 'vitest';

/**
 * Q-097 step 3: the "left" check is a READ gate, so a failed settings read must deny (fail
 * closed) with the normal 403 shape and report to Sentry — not read as "nobody left".
 * An unmigrated table is not a failure: it means nobody left yet.
 */
const report = vi.fn();
vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, havePackChat: async (_db: unknown, ids: string[]) => new Set(ids), withPackChat: async (_db: unknown, roster: unknown) => roster })); // on for everybody; packChatDoors.test.ts holds the switch
vi.mock('@/lib/sentry/report-route-error', () => ({ reportRouteError: (...a: unknown[]) => report(...a) }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null }) }));
vi.mock('@/lib/group-chat/server', () => ({ groupChatMembers: async () => ({ ids: ['me', 'other'], complete: true }) }));

import { chatAccess, decideChatAccess, denialBody } from '@/lib/group-chat/access';

/** A db whose group_chat_mutes select answers with `result`. */
function dbAnswering(result: { data: unknown; error: unknown } | 'throw') {
  const q: any = {
    select: () => q, eq: () => q, in: () => q,
    then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
      result === 'throw' ? Promise.reject(new Error('boom')).then(ok, bad) : Promise.resolve(result).then(ok, bad),
  };
  return { from: () => q } as any;
}
const caller = { athleteId: 'me', isStaff: false, isSuperUser: false } as any;

describe('chatAccess fails closed on a settings read failure', () => {
  it('denies 403 forbidden and reports to Sentry when the read errors', async () => {
    report.mockClear();
    const r = await chatAccess(dbAnswering({ data: null, error: { code: '57014', message: 'timeout' } }), caller, 'g1');
    expect(r.denied).toEqual({ status: 403, code: 'forbidden', reason: 'forbidden' });
    expect(denialBody(r.denied!)).toEqual({ error: 'forbidden', code: 'forbidden' });
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('denies when the read throws', async () => {
    const r = await chatAccess(dbAnswering('throw'), caller, 'g1');
    expect(r.denied?.status).toBe(403);
  });

  it('admits when the table is unmigrated (nobody has left yet)', async () => {
    report.mockClear();
    const r = await chatAccess(dbAnswering({ data: null, error: { code: '42P01', message: 'relation "group_chat_mutes" does not exist' } }), caller, 'g1');
    expect(r.denied).toBeNull();
    expect(report).not.toHaveBeenCalled();
  });

  it('admits on a clean read with no rows, denies `left` when the caller left', async () => {
    expect((await chatAccess(dbAnswering({ data: [], error: null }), caller, 'g1')).denied).toBeNull();
    const left = await chatAccess(dbAnswering({ data: [{ athlete_id: 'me', group_id: 'g1', left_at: '2026-12-01' }], error: null }), caller, 'g1');
    expect(left.denied).toMatchObject({ status: 403, left: true });
  });

  it('pure rule: settingsReadFailed denies even a member in scope', () => {
    expect(decideChatAccess({ groupId: 'g', callerId: 'me', roster: ['me'], scopeGroupIds: null, left: new Set(), settingsReadFailed: true }))
      .toEqual({ status: 403, code: 'forbidden', reason: 'forbidden' });
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * R10: a report on a group-chat message is its own kind, 'group_chat_message', instead of
 * riding on 'run_chat_message'. Behind group_chat_report_kind (default off): off, the generic
 * route keeps answering 400 for the new kind exactly as before.
 */

const ME = uid();
const AUTHOR = uid();

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
  requireStaffCaller: async () => ({ denied: new Response('{}', { status: 403 }), caller: null }),
}));
const notifyStaff = vi.fn(async (_o: unknown) => ({ recipients: 1, sent: 1 }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: (o: unknown) => notifyStaff(o) }));
const isFeatureEnabled = vi.fn(async (_f: string, _a: string | null) => false);
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (f: string, a: string | null) => isFeatureEnabled(f, a) }));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const report = await import('@/app/api/moderation/report/route');
const { validateReport, TARGET_TYPES, GROUP_CHAT_TARGET } = await import('@/lib/moderation/blocks');
const { FEATURES } = await import('@/lib/features/flags');

const post = (body: unknown) =>
  report.POST(new Request('http://x/api/moderation/report', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

beforeEach(() => {
  db = createMemoryDb({ schema: {
    content_reports: ['id', 'reporter_athlete_id', 'target_type', 'target_id', 'author_athlete_id', 'author_verified', 'reason', 'note', 'status', 'created_at', 'handled_at', 'handled_by'],
    feed_items: ['id', 'author_athlete_id'], feed_comments: ['id', 'athlete_id'],
  } });
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: ME, isStaff: false, isSuperUser: false, email: 'x@y', role: 'runner' } });
  isFeatureEnabled.mockReset();
  isFeatureEnabled.mockResolvedValue(false);
  notifyStaff.mockClear();
});

describe('group_chat_report_kind flag', () => {
  it('is new and default off', () => {
    expect(FEATURES.group_chat_report_kind.defaultEnabled).toBe(false);
  });
});

describe('validateReport — group_chat_message', () => {
  it('is not one of the default five kinds', () => {
    expect((TARGET_TYPES as readonly string[]).includes(GROUP_CHAT_TARGET)).toBe(false);
  });
  it('is refused unless the caller opts in', () => {
    const body = { targetType: 'group_chat_message', targetId: 'stream-m1', reason: 'spam' };
    expect(validateReport(body).ok).toBe(false);
    expect(validateReport(body, { groupChatKind: false }).ok).toBe(false);
    const v = validateReport(body, { groupChatKind: true });
    expect(v.ok && v.value.targetType).toBe('group_chat_message');
  });
  it('opting in does not widen anything else', () => {
    expect(validateReport({ targetType: 'dm', targetId: 'x', reason: 'spam' }, { groupChatKind: true }).ok).toBe(false);
    expect(validateReport({ targetType: 'run_chat_message', targetId: 'x', reason: 'spam' }, { groupChatKind: true }).ok).toBe(true);
  });
});

describe('POST /api/moderation/report — group chat kind', () => {
  it('flag off: 400 as before, nothing stored, nobody pushed', async () => {
    const res = await post({ targetType: 'group_chat_message', targetId: 'stream-m1', authorId: AUTHOR, reason: 'harassment' });
    expect(res.status).toBe(400);
    expect(db.tables.content_reports).toHaveLength(0);
    expect(notifyStaff).not.toHaveBeenCalled();
    expect(isFeatureEnabled).toHaveBeenCalledWith('group_chat_report_kind', ME);
  });

  it('flag on: stored as group_chat_message, author kept as an unverified hint, staff pushed naming the kind', async () => {
    isFeatureEnabled.mockResolvedValue(true);
    const res = await post({ targetType: 'group_chat_message', targetId: 'stream-m1', authorId: AUTHOR, reason: 'harassment' });
    expect(res.status).toBe(201);
    expect(db.tables.content_reports[0]).toMatchObject({
      reporter_athlete_id: ME, target_type: 'group_chat_message', target_id: 'stream-m1', author_athlete_id: AUTHOR, author_verified: false,
    });
    expect(notifyStaff).toHaveBeenCalledTimes(1);
    const o = notifyStaff.mock.calls[0][0] as { tag: string; copy: (l: string) => { body: string } };
    expect(o.tag).toBe('content-report-group_chat_message-stream-m1');
    expect(o.copy('en').body).toContain('group chat message');
  });

  it('flag read failure fails closed (400)', async () => {
    isFeatureEnabled.mockRejectedValue(new Error('db down'));
    const res = await post({ targetType: 'group_chat_message', targetId: 'stream-m1', reason: 'spam' });
    expect(res.status).toBe(400);
  });

  it('other kinds never read the flag', async () => {
    const res = await post({ targetType: 'run_chat_message', targetId: 'stream-m2', reason: 'spam' });
    expect(res.status).toBe(201);
    expect(isFeatureEnabled).not.toHaveBeenCalled();
    expect(db.tables.content_reports[0].target_type).toBe('run_chat_message');
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Task 223 — auto-hide after N reports from DIFFERENT members (default 3, club switch in
 * app_settings, off by default); staff pushed through the content_report routing; a staff
 * dismiss restores auto-hidden content, a staff hide stays.
 */

const AUTHOR = uid();
const R1 = uid();
const R2 = uid();
const R3 = uid();
const STAFF = uid();

const resolveVerifiedCaller = vi.fn();
const requireStaffCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
  requireStaffCaller: (r: Request) => requireStaffCaller(r),
}));
const notifyStaff = vi.fn(async (_o: { kind: string; copy: (l: 'he' | 'en') => { title: string; body: string } }) => ({ recipients: 1, sent: 1 }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: (o: never) => notifyStaff(o) }));
const deleteMessage = vi.fn(async () => ({}));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => ({ deleteMessage }) }));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const report = await import('@/app/api/moderation/report/route');
const reports = await import('@/app/api/moderation/reports/route');
const { parseAutoHideSetting, DEFAULT_AUTO_HIDE_THRESHOLD } = await import('@/lib/moderation/auto-hide');

let POST_ID: string;
let n = 0;

function seed(setting: string | null) {
  db = createMemoryDb({
    schema: {
      content_reports: ['id', 'reporter_athlete_id', 'target_type', 'target_id', 'author_athlete_id', 'author_verified', 'reason', 'note', 'status', 'created_at', 'handled_at', 'handled_by'],
      athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id', 'created_at'],
      moderation_actions: ['id', 'report_id', 'target_type', 'target_id', 'action', 'outcome', 'actor_athlete_id', 'note', 'reports_closed', 'created_at'],
      app_settings: ['key', 'value', 'updated_at'],
      feed_items: ['id', 'author_athlete_id', 'deleted_at'],
      feed_comments: ['id', 'athlete_id', 'deleted_at'],
    },
    defaults: {
      content_reports: () => ({ id: uid(), created_at: new Date(Date.UTC(2026, 10, 28, 10, 0, n++)).toISOString() }),
      moderation_actions: () => ({ id: uid(), created_at: new Date(Date.UTC(2026, 10, 28, 11, 0, n++)).toISOString() }),
    },
  });
  if (setting != null) db.tables.app_settings.push({ key: 'moderation_auto_hide', value: setting });
  POST_ID = uid();
  db.tables.feed_items.push({ id: POST_ID, author_athlete_id: AUTHOR, deleted_at: null });
}

const as = (athleteId: string, staff = false) => {
  const caller = { athleteId, isStaff: staff, isSuperUser: false, email: 'x@y', role: staff ? 'coach' : 'runner', viewingAsBy: null };
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller });
  requireStaffCaller.mockResolvedValue(staff ? { denied: null, caller } : { denied: new Response('{}', { status: 403 }), caller });
};
const post = (body: unknown) => new Request('http://x/api/moderation/report', {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
});
const fileReport = async (who: string, targetType = 'feed_item', targetId = POST_ID) => {
  as(who);
  const res = await report.POST(post({ targetType, targetId, reason: 'offensive' }));
  expect(res.status).toBe(201);
  return (await res.json()).id as string;
};
const hidden = () => db.tables.feed_items.find((r) => r.id === POST_ID)!.deleted_at != null;

beforeEach(() => { notifyStaff.mockClear(); deleteMessage.mockClear(); });

describe('the switch', () => {
  it("off unless set; 'on' = 3; a number 2–20 = that threshold; junk = off", () => {
    expect(parseAutoHideSetting(undefined)).toBeNull();
    expect(parseAutoHideSetting('off')).toBeNull();
    expect(parseAutoHideSetting('on')).toBe(DEFAULT_AUTO_HIDE_THRESHOLD);
    expect(DEFAULT_AUTO_HIDE_THRESHOLD).toBe(3);
    expect(parseAutoHideSetting('5')).toBe(5);
    expect(parseAutoHideSetting('1')).toBeNull();
    expect(parseAutoHideSetting('true')).toBeNull();
  });

  it('with no setting, three reports leave the post up', async () => {
    seed(null);
    await fileReport(R1); await fileReport(R2); await fileReport(R3);
    expect(hidden()).toBe(false);
    expect(db.tables.moderation_actions).toHaveLength(0);
  });
});

describe('auto-hide on', () => {
  beforeEach(() => seed('on'));

  it('hides on the third DIFFERENT member, not before; pushes staff once with no actor', async () => {
    await fileReport(R1);
    await fileReport(R2);
    expect(hidden()).toBe(false);
    notifyStaff.mockClear();
    await fileReport(R3);
    expect(hidden()).toBe(true);
    const autoPushes = notifyStaff.mock.calls.filter(([o]) => o.copy('en').title.includes('automatically'));
    expect(autoPushes).toHaveLength(1);
    expect(autoPushes[0][0]).toMatchObject({ kind: 'content_report', actorAthleteId: null, category: 'management' });
    // Nor is the author told, when they are staff.
    const { narrow } = autoPushes[0][0] as unknown as { narrow: (ids: string[]) => Promise<string[]> };
    expect(await narrow([AUTHOR, STAFF])).toEqual([STAFF]);
    // The copy names neither the author nor any reporter.
    expect(JSON.stringify(autoPushes[0][0].copy('he'))).not.toMatch(/R1|AUTHOR/);
    expect(db.tables.moderation_actions).toEqual([expect.objectContaining({ action: 'hide', outcome: 'auto_hidden', actor_athlete_id: null, target_id: POST_ID })]);
    // Reports stay open — staff still decide.
    expect(db.tables.content_reports.every((r) => r.status === 'open')).toBe(true);
  });

  it('the same member reporting three times counts once', async () => {
    await fileReport(R1); await fileReport(R1); await fileReport(R1);
    expect(hidden()).toBe(false);
  });

  it('a fourth report after the hide does not push again', async () => {
    await fileReport(R1); await fileReport(R2); await fileReport(R3);
    notifyStaff.mockClear();
    await fileReport(uid());
    expect(notifyStaff.mock.calls.filter(([o]) => o.copy('en').title.includes('automatically'))).toHaveLength(0);
    expect(db.tables.moderation_actions).toHaveLength(1);
  });

  it('dismissed reports do not count toward the threshold', async () => {
    await fileReport(R1); await fileReport(R2);
    for (const r of db.tables.content_reports) r.status = 'dismissed';
    await fileReport(R3);
    expect(hidden()).toBe(false);
  });

  it('chat messages are never auto-hidden (a Stream delete cannot be undone)', async () => {
    for (const r of [R1, R2, R3]) await fileReport(r, 'run_chat_message', 'msg-1');
    expect(deleteMessage).not.toHaveBeenCalled();
  });

  it('a threshold of 2 hides on the second member', async () => {
    seed('2');
    await fileReport(R1); await fileReport(R2);
    expect(hidden()).toBe(true);
  });
});

describe('staff decide afterwards', () => {
  beforeEach(() => seed('on'));
  const act = async (reportId: string, action: string) => {
    as(STAFF, true);
    const res = await reports.POST(new Request('http://x/api/moderation/reports', {
      method: 'POST', body: JSON.stringify({ reportId, action }), headers: { 'content-type': 'application/json' },
    }));
    return res.json();
  };

  it('dismiss restores auto-hidden content and closes the reports', async () => {
    const id = await fileReport(R1); await fileReport(R2); await fileReport(R3);
    expect(hidden()).toBe(true);
    const out = await act(id, 'dismiss');
    expect(out).toMatchObject({ ok: true, outcome: 'restored', reportsClosed: 3 });
    expect(hidden()).toBe(false);
  });

  it('a staff hide after the auto-hide is a decision: a later dismiss does not restore', async () => {
    const id = await fileReport(R1); await fileReport(R2); await fileReport(R3);
    await act(id, 'hide');
    const again = await fileReport(uid());
    const out = await act(again, 'dismiss');
    expect(out.outcome).toBe('dismissed');
    expect(hidden()).toBe(true);
  });

  it('dismissing a post nobody auto-hid changes nothing', async () => {
    const id = await fileReport(R1);
    const out = await act(id, 'dismiss');
    expect(out.outcome).toBe('dismissed');
    expect(hidden()).toBe(false);
  });
});

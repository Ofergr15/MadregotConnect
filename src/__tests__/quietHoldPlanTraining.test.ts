import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * SC-2 (15.12 gaps): inside a member's quiet hours, plan_ready and training_before are HELD until the window ends
 * (the pain-report mechanism: a `quiet_deferred` row that cron/notifications re-sends), not dropped — while the
 * club flag notif_quiet_hold is on. Off = dropped, exactly as before. Synthetic: no real sends (push dry run).
 */

delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
vi.mock('web-push', () => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null, sendApns: vi.fn() }));

const h = vi.hoisted(() => ({ hold: true, failed: false }));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async () => false,
  readEnablementRows: async () => ({
    failed: h.failed,
    rows: h.hold ? [{ feature: 'notif_quiet_hold', scope_type: 'club', scope_id: '*', enabled: true }] : [],
  }),
}));

type Tables = Record<string, Array<Record<string, unknown>>>;
let tables: Tables;
let inserted: Array<{ table: string; rows: Array<Record<string, unknown>> | Record<string, unknown> }>;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const chain = {
        select: () => chain, eq: () => chain, gt: () => chain, lt: () => chain, neq: () => chain, or: () => chain, in: () => chain,
        update: () => chain, delete: () => chain,
        insert: (rows: Array<Record<string, unknown>>) => { inserted.push({ table, rows }); return Promise.resolve({ data: null, error: null }); },
        maybeSingle: () => Promise.resolve({ data: (tables[table] || [])[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve({ data: tables[table] || [], error: null }).then(res, rej),
      };
      return chain;
    },
  }),
}));

const { sendPushDetailed } = await import('@/lib/push');
const { setPushDryRun } = await import('@/lib/push-dry-run');
const { quietDecision, HELD_KINDS, QUIET_HOLD_FEATURE, QUIET_DEFERRED_KIND } = await import('@/lib/notifications/quiet-hours');
const { deferredCategory, deferredStillEligible } = await import('@/lib/notifications/quiet-deferred');
const { FEATURES } = await import('@/lib/features/flags');

// A window that covers the whole day, so the test never depends on the clock.
const ALWAYS_QUIET = { quietHours: { enabled: true, from: '00:00', to: '00:00' } };
const web = (id: string, athleteId: string) => ({ id, endpoint: `https://web.push.apple.com/${id}`, p256dh: 'p', auth: 'a', athlete_id: athleteId });
const held = () => inserted.filter((w) => w.table === 'scheduled_notifications')
  .flatMap((w) => (Array.isArray(w.rows) ? w.rows : [w.rows]))
  .filter((r) => r.kind === QUIET_DEFERRED_KIND);

let sent: string[];
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.hold = true; h.failed = false;
  inserted = [];
  sent = [];
  tables = { athletes: [{ id: 'a1', role: 'runner', notification_prefs: { ...ALWAYS_QUIET, plan_ready: true } }] };
  setPushDryRun((d) => { sent.push(d.athleteId); return { ok: true }; });
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { setPushDryRun(null); warn.mockRestore(); });

describe('quietDecision (pure)', () => {
  const q = { enabled: true, from: '00:00', to: '00:00' };
  it('plan_ready / training_before: held with the hold on, dropped without it', () => {
    for (const kind of HELD_KINDS) {
      expect(quietDecision(kind, q, Date.now(), { hold: true })).toBe('defer');
      expect(quietDecision(kind, q, Date.now())).toBe('drop');
      expect(quietDecision(kind, q, Date.now(), { hold: false })).toBe('drop');
    }
  });
  it('nothing else changes: other kinds drop, pain defers, a coach message breaks through', () => {
    expect(quietDecision('like', q, Date.now(), { hold: true })).toBe('drop');
    expect(quietDecision(undefined, q, Date.now(), { hold: true })).toBe('drop');
    expect(quietDecision('pain_report', q, Date.now())).toBe('defer');
    expect(quietDecision('coach_message', q, Date.now(), { hold: true })).toBe('send');
  });
  it('the flag is default off', () => {
    expect(QUIET_HOLD_FEATURE).toBe('notif_quiet_hold');
    expect(FEATURES.notif_quiet_hold.defaultEnabled).toBe(false);
  });
});

describe('sendPushDetailed inside quiet hours', () => {
  it('plan_ready is held: not sent now, one quiet_deferred row to that member at the window end', async () => {
    const r = await sendPushDetailed([web('w1', 'a1')], { title: 'התוכנית', body: 'b', url: '/today', kind: 'plan_ready', category: 'plan_ready' });
    expect(r.sent).toBe(0);
    expect(sent).toEqual([]);
    expect(held()).toEqual([expect.objectContaining({
      kind: QUIET_DEFERRED_KIND, created_by: 'quiet:plan_ready', audience_type: 'athlete', audience_id: 'a1',
      title_he: 'התוכנית', url: '/today', status: 'scheduled', schedule_type: 'once',
    })]);
  });

  it('training_before (quietKind, APNs kind untouched) is held the same way', async () => {
    const r = await sendPushDetailed([web('w1', 'a1')], { title: 'מחר אימון', body: 'b', url: '/dashboard?rsvp=2026-12-13:2', category: 'workouts', quietKind: 'training_before' });
    expect(r.sent).toBe(0);
    expect(held()).toEqual([expect.objectContaining({ created_by: 'quiet:training_before', audience_id: 'a1', url: '/dashboard?rsvp=2026-12-13:2' })]);
  });

  it('flag off: dropped, nothing held (exactly as before)', async () => {
    h.hold = false;
    const r = await sendPushDetailed([web('w1', 'a1')], { title: 't', body: 'b', kind: 'plan_ready', category: 'plan_ready' });
    expect(r.sent).toBe(0);
    expect(held()).toEqual([]);
  });

  it('a failed flag read: dropped, nothing held (fails off)', async () => {
    h.failed = true;
    await sendPushDetailed([web('w1', 'a1')], { title: 't', body: 'b', quietKind: 'training_before', category: 'workouts' });
    expect(held()).toEqual([]);
  });

  it('another kind is still dropped with the flag on', async () => {
    await sendPushDetailed([web('w1', 'a1')], { title: 't', body: 'b', kind: 'like', category: 'teammates' });
    expect(held()).toEqual([]);
  });

  it('outside quiet hours: sent at once, nothing held', async () => {
    tables.athletes = [{ id: 'a1', role: 'runner', notification_prefs: { quietHours: { enabled: false, from: '22:00', to: '07:00' } } }];
    const r = await sendPushDetailed([web('w1', 'a1')], { title: 't', body: 'b', quietKind: 'training_before', category: 'workouts' });
    expect(r.sent).toBe(1);
    expect(held()).toEqual([]);
  });

  it('the re-send (deferred: true) is not held a second time', async () => {
    const r = await sendPushDetailed([web('w1', 'a1')], { title: 't', body: 'b', quietKind: 'training_before', category: 'workouts', deferred: true });
    expect(r.sent).toBe(1);
    expect(held()).toEqual([]);
  });
});

describe('delivery of a held row (cron/notifications)', () => {
  it('re-sent under the source category, so the member switch still governs it; pain stays management', () => {
    expect(deferredCategory({ created_by: 'quiet:plan_ready' })).toBe('plan_ready');
    expect(deferredCategory({ created_by: 'quiet:training_before' })).toBe('workouts');
    expect(deferredCategory({ created_by: 'quiet:pain_report' })).toBe('management');
    expect(deferredCategory({ created_by: null })).toBe('management');
  });
  it('eligible while the hold is on and the row names its member; off at delivery → not sent', async () => {
    const db = {} as never;
    expect(await deferredStillEligible(db, { created_by: 'quiet:plan_ready', audience_id: 'a1' })).toEqual({ ok: true });
    expect(await deferredStillEligible(db, { created_by: 'quiet:training_before', audience_id: null })).toEqual({ ok: false, reason: 'no_source_context' });
    h.hold = false;
    expect(await deferredStillEligible(db, { created_by: 'quiet:training_before', audience_id: 'a1' })).toEqual({ ok: false, reason: 'feature_off' });
  });
  it('wiring: the tick marks both reminders, the cron re-sends with deferredCategory', () => {
    const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
    expect(read('app/api/cron/tick/route.ts').match(/quietKind: 'training_before'/g)).toHaveLength(2);
    const cron = read('app/api/cron/notifications/route.ts');
    expect(cron).toMatch(/const category = deferredCategory\(n\);/);
    expect(cron.match(/category, kind: 'quiet_deferred'/g)).toHaveLength(2);
  });
});

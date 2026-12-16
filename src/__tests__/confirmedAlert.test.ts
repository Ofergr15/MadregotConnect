import { beforeEach, describe, expect, it, vi } from 'vitest';

// The watchdog behind "a management alert has to be seen": a pending check is dropped once
// any recipient's phone has reported showing a push, and otherwise an email goes to the same
// people saying the notification system has a problem. Synthetic data only.

type Row = Record<string, unknown>;
const state = {
  settings: null as string | null,
  subs: [] as Row[],
  athletes: [] as Row[],
  written: [] as string[],
};

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      if (table === 'app_settings') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.settings === null ? null : { value: state.settings } }) }) }),
          upsert: async (row: { value: string }) => { state.written.push(row.value); state.settings = row.value; return { error: null }; },
        };
      }
      if (table === 'push_subscriptions') {
        return { select: () => ({ in: (_c: string, ids: string[]) => ({ gte: async (_k: string, since: string) => ({
          data: state.subs.filter((s) => ids.includes(s.athlete_id as string) && String(s.last_success_at) >= since),
        }) }) }) };
      }
      return { select: () => ({ in: async (_c: string, ids: string[]) => ({ data: state.athletes.filter((a) => ids.includes(a.id as string)) }) }) };
    },
  }),
}));
const sendEmail = vi.fn(async (_o: { to: string[]; template: string; html: string }) => ({ ok: true }));
vi.mock('@/lib/email', () => ({ sendEmail: (o: { to: string[]; template: string; html: string }) => sendEmail(o) }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => null }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => ({ recipients: 0, sent: 0 }), staffRecipientIds: async () => [] }));

const { verifyPendingAlerts, confirmedSince, CHECK_AFTER_MS } = await import('@/lib/notifications/confirmed-alert');

const T0 = Date.parse('2026-12-01T10:00:00Z');
const pending = (over: Row = {}) => ({ tag: 'alert-a', title: 'Alert <b>', sentAt: new Date(T0).toISOString(), ids: ['a1', 'a2'], ...over });

beforeEach(() => {
  state.settings = null; state.subs = []; state.written = [];
  state.athletes = [{ id: 'a1', email: 'one@example.test' }, { id: 'a2', email: 'two@example.test' }];
  sendEmail.mockClear();
});

describe('verifyPendingAlerts', () => {
  it('does nothing and writes nothing when no check is due yet', async () => {
    state.settings = JSON.stringify([pending()]);
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS - 1)).toEqual([]);
    expect(state.written).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('drops a confirmed alert without emailing anyone', async () => {
    state.settings = JSON.stringify([pending()]);
    state.subs = [{ athlete_id: 'a2', last_success_at: new Date(T0 + 60_000).toISOString() }];
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS)).toEqual([{ tag: 'alert-a', confirmed: 1, of: 2 }]);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(JSON.parse(state.written[0])).toEqual([]);
  });

  it('emails every recipient once, escaped, when no phone showed it, then drops the check', async () => {
    state.settings = JSON.stringify([pending()]);
    state.subs = [{ athlete_id: 'a1', last_success_at: new Date(T0 - 1000).toISOString() }]; // before the send: proves nothing
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS)).toEqual([{ tag: 'alert-a', confirmed: 0, of: 2 }]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const arg = sendEmail.mock.calls[0][0];
    expect(arg.template).toBe('push_not_seen');
    expect(arg.to.sort()).toEqual(['one@example.test', 'two@example.test']);
    expect(arg.html).toContain('Alert &lt;b&gt;');
    expect(arg.html).not.toContain('Alert <b>');
    expect(JSON.parse(state.written[0])).toEqual([]);
  });

  it('keeps checks that are not due yet when it drops the due ones', async () => {
    state.settings = JSON.stringify([pending(), pending({ tag: 'alert-b', sentAt: new Date(T0 + 4 * 60_000).toISOString() })]);
    state.subs = [{ athlete_id: 'a1', last_success_at: new Date(T0 + 1000).toISOString() }];
    await verifyPendingAlerts(T0 + CHECK_AFTER_MS);
    expect(JSON.parse(state.written[0]).map((p: { tag: string }) => p.tag)).toEqual(['alert-b']);
  });

  it('treats corrupt stored JSON as nothing pending', async () => {
    state.settings = '{not json';
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS)).toEqual([]);
  });
});

describe('confirmedSince', () => {
  it('counts distinct athletes, not devices', async () => {
    state.subs = [
      { athlete_id: 'a1', last_success_at: new Date(T0 + 1000).toISOString() },
      { athlete_id: 'a1', last_success_at: new Date(T0 + 2000).toISOString() },
    ];
    expect(await confirmedSince(['a1', 'a2'], new Date(T0).toISOString())).toBe(1);
  });
});

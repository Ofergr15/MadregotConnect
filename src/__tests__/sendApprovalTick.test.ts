import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { fakeDb, newHarnessState } from './helpers/notifSenderHarness';

/** Item 142: the reminders of the tick are asked about an hour before their time, and go at it. The real route; the phones are a list. */
const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
const sent = vi.hoisted(() => ({ tags: [] as string[], words: [] as Array<{ tag: string; title: string; body: string }> }));
vi.unmock('@/lib/notifications/send-approval-switch');
vi.mock('@/lib/push', async (orig) => ({
  ...(await import('./helpers/notifSenderHarness')).pushMock(await orig(), h),
  sendPushLocalized: async (subs: unknown[], build: (l: 'he') => { tag: string; title: string; body: string }, onStart?: () => void) => { onStart?.(); sent.tags.push(build('he').tag); sent.words.push(build('he')); return { sent: subs.length, byAthlete: {} }; },
}));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/day-session/who-sees', () => ({ whoOfTheseSees: async (_db: unknown, ids: string[]) => ids }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/surveys', async (orig) => ({ ...(await orig<object>()), claimJoinedPolls: async () => [] }));
const gate = vi.hoisted(() => ({ on: true, unread: false }));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<object>()),
  readEnablementRows: async (f: string[]) => (f.includes('send_approval_gate') ? (gate.unread ? { rows: null, failed: true } : { rows: [{ feature: 'send_approval_gate', scope_type: 'club', scope_id: '*', enabled: gate.on }], failed: false }) : { rows: [], failed: false }),
}));

const A = await import('@/lib/notifications/send-approval');
let answers: Array<{ athlete_id: string; attending: boolean }> = [];
let mem: ReturnType<typeof createMemoryDb>;
const COLUMNS = ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'audience_type', 'audience_id', 'actor_athlete_id', 'schedule_type', 'status', 'last_sent_at', 'next_run_at', 'sent_count', 'created_by', 'created_at', 'updated_at'];
const tick = async (at: string) => {
  vi.setSystemTime(new Date(at)); A.resetSendApprovalMemo();
  const { GET } = await import('@/app/api/cron/tick/route');
  return (await (await GET(new Request('http://localhost/api/cron/tick'))).json()) as { fired: string[] };
};
const ledger = (tag: string) => mem.tables.scheduled_notifications.filter((r) => r.url === `#ledger:${tag}`);
const held = async () => (await A.readHeld(mem.client)).map((r) => r.held);

beforeEach(() => {
  Object.assign(h, newHarnessState());
  h.audience['all:'] = ['a1', 'a2', 'a3'];
  sent.tags = []; sent.words = []; answers = []; gate.on = true; gate.unread = false;
  mem = createMemoryDb({ schema: { scheduled_notifications: COLUMNS, app_settings: ['key', 'value', 'updated_at'] }, unique: { scheduled_notifications: [['id']], app_settings: [['key']] } });
  mem.tables.app_settings.push({ key: 'notif_approvals', value: JSON.stringify({ mode: 'team', days: {} }), updated_at: '2026-11-01T00:00:00Z' });
  const base = fakeDb({
    athletes: [{ id: 'a1', role: 'runner' }], athlete_activities: [], workout_attendance: () => answers, event_registrations: [{ event_id: 'e1', athlete_id: 'a1' }], run_meetups: [], run_meetup_requests: [],
    events: (f: unknown[][]) => (f.some((x) => x[0] === 'eq' && x[1] === 'date') ? [{ id: 'e1', name: 'e1' }] : []),
  } as never) as { from: (t: string) => unknown };
  (globalThis as { __db?: unknown }).__db = new Proxy(base, { get: (t, p) => (p !== 'from' ? (t as unknown as Record<string | symbol, unknown>)[p] : (table: string) => (table in mem.tables ? mem.client.from(table) : base.from(table))) });
  delete process.env.CRON_SECRET;
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// Israel is +2.
describe.each([
  ['the morning before the practice', 'dayBefore:2026-11-29:2', '2026-11-30T05', '2026-11-30T06'],
  ['the evening before it', 'eveningBefore:2026-11-29:2', '2026-11-30T15', '2026-11-30T16'],
  ['an event tomorrow', 'eventReminder:e1:2026-12-01', '2026-11-30T06', '2026-11-30T07'],
])('%s', (_n, tag, before, due) => {
  const mine = async () => (await held()).filter((x) => x.group === tag);
  const out = () => sent.tags.filter((t) => t === tag).length;

  it('is asked a full hour before; approved, it goes at its hour, once', async () => {
    await tick(`${before}:00:10Z`);
    const [q, ...more] = await mine();
    expect([more, out(), ledger(tag)]).toEqual([[], 0, []]);
    expect(q).toMatchObject({ state: 'waiting', dueAt: `${due}:00:00.000Z`, answerBy: `${due}:00:00.000Z` });
    await A.decideHeld(mem.client, { id: q.id, answer: 'approve', version: q.version, by: 'the owner', byId: null });
    await tick(`${before}:55:10Z`);
    expect(out()).toBe(0);
    await tick(`${due}:00:10Z`); await tick(`${due}:05:10Z`);
    expect(out()).toBe(1);
    expect((await mine()).map((x) => x.state)).toEqual(['sent']);
  }, 30_000);

  it('goes out word for word as it was approved', async () => {
    await tick(`${before}:00:10Z`);
    const [q] = await mine();
    await A.decideHeld(mem.client, { id: q.id, answer: 'approve', version: q.version, by: 'the owner', byId: null });
    answers.push({ athlete_id: 'a3', attending: true });
    await tick(`${due}:00:10Z`);
    expect(sent.words.filter((w) => w.tag === tag).map((w) => [w.title, w.body])).toEqual([[q.texts[0].title, q.texts[0].body]]);
  }, 30_000);

  it('no answer: not sent, and not asked again', async () => {
    await tick(`${before}:00:10Z`); await tick(`${due}:00:10Z`); await tick(`${due}:05:10Z`);
    expect(out()).toBe(0);
    expect(await mine()).toHaveLength(1);
  }, 30_000);

  it('the switch is not read at the hour: not sent and not marked; the next tick sends', async () => {
    await tick(`${before}:00:10Z`);
    const [q] = await mine();
    await A.decideHeld(mem.client, { id: q.id, answer: 'approve', version: q.version, by: 'the owner', byId: null });
    gate.unread = true;
    await tick(`${due}:00:10Z`);
    expect([out(), ledger(tag)]).toEqual([0, []]);
    gate.unread = false;
    await tick(`${due}:05:10Z`);
    expect(out()).toBe(1);
  }, 30_000);

  it('stopped, and the switch turned off before its hour: not sent; the stop not read: sent, as with the switch off', async () => {
    await tick(`${before}:00:10Z`);
    const [q] = await mine();
    await A.decideHeld(mem.client, { id: q.id, answer: 'stop', version: q.version, by: 'the owner', byId: null });
    gate.on = false;
    answers.push({ athlete_id: 'a3', attending: true }); // the evening one says how many are coming, so its words change
    await tick(`${due}:00:10Z`); await tick(`${due}:05:10Z`);
    expect(out()).toBe(0);
  }, 30_000);

  it('switch off: as before', async () => {
    gate.on = false;
    await tick(`${before}:00:10Z`);
    expect([out(), await held()]).toEqual([0, []]);
    await tick(`${due}:00:10Z`);
    expect([out(), await held()]).toEqual([1, []]);
  }, 30_000);
});

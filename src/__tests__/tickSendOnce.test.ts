import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { fakeDb, newHarnessState } from './helpers/notifSenderHarness';

/**
 * A scheduled message goes out once (lib/cron/tick-ledger.ts): "already sent" that could not be read is not "no", the row is
 * written before the send, and of two ticks side by side one has it. The real route runs here over a ledger with the real
 * table's primary key; the transports are recording stand-ins, so nothing is sent.
 */

const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
/** What the next push does: throw before the first device, throw after it, or never answer (the run was cut). */
const push = vi.hoisted(() => ({ mode: 'ok' as 'ok' | 'before' | 'after' | 'hang', cut: '', only: '' }));
const sent = vi.hoisted(() => ({ tags: [] as string[] }));
const polls = vi.hoisted(() => ({ claimed: 0, leftOut: '', waiting: [] as Array<{ id: string; question: string }> }));

const act = vi.hoisted(() => async (tag: string, onStart?: () => void) => {
  if (push.mode === 'before' && (!push.only || push.only === tag)) throw new Error('no push yet');
  onStart?.();
  sent.tags.push(tag);
  if (push.mode === 'after') throw new Error('cut after the first phones');
  if (push.mode === 'hang' && tag === push.cut) await new Promise(() => {});
});
vi.mock('@/lib/push', async (orig) => ({
  ...(await import('./helpers/notifSenderHarness')).pushMock(await orig(), h),
  sendPushLocalized: async (subs: unknown[], build: (l: 'he') => { tag: string }, onStart?: () => void) => { await act(build('he').tag, onStart); return { sent: subs.length, byAthlete: {} }; },
  notifyAthlete: async (o: { tag: string }) => { await act(o.tag); return { subscriptions: 1, delivered: 1 }; },
  notifyAthletes: async (list: Array<{ tag: string }>) => Promise.allSettled(list.map((o) => act(o.tag))),
}));
vi.mock('@/lib/notifications/staff', async (orig) => ({
  ...(await orig<object>()),
  // The real one never throws: it says `failed`.
  notifyStaff: async (o: { tag: string; onStart?: () => void }) => {
    try { await act(o.tag, o.onStart); return { recipients: 2, sent: 2 }; } catch { return { recipients: 0, sent: 0, failed: true }; }
  },
}));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/day-session/who-sees', () => ({ whoOfTheseSees: async (_db: unknown, ids: string[]) => ids.filter((id) => id !== polls.leftOut) })); // its own test: daySessionWhoSees
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/stories/gate', async (orig) => ({ ...(await orig<object>()), readStorySettings: async () => null, storyGateMany: async (_: string, ids: string[]) => new Set(ids) }));
vi.mock('@/lib/stories/instances', async (orig) => ({ ...(await orig<object>()), readInstances: async () => ({ map: new Map() }) }));
vi.mock('@/lib/quality-session/server', async (orig) => ({ ...(await orig<object>()), qualityPushReady: async () => true, qualityPush: async () => ({ title: 't', body: 'b' }) }));
vi.mock('@/lib/quality-session/access', async (orig) => ({ ...(await orig<object>()), qualitySessionRecipientIds: async () => ['a1'] }));
vi.mock('@/lib/surveys', async (orig) => ({ ...(await orig<object>()), claimJoinedPolls: async () => { polls.claimed += 1; return polls.waiting.splice(0); } }));

type Row = Record<string, unknown>;
const DOWN = { code: '57014', message: 'canceling statement due to statement timeout' };
let mem: ReturnType<typeof createMemoryDb>;
let broken: 'read' | 'write' | 'late write' | 'late write, no clean-up' | null;
let fixtures: Record<string, unknown>;
let settings: Row;
let settingsUnread: boolean;

const COLUMNS = ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'audience_type', 'audience_id', 'actor_athlete_id', 'schedule_type', 'status', 'last_sent_at',
  'next_run_at', 'sent_count', 'created_by', 'created_at', 'updated_at'];
function world() {
  settingsUnread = false;
  mem = createMemoryDb({
    schema: { scheduled_notifications: COLUMNS },
    unique: { scheduled_notifications: [['id']] }, // migration 027's primary key: the only constraint this leans on
    fail: (q) => {
      const isLedger = q.op === 'delete' ? true : q.op === 'insert' ? String((q.payload as Row).url).startsWith('#ledger:') : q.filters.some((f) => f.startsWith('url=eq.#ledger:'));
      if (!isLedger) return null;
      if (broken === 'read' && q.op === 'select') return DOWN;
      if (broken === 'write' && q.op === 'insert') return DOWN;
      if (broken === 'late write, no clean-up' && q.op === 'delete') return DOWN;
      if (broken?.startsWith('late write') && q.op === 'insert') { mem.tables.scheduled_notifications.push({ ...(q.payload as Row) }); return DOWN; }
      return null;
    },
  });
  const base = fakeDb(new Proxy({}, { get: (_t, k) => fixtures[k as string] })) as { from: (t: string) => unknown };
  const settingsTable = () => {
    let key = '';
    const own: unknown = new Proxy({}, { get: (_t, p) => (p === 'eq' ? (_k: string, v: string) => { key = v; return own; }
      // A list read by the start of the key: which events are cancelled (lib/events/cancelled).
      : p === 'like' ? async (_k: string, v: string) => (settingsUnread && v === 'event_cancelled:%' ? { data: null, error: DOWN } : { data: Object.keys(settings).filter((k) => k.startsWith(v.slice(0, -1))).map((k) => ({ key: k, value: JSON.stringify(settings[k]) })), error: null })
      : p === 'maybeSingle' ? async () => ({ data: key in settings ? { value: JSON.stringify(settings[key]) } : null, error: null }) : p === 'then' ? undefined : () => own) });
    return own;
  };
  // The lock that keeps two ticks apart cannot be written, so nothing but the ledger does.
  const noLock = () => new Proxy(base.from('cron_tick_locks') as Record<string | symbol, unknown>, { get: (t, p) => (p === 'insert' ? async () => ({ error: DOWN }) : t[p]) });
  (globalThis as { __db?: unknown }).__db = new Proxy(base, {
    get: (t, prop) => (prop !== 'from' ? (t as unknown as Record<string | symbol, unknown>)[prop]
      : (table: string) => (table === 'scheduled_notifications' ? mem.client.from(table) : table === 'cron_tick_locks' ? noLock() : table === 'app_settings' ? settingsTable() : base.from(table))),
  });
}

const tick = async (route: 'tick' | 'workout-watch' = 'tick') => {
  const GET = route === 'tick' ? (await import('@/app/api/cron/tick/route')).GET : (await import('@/app/api/cron/workout-watch/route')).GET;
  const res = await GET(new Request(`http://localhost/api/cron/${route}`));
  return (await res.json()) as { fired: string[]; errors: { failed: Array<{ step: string }> } };
};
const later = (min: number) => vi.setSystemTime(new Date(Date.now() + min * 60_000));
const rows = (tag: string) => mem.tables.scheduled_notifications.filter((r) => r.url === `#ledger:${tag}`);

/** [the ledger's tag, when it is due (UTC; Israel is +2), the push's own tag when it is another one]. */
const STAGES: Array<[string, string, string?]> = [
  ['approvalRequest:2026-12-01', '2026-11-29T18:00:00Z', 'push-approval-2026-12-01'],
  ['dayBefore:2026-11-29:2', '2026-11-30T06:00:00Z'],
  ['eveningBefore:2026-11-29:2', '2026-11-30T16:00:00Z'],
  ['eventReminder:e1:2026-12-01', '2026-11-30T07:00:00Z'],
  ['regDeadline:e1:2026-12-01', '2026-11-30T07:00:00Z'],
  ['qualitySession:2026-12-01', '2026-12-01T06:00:00Z'],
  ['report7:2026-12-05', '2026-12-05T10:00:00Z'],
  ['rollover:2026-12-06', '2026-12-05T18:00:00Z'],
  ['meetupEvening:2026-11-30', '2026-11-30T18:00:00Z', 'meetup-remind-m1'],
];

beforeEach(() => {
  Object.assign(h, newHarnessState());
  h.audience['all:'] = ['a1', 'a2', 'a3'];
  push.mode = 'ok'; push.only = ''; sent.tags = []; polls.claimed = 0; polls.leftOut = ''; polls.waiting = [];
  broken = null;
  settings = { notif_approvals: { mode: 'team', days: {} } };
  fixtures = {
    athletes: [{ id: 'a1' }],
    athlete_activities: [{ id: 'r1', athlete_id: 'a1', activity_type: 'running', start_time: '2026-12-03T06:00:00', distance: 10000, duration: 3000 }],
    events: (f: unknown[][]) => (f.some((x) => x[0] === 'eq' && (x[1] === 'date' || x[1] === 'registration_deadline')) ? [{ id: 'e1', name: 'e1' }] : []),
    event_registrations: [{ event_id: 'e1', athlete_id: 'a1' }],
    run_meetups: (f: unknown[][]) => (f.some((x) => x[0] === 'eq' && x[1] === 'date' && x[2] === '2026-12-01') ? [{ id: 'm1', host_athlete_id: 'a1', date: '2026-12-01', status: 'open', start_time: '06:00' }] : []),
    run_meetup_requests: [{ meetup_id: 'm1', athlete_id: 'a2', status: 'accepted' }],
  };
  world();
  delete process.env.CRON_SECRET;
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each(STAGES)('%s', (tag, at, pushTag = tag) => {
  /** The meetup tells its two runners, one push each. */
  const once = pushTag.startsWith('meetup') ? 2 : 1;
  const out = () => sent.tags.filter((t) => t === pushTag).length;
  const start = () => vi.setSystemTime(new Date(at));

  it('two ticks side by side, and one after them: once', async () => {
    start();
    await Promise.all([tick(), tick()]);
    expect(out()).toBe(once);
    expect(rows(tag)).toHaveLength(1);
    expect(rows(tag)[0].body_en).toBeNull(); // finished
    later(5);
    await tick();
    expect(out()).toBe(once);
  }, 30_000);

  it('"already sent" was not read: not now; sent once by the next tick', async () => {
    start(); broken = 'read';
    expect((await tick()).errors.failed.length).toBeGreaterThan(0);
    expect(out()).toBe(0);
    expect(rows(tag)).toEqual([]);
    later(5); broken = null;
    await tick(); later(5); await tick();
    expect(out()).toBe(once);
  }, 30_000);

  it('sent, and then the ledger is not readable: not again', async () => {
    start(); await tick();
    broken = 'read';
    later(5); await tick(); later(5); await tick();
    expect(out()).toBe(once);
  }, 30_000);

  it.each(['write', 'late write'] as const)('the row was not written (%s): nobody is told, and nothing stops the next tick', async (how) => {
    start(); broken = how;
    const r = await tick();
    expect(out()).toBe(0);
    expect(r.errors.failed.map((f) => f.step)).toContain(`ledger not written, nothing sent: ${tag}`);
    expect(rows(tag)).toEqual([]);
    later(5); broken = null;
    await tick(); later(5); await tick();
    expect(out()).toBe(once);
  }, 30_000);
});

describe.each(STAGES.filter(([t]) => !t.startsWith('meetup')))('%s: a send that fails', (tag, at, pushTag = tag) => {
  const out = () => sent.tags.filter((t) => t === pushTag).length;

  it('before the first phone: the row is given back, and the next tick sends', async () => {
    vi.setSystemTime(new Date(at)); push.mode = 'before';
    await tick().catch(() => {});
    expect(out()).toBe(0);
    expect(rows(tag)).toEqual([]);
    later(5); push.mode = 'ok';
    await tick(); later(5); await tick();
    expect(out()).toBe(1);
  }, 30_000);

  it('the run is cut in the middle of the send: nobody is sent it again', async () => {
    vi.setSystemTime(new Date(at)); push.mode = 'hang'; push.cut = pushTag;
    void tick().catch(() => {});
    await vi.waitFor(() => expect(out()).toBe(1), { timeout: 10_000 });
    expect(rows(tag)).toHaveLength(1);
    expect(rows(tag)[0].body_en).toEqual(expect.any(String)); // whose claim it was: it never finished
    later(5); push.mode = 'ok';
    await tick();
    expect(out()).toBe(1);
  }, 30_000);
});

it.each([['dayBefore:2026-11-29:2', '2026-11-30T06:00:00Z'], ['report7:2026-12-05', '2026-12-05T10:00:00Z']])('%s: a throw after the first phones got it is not sent to them again', async (tag, at) => {
  vi.setSystemTime(new Date(at)); push.mode = 'after';
  await tick().catch(() => {});
  later(5); push.mode = 'ok';
  await tick();
  expect(sent.tags.filter((t) => t === tag)).toHaveLength(1);
}, 30_000);

describe('the poll that rides in the day-before push', () => {
  const at = new Date('2026-11-30T06:00:00Z');
  it('is taken only by the run that has the push', async () => {
    vi.setSystemTime(at); broken = 'write';
    await tick();
    expect(polls.claimed).toBe(0);
    broken = null; later(5);
    await Promise.all([tick(), tick()]);
    expect(polls.claimed).toBe(1);
  }, 30_000);
  it('is not taken when somebody is left out of the push: it goes by itself, to everybody', async () => {
    polls.leftOut = 'a2';
    vi.setSystemTime(at);
    await tick();
    expect(sent.tags).toContain('dayBefore:2026-11-29:2');
    expect(polls.claimed).toBe(0);
  }, 30_000);
  it('goes back when nobody got the push', async () => {
    mem.tables.scheduled_notifications.push({ id: 'p1', kind: 'survey', url: '/feed', status: 'sent', last_sent_at: at.toISOString(), sent_count: 0 });
    polls.waiting = [{ id: 'p1', question: 'q?' }];
    vi.setSystemTime(at); push.mode = 'before';
    await tick().catch(() => {});
    expect(mem.tables.scheduled_notifications.find((r) => r.id === 'p1')).toMatchObject({ status: 'scheduled', last_sent_at: null });
  }, 30_000);
});

it('a row from before this change (another id) still counts as sent', async () => {
  mem.tables.scheduled_notifications.push({ id: 'old', kind: 'training_before', status: 'sent', url: '#ledger:dayBefore:2026-11-29:2', sent_count: 3 });
  vi.setSystemTime(new Date('2026-11-30T06:00:00Z'));
  await tick();
  expect(sent.tags).not.toContain('dayBefore:2026-11-29:2');
}, 30_000);

describe('the reminders by mail and to the approvers', () => {
  const NOW = new Date('2026-12-01T08:00:00Z');
  const ago = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
  const ledger = async (fails: string[] = []) => (await import('@/lib/cron/tick-ledger')).tickLedger(mem.client, (step) => { fails.push(step); });

  it('join: the first was not readable, so day 5 does not take it for "sent"', async () => {
    const mail = vi.fn(async () => ({ ok: true }));
    vi.doMock('@/lib/email', () => ({ notifyJoinReminder: mail }));
    vi.resetModules();
    const { runJoinReminders } = await import('@/lib/onboarding/join-reminder');
    fixtures.signup_requests = [{ athlete_id: 'a1', approved_at: ago(6) }];
    fixtures.athletes = [{ id: 'a1', email: 'runner@example.com', status: 'invited', last_seen_at: null, invite_token: 'tok', group_id: null }];
    const db = (globalThis as { __db?: unknown }).__db as never;
    broken = 'read';
    expect(await runJoinReminders(db, NOW, await ledger())).toBe(0);
    expect(mail).not.toHaveBeenCalled();
    broken = null;
    fixtures.signup_requests = [{ athlete_id: 'a1', approved_at: ago(3) }];
    await Promise.all([runJoinReminders(db, NOW, await ledger()), runJoinReminders(db, NOW, await ledger())]);
    expect(mail).toHaveBeenCalledTimes(1);
    expect(rows('joinReminder:a1')).toHaveLength(1);
    expect(rows('joinReminder2:a1')).toEqual([]);
    vi.doUnmock('@/lib/email');
  }, 30_000);

  it('still waiting: the requests were not read, so the day is not marked as done', async () => {
    const { runPendingReminders } = await import('@/lib/onboarding/pending-reminder');
    const range = vi.fn(async () => ({ data: null, error: DOWN }) as { data: unknown; error: unknown });
    const chain: Record<string, unknown> = { range };
    for (const k of ['select', 'eq', 'lte', 'order']) chain[k] = () => chain;
    const db = { from: () => chain } as never;
    await expect(runPendingReminders(db, NOW, await ledger())).rejects.toBe(DOWN);
    expect(rows('pendingReminder:2026-12-01')).toEqual([]);
    range.mockResolvedValue({ data: [{ id: 's1', full_name: 'Dana Example', created_at: ago(2), athlete_id: null }], error: null });
    expect(await Promise.all([runPendingReminders(db, NOW, await ledger()), runPendingReminders(db, NOW, await ledger())])).toEqual(expect.arrayContaining([0, 1]));
    expect(sent.tags).toEqual(['pendingReminder:2026-12-01']);
  }, 30_000);
});

describe.each([
  ['the "nothing synced" staff alert', 'tick', 'sync-stalled-2026-12-01', '2026-12-01T07:00:00Z', 'sync-stalled-2026-12-01', 'sync_stalled'],
  ['workout-watch: "new workout detected"', 'workout-watch', 'newActivity:77', '2026-12-01T07:00:00Z', 'workout-detected-77', 'workout_detected'],
] as const)('%s', (_name, route, tag, at, pushTag, kind) => {
  const out = () => sent.tags.filter((t) => t === pushTag).length;
  const go = () => tick(route);
  beforeEach(() => {
    fixtures.athlete_activities = route === 'tick' ? []
      : [{ id: 'run-77', garmin_activity_id: 77, athlete_id: 'a1', activity_type: 'running', start_time: '2026-12-01T07:10:00', activity_name: null, distance: 8000 }];
    vi.setSystemTime(new Date(at));
  });

  it('two runs side by side, and one after them: once, under its own kind', async () => {
    await Promise.all([go(), go()]);
    later(5); await go();
    expect(out()).toBe(1);
    expect(rows(tag)).toEqual([expect.objectContaining({ kind, status: 'sent', body_en: null })]);
  }, 30_000);

  it('the ledger was not read: not now; once by the next run, and not again when it is unreadable after', async () => {
    broken = 'read'; await go();
    expect(out()).toBe(0);
    expect(rows(tag)).toEqual([]);
    broken = null; later(5); await go();
    broken = 'read'; later(5); await go();
    expect(out()).toBe(1);
  }, 30_000);

  it.each(['write', 'late write'] as const)('the row was not written (%s): nobody is told, and the next run tells once', async (how) => {
    broken = how;
    expect((await go()).errors.failed.map((f) => f.step)).toContain(`ledger not written, nothing sent: ${tag}`);
    expect(out()).toBe(0);
    broken = null; later(5); await go(); later(5); await go();
    expect(out()).toBe(1);
  }, 30_000);

  it('it failed before the first phone: given back; cut in the middle: not again', async () => {
    push.mode = 'before'; push.only = pushTag;
    expect((await go()).errors.failed.length).toBeGreaterThan(0); // reported, and the run went on
    expect(rows(tag)).toEqual([]);
    push.mode = 'hang'; push.cut = pushTag; later(5);
    void go().catch(() => {});
    await vi.waitFor(() => expect(out()).toBe(1), { timeout: 10_000 });
    push.mode = 'ok'; later(5); await go();
    expect(out()).toBe(1);
  }, 30_000);

  it('a row from before this change still counts', async () => {
    mem.tables.scheduled_notifications.push({ id: 'old', kind, status: 'sent', url: `#ledger:${tag}`, sent_count: 0 });
    await go();
    expect(out()).toBe(0);
  }, 30_000);
});

it('workout-watch: one runner whose push fails does not stop the next one', async () => {
  const run = (n: number) => ({ id: `run-${n}`, garmin_activity_id: n, athlete_id: `a${n}`, activity_type: 'running', start_time: '2026-12-01T07:10:00', activity_name: null, distance: 8000 });
  fixtures.athlete_activities = [run(1), run(2)];
  vi.setSystemTime(new Date('2026-12-01T07:00:00Z'));
  push.only = 'workout-detected-1'; push.mode = 'before';
  await tick('workout-watch');
  expect(sent.tags).toEqual(['workout-detected-2']);
  push.mode = 'ok'; later(5);
  await tick('workout-watch');
  expect(sent.tags).toEqual(['workout-detected-2', 'workout-detected-1']);
}, 30_000);

it('the check itself could not be read: the day is not marked as checked', async () => {
  vi.setSystemTime(new Date('2026-12-01T07:00:00Z'));
  const db = (globalThis as { __db?: unknown }).__db as { from: (t: string) => Record<string | symbol, unknown> };
  let down = true;
  (globalThis as { __db?: unknown }).__db = new Proxy(db, {
    get: (t, prop) => (prop !== 'from' ? (t as unknown as Record<string | symbol, unknown>)[prop] : (table: string) => (table !== 'athlete_activities' || !down ? t.from(table)
      : new Proxy(t.from(table), { get: (q, p) => (p !== 'select' ? q[p] : (_c: string, o?: { head?: boolean }) => (o?.head ? { gte: async () => ({ count: null, error: DOWN }) } : (q.select as () => unknown)())) }))),
  });
  fixtures.athlete_activities = [];
  expect((await tick()).errors.failed.map((f) => f.step)).toContain('sync check');
  expect(rows('sync-stalled-2026-12-01')).toEqual([]);
  down = false; later(5);
  await tick();
  expect(sent.tags).toContain('sync-stalled-2026-12-01');
}, 30_000);

describe('claimed and never finished', () => {
  const TAG = 'dayBefore:2026-11-29:2';
  const AT = '2026-11-30T06:00:00Z';
  const said = (r: Awaited<ReturnType<typeof tick>>) => r.errors.failed.map((f) => f.step).filter((s) => s.startsWith('claimed and never finished') && s.endsWith(TAG)); // 08:00 has another stage too

  it('a run cut in the send is reported once, by one of two ticks side by side, and nothing is sent again', async () => {
    vi.setSystemTime(new Date(AT)); push.mode = 'hang'; push.cut = TAG;
    void tick().catch(() => {});
    await vi.waitFor(() => expect(rows(TAG)).toHaveLength(1), { timeout: 10_000 });
    await vi.waitFor(() => expect(sent.tags).toContain(TAG), { timeout: 10_000 });
    push.mode = 'ok';
    later(1); // its run may still be at work
    expect(said(await tick())).toEqual([]);
    later(4);
    const both = await Promise.all([tick(), tick()]);
    expect(both.flatMap(said)).toEqual([`claimed and never finished: ${TAG}`]);
    later(5);
    expect(said(await tick())).toEqual([]);
    expect(sent.tags.filter((t) => t === TAG)).toHaveLength(1);
    expect(rows(TAG)).toEqual([expect.objectContaining({ body_en: null, title_en: expect.stringMatching(/^unfinished /) })]);
  }, 30_000);

  it('cut in the last minutes of its hour: still said, when no stage asks about it any more', async () => {
    mem.tables.scheduled_notifications.push({ id: 'x', kind: 'training_before', status: 'sent', url: `#ledger:${TAG}`, body_en: 'a-claim', last_sent_at: '2026-11-30T06:55:00.000Z', sent_count: 0 });
    vi.setSystemTime(new Date('2026-11-30T09:00:00Z'));
    expect(said(await tick())).toEqual([`claimed and never finished: ${TAG}`]);
  }, 30_000);

  it('finished rows, rows from before the marks and other kinds are not reported', async () => {
    vi.setSystemTime(new Date(AT));
    await tick();
    const old = { status: 'sent', last_sent_at: '2026-11-30T05:00:00.000Z', sent_count: 0 };
    mem.tables.scheduled_notifications.push(
      { id: 'o1', kind: 'training_before', url: '#ledger:eveningBefore:old', ...old },
      { id: 'o2', kind: 'training_before', url: '/dashboard', body_en: 'Training tomorrow', ...old },
      { id: 'o3', kind: 'feedback_alert_ledger', url: '#ledger:feedback-alert:1', body_en: 'hard', ...old });
    later(5);
    expect(said(await tick())).toEqual([]);
    expect(mem.tables.scheduled_notifications.find((r) => r.id === 'o2')).toMatchObject({ body_en: 'Training tomorrow' });
  }, 30_000);

  it('the clean-up after a failed write failed too: that is reported', async () => {
    vi.setSystemTime(new Date(AT)); broken = 'late write, no clean-up';
    const steps = (await tick()).errors.failed.map((f) => f.step);
    expect(steps).toEqual(expect.arrayContaining([`ledger not written, nothing sent: ${TAG}`, `ledger not cleaned up: ${TAG}`]));
    expect(sent.tags).not.toContain(TAG);
    // The row was saved after all, so the message is lost, and the next run says that as well.
    broken = null; later(5);
    expect(said(await tick())).toEqual([`claimed and never finished: ${TAG}`]);
    expect(sent.tags).not.toContain(TAG);
  }, 30_000);

  it('the clean-up worked: only the write is reported', async () => {
    vi.setSystemTime(new Date(AT)); broken = 'late write';
    expect((await tick()).errors.failed.map((f) => f.step).filter((s) => s.startsWith('ledger not') && s.endsWith(TAG))).toEqual([`ledger not written, nothing sent: ${TAG}`]);
  }, 30_000);
});

describe.each(['eventReminder:e1:2026-12-01', 'regDeadline:e1:2026-12-01'])('%s and a cancelled event (R6-07)', (tag) => {
  const start = () => vi.setSystemTime(new Date('2026-11-30T07:00:00Z'));
  it('is cancelled: nothing goes out about it', async () => {
    settings['event_cancelled:e1'] = { at: '2026-11-29T10:00:00Z', by: null, people: 1, notTold: 0 };
    start();
    await tick();
    expect(sent.tags).not.toContain(tag);
  }, 30_000);
  it('which events are cancelled was not read: nothing goes out and nothing is marked, the run says so, and the next one sends', async () => {
    settingsUnread = true;
    start();
    expect((await tick()).errors.failed.map((f) => f.step)).toContain('event reminders: cancelled events not read');
    expect(sent.tags).not.toContain(tag);
    expect(rows(tag)).toEqual([]);
    settingsUnread = false;
    later(5);
    await tick();
    expect(sent.tags.filter((x) => x === tag)).toHaveLength(1);
  }, 30_000);
});

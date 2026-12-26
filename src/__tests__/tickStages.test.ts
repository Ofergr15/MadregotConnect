import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { fakeDb, newHarnessState } from './helpers/notifSenderHarness';
import { cronStages, withoutText } from '@/lib/cron/stages';

/**
 * The tick's reminder stages, each on its own (lib/cron/stages.ts): a push that throws in one is reported, the stages after
 * it still run, and the run still counts as failed. The real route; the transports are stand-ins, so nothing is sent.
 */

const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
const t = vi.hoisted(() => ({ throws: null as string | null, breaks: null as string | null, sent: [] as string[], posts: 0, last: 0 }));
/** What a sender may throw: the answer it could not read is quoted in the text, over several lines. */
const QUOTED = 'Unexpected token \'<\', "<html>\n at PRIVATE-ANSWER (line)\n</html>" is not valid JSON';

vi.mock('@/lib/push', async (orig) => ({
  ...(await import('./helpers/notifSenderHarness')).pushMock(await orig(), h),
  sendPushLocalized: async (subs: unknown[], build: (l: 'he') => { tag: string }, onStart?: () => void) => {
    const { tag } = build('he');
    if (t.throws === tag) throw new SyntaxError(QUOTED);
    onStart?.();
    t.sent.push(tag);
    return { sent: subs.length, byAthlete: {} };
  },
}));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/day-session/who-sees', () => ({ whoOfTheseSees: async (_db: unknown, ids: string[]) => ids })); // its own test: daySessionWhoSees
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/stories/gate', async (orig) => ({ ...(await orig<object>()), readStorySettings: async () => null, storyGateMany: async (_: string, ids: string[]) => new Set(ids) }));
vi.mock('@/lib/stories/instances', async (orig) => ({ ...(await orig<object>()), readInstances: async () => ({ map: new Map() }) }));
vi.mock('@/lib/week-story/server', async (orig) => ({ ...(await orig<object>()), clubWeek: async () => ({ runners: 3, km: 10, runs: 3 }) }));
vi.mock('@/lib/publish/server', async (orig) => ({ ...(await orig<object>()), publishClubPost: async () => { t.posts += 1; } }));
// One of the last stages of every run: it is the proof that the run went on.
vi.mock('@/lib/academy/morning-reminder-server', async (orig) => ({ ...(await orig<object>()), dispatchMorningReminders: async () => { t.last += 1; return { sent: 0 }; } }));

let settings: Record<string, unknown>;
let logged: string[];

function world() {
  const mem = createMemoryDb({
    schema: { scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'audience_type', 'audience_id', 'actor_athlete_id', 'schedule_type', 'status', 'last_sent_at', 'next_run_at', 'sent_count', 'created_by', 'created_at', 'updated_at'] },
    unique: { scheduled_notifications: [['id']] },
  });
  const base = fakeDb({
    athletes: [{ id: 'a1' }],
    athlete_activities: [{ id: 'r1', athlete_id: 'a1', activity_type: 'running', start_time: '2026-12-03T06:00:00', distance: 10000, duration: 3000 }],
    events: (f: unknown[][]) => (f.some((x) => x[0] === 'eq' && (x[1] === 'date' || x[1] === 'registration_deadline')) ? [{ id: 'e1', name: 'e1' }, { id: 'e2', name: 'e2' }] : []),
    event_registrations: [{ event_id: 'e1', athlete_id: 'a1' }, { event_id: 'e2', athlete_id: 'a1' }],
  }) as { from: (t: string) => unknown };
  const settingsTable = () => {
    let key = '';
    const own: unknown = new Proxy({}, { get: (_t, p) => (p === 'eq' ? (_k: string, v: string) => { key = v; return own; }
      // A list read by the start of the key: which events are cancelled (lib/events/cancelled).
      : p === 'like' ? async (_k: string, v: string) => ({ data: Object.keys(settings).filter((k) => k.startsWith(v.slice(0, -1))).map((k) => ({ key: k, value: JSON.stringify(settings[k]) })), error: null })
      : p === 'maybeSingle' ? async () => { if (t.breaks === key) throw new SyntaxError(QUOTED); return ({ data: key in settings ? { value: JSON.stringify(settings[key]) } : null, error: null }); } : p === 'then' ? undefined : () => own) });
    return own;
  };
  (globalThis as { __db?: unknown }).__db = new Proxy(base, {
    get: (x, prop) => (prop !== 'from' ? (x as unknown as Record<string | symbol, unknown>)[prop]
      : (table: string) => { if (t.breaks === table) throw new SyntaxError(QUOTED); return (table === 'scheduled_notifications' ? mem.client.from(table) : table === 'app_settings' ? settingsTable() : base.from(table)); }),
  });
}

const tick = async (at: string) => {
  vi.setSystemTime(new Date(at));
  const res = await (await import('@/app/api/cron/tick/route')).GET(new Request('http://localhost/api/cron/tick'));
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as { ok: boolean; error?: string; errors: { ok: boolean; failed: Array<{ step: string; errorName: string; message: string }> } } };
};
const steps = (r: Awaited<ReturnType<typeof tick>>) => r.body.errors.failed.map((f) => f.step);

beforeEach(() => {
  Object.assign(h, newHarnessState());
  h.audience['all:'] = ['a1', 'a2'];
  Object.assign(t, { throws: null, breaks: null, sent: [], posts: 0, last: 0 });
  settings = {};
  logged = [];
  world();
  delete process.env.CRON_SECRET;
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** [the stage as it is reported, the push that throws, when (UTC; Israel is +2), five minutes later, pushes of the same run that still go]. */
const STAGES: Array<[string, string, string, string, string[]]> = [
  ['day before: team day 2', 'dayBefore:2026-11-29:2', '2026-11-30T06:00:00Z', '2026-11-30T06:05:00Z', []],
  ['evening before: team day 2', 'eveningBefore:2026-11-29:2', '2026-11-30T16:00:00Z', '2026-11-30T16:05:00Z', []],
  ['event reminder: e1', 'eventReminder:e1:2026-12-01', '2026-11-30T07:00:00Z', '2026-11-30T07:05:00Z', ['eventReminder:e2:2026-12-01', 'regDeadline:e1:2026-12-01', 'regDeadline:e2:2026-12-01', 'sync-stalled-2026-11-30']],
  ['registration deadline: e1', 'regDeadline:e1:2026-12-01', '2026-11-30T07:00:00Z', '2026-11-30T07:05:00Z', ['eventReminder:e1:2026-12-01', 'eventReminder:e2:2026-12-01', 'regDeadline:e2:2026-12-01', 'sync-stalled-2026-11-30']],
  ['weekly recap', 'report7:2026-12-05', '2026-12-05T10:00:00Z', '2026-12-05T10:05:00Z', []],
  ['rollover', 'rollover:2026-12-06', '2026-12-05T18:00:00Z', '2026-12-05T18:05:00Z', []],
];

describe.each(STAGES)('%s', (name, push, at, next, others) => {
  it('its push throws: the rest of the run goes on, and the run is a failed one that names it', async () => {
    t.throws = push;
    const r = await tick(at);
    expect(t.last).toBe(1);
    expect(t.sent).toEqual(others);
    if (name === 'weekly recap') expect(t.posts).toBe(1); // the club's week, right after it
    expect(r.status).toBe(500);
    expect(r.body).toMatchObject({ ok: false, error: `Stages stopped: ${name}`, errors: { ok: false } });
    expect(r.body.errors.failed).toContainEqual({ step: `stage stopped: ${name}`, errorName: 'SyntaxError', message: 'text left out' });
    const line = logged.find((l) => l.includes(`stage stopped: ${name}`))!;
    expect(line).toContain('cron.step_failed');
    expect(line).toMatch(/tickStages\.test/); // where it happened
    for (const said of [r.text, ...logged]) expect(said).not.toContain('PRIVATE-ANSWER');
  }, 30_000);

  it('the next run sends it once, and is a good one', async () => {
    t.throws = push;
    await tick(at);
    t.throws = null; t.sent = [];
    const r = await tick(next);
    expect(t.sent).toEqual([push]);
    expect([r.status, r.body.ok]).toEqual([200, true]);
    expect(steps(r)).toEqual([]);
  }, 30_000);
});

describe.each([['resolved reports', 'feedback', 'resolvedReports'], ['setup snapshot', 'setup_snapshot', 'setupSnapshot']])('%s', (name, breaks, field) => {
  const AT = '2026-11-30T12:00:00Z';
  it('its read throws: the rest of the run goes on, the run is a failed one that names it, and the next is good', async () => {
    t.breaks = breaks;
    const r = await tick(AT);
    expect(t.last).toBe(1);
    expect(r.status).toBe(500);
    expect(r.body).toMatchObject({ ok: false, error: `Stages stopped: ${name}`, [field]: null });
    expect(r.body.errors.failed).toEqual([{ step: `stage stopped: ${name}`, errorName: 'SyntaxError', message: 'text left out' }]);
    for (const said of [r.text, ...logged]) expect(said).not.toContain('PRIVATE-ANSWER');

    t.breaks = null;
    const next = await tick('2026-11-30T12:05:00Z');
    expect(next.status).toBe(200);
    expect(next.body).toMatchObject({ ok: true, [field]: { sent: 0 } });
  }, 30_000);
});

describe('both pushes of a team day due in the same hour', () => {
  const MORNING = 'dayBefore:2026-11-29:2';
  const EVENING = 'eveningBefore:2026-11-29:2';
  beforeEach(() => { settings.week_notif_overrides = { '2026-11-29': { 'dayBefore:2': { hour: 18 } } }; });

  it('stay in order: while the first has not gone out, the second waits with it', async () => {
    t.throws = MORNING;
    expect((await tick('2026-11-30T16:00:00Z')).status).toBe(500);
    expect(t.sent).toEqual([]);
    t.throws = null;
    await tick('2026-11-30T16:05:00Z');
    expect(t.sent).toEqual([MORNING, EVENING]);
  }, 30_000);

  it('the second one throws: the first is not sent again', async () => {
    t.throws = EVENING;
    expect(steps(await tick('2026-11-30T16:00:00Z'))).toEqual(['stage stopped: evening before: team day 2']);
    t.throws = null;
    await tick('2026-11-30T16:05:00Z');
    expect(t.sent).toEqual([MORNING, EVENING]);
  }, 30_000);
});

describe('cronStages', () => {
  it('names every stage that stopped, in order, and runs them all', async () => {
    const failed: string[] = [];
    const { stage, stopped } = cronStages((step) => { failed.push(step); });
    const ran: string[] = [];
    await stage('a', async () => { ran.push('a'); throw new Error('x'); });
    await stage('b', async () => { ran.push('b'); });
    await stage(() => 'c, second part', async () => { ran.push('c'); throw { code: '57014', message: 'timeout' }; });
    expect([ran, stopped, failed]).toEqual([['a', 'b', 'c'], ['a', 'c, second part'], ['stage stopped: a', 'stage stopped: c, second part']]);
  });

  it('keeps the kind, the code and the place of an error, never its text', () => {
    const err = Object.assign(new TypeError(QUOTED), { code: 'E1' });
    const out = withoutText(err);
    expect(out).toMatchObject({ name: 'TypeError', code: 'E1', message: 'text left out' });
    expect(out.stack).toContain('tickStages.test');
    expect(out.stack).not.toContain('PRIVATE-ANSWER');
    // Its text was changed after it was made, so the stack holds one that cannot be found: no stack then.
    const changed = new Error(QUOTED); void changed.stack; changed.message = 'other';
    expect(withoutText(changed).stack).toBeUndefined();
    // A failed call's stack can hold its address and headers.
    expect(withoutText(Object.assign(new Error('x'), { code: 'ECONNRESET' })).stack).toBeUndefined();
    expect(withoutText({ code: '57014', message: QUOTED })).toMatchObject({ name: 'Error', code: '57014', message: 'text left out' });
  });
});

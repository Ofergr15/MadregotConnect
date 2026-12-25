import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dev, fakeDb, newHarnessState } from './helpers/notifSenderHarness';

/**
 * R93-01: a manager turned this week's "day before" / "evening before" push off, gave it to one pack, moved it
 * or answered "don't send", and that choice cannot be READ when the push is due. The push then waits for the next
 * five-minute run and is not marked as sent; it used to go to the whole club at once. The real route runs here,
 * run after run, on a ledger that remembers; the transport is a recording stand-in, so nothing is sent.
 */

const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
const quality = vi.hoisted(() => ({ down: false }));
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', async () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/stories/gate', async (orig) => ({ ...(await orig<object>()), readStorySettings: async () => null, storyGateMany: async (_: string, ids: string[]) => new Set(ids) }));
vi.mock('@/lib/stories/instances', async (orig) => ({ ...(await orig<object>()), readInstances: async () => ({ map: new Map() }) }));
vi.mock('@/lib/notifications/approval-server', async (orig) => ({
  ...(await orig<object>()),
  qualityOf: async () => { if (quality.down) throw new Error('plan read failed'); return { name: 'אינטרוולים' }; },
}));

const DOWN = { code: '57014', message: 'canceling statement due to statement timeout' };
const WEEK = '2026-11-29'; // the Sunday; the team day is Tuesday 1 December
const TEAM_DATE = '2026-12-01';

/** What app_settings holds, which of its keys fail to read, and the ledger the runs share. */
let settings: Record<string, unknown>;
let failing: Set<string>;
let ledger: Array<{ tag: string; count: number }>;
let tables: Record<string, unknown[]>;

/* eslint-disable @typescript-eslint/no-explicit-any */
function db() {
  const base = fakeDb(tables) as any;
  const settingsTable = () => {
    let key = '';
    const own: any = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'eq') return (_k: string, v: string) => { key = v; return own; };
        if (prop === 'select') return () => own;
        if (prop === 'maybeSingle') {
          return async () => (failing.has(key) ? { data: null, error: DOWN }
            : { data: key in settings ? { value: JSON.stringify(settings[key]) } : null, error: null });
        }
        return base.from('app_settings')[prop];
      },
    });
    return own;
  };
  const ledgerTable = () => {
    const inner = base.from('scheduled_notifications');
    let tag: string | null = null;
    let counts = false;
    const own: any = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'then') {
          if (!counts || !tag) return inner.then;
          const answer = failing.has('ledger') ? { count: null, error: DOWN } : { count: ledger.filter((l) => l.tag === tag).length, error: null };
          return (ok: any, no: any) => Promise.resolve(answer).then(ok, no);
        }
        return (...args: any[]) => {
          if (prop === 'select' && args[1]?.count) counts = true;
          if (prop === 'eq' && args[0] === 'url') tag = String(args[1]).replace('#ledger:', '');
          if (prop === 'insert' && String(args[0]?.url).startsWith('#ledger:')) ledger.push({ tag: args[0].url.slice(8), count: args[0].sent_count });
          const out = inner[prop](...args);
          return out === inner ? own : out;
        };
      },
    });
    return own;
  };
  /** Any query on it answers with an error. */
  const downTable = () => {
    const own: any = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? (ok: any, no: any) => Promise.resolve({ data: null, error: DOWN }).then(ok, no) : () => own) });
    return own;
  };
  return new Proxy({}, {
    get: (_t, prop) => (prop !== 'from' ? base[prop]
      : (table: string) => (table === 'app_settings' ? settingsTable() : table === 'scheduled_notifications' ? ledgerTable()
        : failing.has(`table:${table}`) ? downTable() : base.from(table))),
  });
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** One run of the tick on Monday 30 November, at `hour`:`minute` in Israel. */
async function run(hour: number, minute = 0) {
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 30, hour - 2, minute)));
  (globalThis as { __db?: unknown }).__db = db();
  const res = await (await import('@/app/api/cron/tick/route')).GET(new Request('http://localhost/api/cron/tick'));
  const { errors } = (await res.json()) as { errors: { failed: Array<{ step: string }> } };
  return errors.failed.filter((f) => /not read/.test(f.step)).length; // the failures of this kind that the run reported
}
const RUNS = Array.from({ length: 12 }, (_, i) => i * 5);

/** The pushes of one stage so far: who got each one. */
const sends = (stage: string) => (h.calls as Array<[string, Array<{ athlete_id: string }>, { tag?: string }]>)
  .filter((c) => c[0] === 'sendPushLocalized' && c[2]?.tag === `${stage}:${WEEK}:2`)
  .map((c) => c[1].map((d) => d.athlete_id));
const marks = (stage: string) => ledger.filter((l) => l.tag === `${stage}:${WEEK}:2`).map((l) => l.count);

beforeEach(() => {
  Object.assign(h, newHarnessState());
  h.audience['all:'] = ['a1', 'a2', 'a3'];
  h.audience['group:g1'] = ['a1'];
  settings = { notif_approvals: { mode: 'team', days: {} } };
  failing = new Set();
  ledger = [];
  tables = {};
  quality.down = false;
  delete process.env.CRON_SECRET;
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each([['dayBefore', 8], ['eveningBefore', 18]] as const)('%s', (stage, hour) => {
  const choose = (o: object) => { settings.week_notif_overrides = { [WEEK]: { [`${stage}:2`]: o } }; };

  it('turned off this week, not readable at first: nothing goes out, then or later', async () => {
    choose({ off: true });
    failing.add('week_notif_overrides');
    await run(hour);
    expect(sends(stage)).toEqual([]);
    expect(marks(stage)).toEqual([]); // waiting, not "sent"
    failing.clear();
    await run(hour, 5);
    await run(hour, 10);
    expect(sends(stage)).toEqual([]);
    expect(marks(stage)).toEqual([0]);
  }, 30_000);

  it('moved to a later hour, not readable at its usual one: it goes at the chosen hour, once', async () => {
    choose({ hour: hour + 2 });
    failing.add('week_notif_overrides');
    await run(hour);
    failing.clear();
    await run(hour, 5);
    expect(sends(stage)).toEqual([]);
    await run(hour + 2);
    await run(hour + 2, 5);
    expect(sends(stage)).toHaveLength(1);
  }, 30_000);

  it('"don\'t send", not readable at first: nothing goes out', async () => {
    settings.notif_approvals = { mode: 'team', days: { [TEAM_DATE]: { status: 'skipped', by: 'A', at: 'T' } } };
    failing.add('notif_approvals');
    await run(hour);
    failing.clear();
    await run(hour, 5);
    expect(sends(stage)).toEqual([]);
    expect(marks(stage)).toEqual([]);
  }, 30_000);

  it('"don\'t send" is on file, and whether it is a quality day cannot be read: silent, in the last run too', async () => {
    settings.notif_approvals = { mode: 'quality', days: { [TEAM_DATE]: { status: 'skipped', by: 'A', at: 'T' } } };
    quality.down = true;
    for (const m of [0, 5, 55]) await run(hour, m);
    expect(sends(stage)).toEqual([]);
  }, 30_000);

  it('"don\'t send" was read earlier in the hour and cannot be read any more: silent, in the last run too', async () => {
    settings.notif_approvals = { mode: 'team', days: { [TEAM_DATE]: { status: 'skipped', by: 'A', at: 'T' } } };
    await run(hour);
    await run(hour, 5);
    failing.add('notif_approvals');
    await run(hour, 50);
    await run(hour, 55);
    expect(sends(stage)).toEqual([]);
    expect(marks(stage)).toEqual([]);
    expect(ledger.filter((l) => l.tag === `held:${stage}:${WEEK}:2:${hour}`)).toHaveLength(1); // noted once
  }, 30_000);

  it('moved to a later hour, which was read: the usual hour\'s note does not hold the chosen hour', async () => {
    choose({ hour: hour + 2 });
    await run(hour);
    failing.add('notif_approvals'); // the hour is readable, "don't send" is not
    await run(hour + 2);
    expect(sends(stage)).toEqual([]);
    await run(hour + 2, 55);
    expect(sends(stage)).toHaveLength(1);
  }, 30_000);

  it('moved to a later hour, and "don\'t send" was read in that hour: silent, in its last run too', async () => {
    choose({ hour: hour + 2 });
    settings.notif_approvals = { mode: 'team', days: { [TEAM_DATE]: { status: 'skipped', by: 'A', at: 'T' } } };
    await run(hour + 2);
    failing.add('notif_approvals');
    await run(hour + 2, 55);
    expect(sends(stage)).toEqual([]);
  }, 30_000);

  it('a note is never "already sent": not for the same push, nor for the other one', async () => {
    const other = stage === 'dayBefore' ? 'eveningBefore' : 'dayBefore';
    ledger = [{ tag: `held:${stage}:${WEEK}:2:${hour}`, count: 0 }, { tag: `held:${other}:${WEEK}:2:${hour}`, count: 0 }, { tag: `held:${stage}:2026-11-22:2:${hour}`, count: 0 }];
    await run(hour);
    expect(sends(stage)).toHaveLength(1);
  }, 30_000);

  it('"don\'t send" was read, and then taken back: the next run that can read sends', async () => {
    settings.notif_approvals = { mode: 'team', days: { [TEAM_DATE]: { status: 'skipped', by: 'A', at: 'T' } } };
    await run(hour);
    settings.notif_approvals = { mode: 'team', days: { [TEAM_DATE]: { status: 'approved', by: 'A', at: 'T' } } };
    await run(hour, 5);
    await run(hour, 10);
    expect(sends(stage)).toEqual([['a1', 'a2', 'a3']]);
  }, 30_000);

  it('a later hour was read, and cannot be read in the last run of the usual one: it still goes at the chosen hour, once', async () => {
    choose({ hour: hour + 2 });
    await run(hour);
    failing.add('week_notif_overrides');
    await run(hour, 55);
    expect(sends(stage)).toEqual([]);
    failing.clear();
    await run(hour + 2);
    expect(sends(stage)).toHaveLength(1);
  }, 30_000);

  it('nobody answered, and the quality day cannot be read: the answer is the same either way, so it goes on time', async () => {
    settings.notif_approvals = { mode: 'quality', days: {} };
    quality.down = true;
    await run(hour);
    expect(sends(stage)).toEqual([['a1', 'a2', 'a3']]);
  }, 30_000);

  it.each(['week_notif_overrides', 'notif_approvals'])('%s fails in every run of the hour: the regular push, once, in the last run', async (key) => {
    failing.add(key);
    for (const m of RUNS.slice(0, -1)) await run(hour, m);
    expect(sends(stage)).toEqual([]);
    await run(hour, 55);
    await run(hour + 1);
    expect(sends(stage)).toEqual([['a1', 'a2', 'a3']]);
    expect(marks(stage)).toEqual([3]);
  }, 60_000);

  it('no choice was made (found nothing, read fine): on time, and once in the hour', async () => {
    for (const m of [0, 5, 55]) await run(hour, m);
    expect(sends(stage)).toEqual([['a1', 'a2', 'a3']]);
  }, 30_000);

  it('sent, and then nothing can be read, the ledger included: no second push, not in the last run either', async () => {
    await run(hour);
    for (const k of ['week_notif_overrides', 'notif_approvals', 'ledger']) failing.add(k);
    await run(hour, 5);
    await run(hour, 55);
    expect(sends(stage)).toHaveLength(1);
    expect(marks(stage)).toHaveLength(1);
  }, 30_000);

  it('only the ledger cannot be read: it waits for a run that can', async () => {
    failing.add('ledger');
    await run(hour);
    expect(sends(stage)).toEqual([]);
    failing.clear();
    await run(hour, 5);
    await run(hour, 10);
    expect(sends(stage)).toHaveLength(1);
  }, 30_000);
});

describe('the Saturday story push', () => {
  const SATURDAY = '2026-12-05';
  const saturday = async (hour: number, minute = 0) => {
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 5, hour - 2, minute)));
    (globalThis as { __db?: unknown }).__db = db();
    await (await import('@/app/api/cron/tick/route')).GET(new Request('http://localhost/api/cron/tick'));
  };
  const stories = () => (h.calls as Array<[string, unknown, { tag?: string }]>).filter((c) => c[0] === 'sendPushLocalized' && c[2]?.tag === `report7:${SATURDAY}`).map((c) => c[1]);
  const storyMarks = () => ledger.filter((l) => l.tag === `report7:${SATURDAY}`).map((l) => l.count);
  beforeEach(() => {
    tables = {
      athletes: [{ id: 'a1' }],
      athlete_activities: [{ id: 'r1', athlete_id: 'a1', activity_type: 'running', start_time: '2026-12-03T06:00:00', distance: 10000, duration: 3000 }],
    };
  });

  it('turned off this week, not readable at first: nothing goes out, then or later', async () => {
    settings.week_notif_overrides = { [WEEK]: { weekStory: { off: true } } };
    failing.add('week_notif_overrides');
    await saturday(12);
    await saturday(12, 55); // not its last run: it may go out until 20:00
    expect(stories()).toEqual([]);
    expect(storyMarks()).toEqual([]);
    failing.clear();
    await saturday(13);
    await saturday(13, 5);
    expect(stories()).toEqual([]);
    expect(storyMarks()).toEqual([0]);
  }, 30_000);

  it('never readable: once, in the last run before 20:00', async () => {
    failing.add('week_notif_overrides');
    for (const [hr, m] of [[12, 0], [15, 55], [19, 50]]) await saturday(hr, m);
    expect(stories()).toEqual([]);
    await saturday(19, 55);
    await saturday(20);
    expect(stories()).toEqual([[dev('a1')]]);
    expect(storyMarks()).toEqual([1]);
  }, 30_000);

  it('the members were not read: it waits and is not marked, and the next run sends it once', async () => {
    failing.add('table:athletes');
    await saturday(12);
    expect(stories()).toEqual([]);
    expect(storyMarks()).toEqual([]);
    failing.clear();
    await saturday(12, 5);
    await saturday(12, 10);
    expect(stories()).toEqual([[dev('a1')]]);
    expect(storyMarks()).toEqual([1]);
  }, 30_000);

  it('no choice was made: at 12:00, once; the approvals are not its business', async () => {
    failing.add('notif_approvals');
    await saturday(12);
    await saturday(12, 5);
    expect(stories()).toEqual([[dev('a1')]]);
  }, 30_000);
});

it("this week's changes not read, and nothing due at the usual hours: the run reports it once and sends nothing", async () => {
  settings.week_notif_overrides = { [WEEK]: { 'dayBefore:2': { hour: 10 } } };
  expect(await run(10, 55)).toBe(0); // read: moved to 10:00, and it goes
  expect(sends('dayBefore')).toHaveLength(1);
  failing.add('week_notif_overrides');
  expect(await run(11)).toBe(1);
  expect(await run(18)).toBe(1); // the evening push is due and waits: said once, not twice
  expect(sends('dayBefore')).toHaveLength(1);
  expect(sends('eveningBefore')).toEqual([]);
  // The day after is nobody's day before: nothing to report.
  expect(await run(24 + 11)).toBe(0);
}, 30_000);

it('given to one pack, not readable at first: only that pack gets it, once', async () => {
  settings.week_notif_overrides = { [WEEK]: { 'dayBefore:2': { audience: 'g1' } } };
  failing.add('week_notif_overrides');
  await run(8);
  expect(sends('dayBefore')).toEqual([]);
  failing.clear();
  await run(8, 5);
  await run(8, 10);
  expect(sends('dayBefore')).toEqual([['a1']]);
}, 30_000);

it('who answered was not read: the evening push waits, so nobody who answered is asked again', async () => {
  tables.workout_attendance = [{ athlete_id: 'a1', attending: true, week_start_date: WEEK, day_of_week: 2 }];
  failing.add('table:workout_attendance');
  expect(await run(18)).toBe(1);
  expect(sends('eveningBefore')).toEqual([]);
  expect(marks('eveningBefore')).toEqual([]);
  failing.clear();
  await run(18, 5);
  await run(18, 10);
  expect(sends('eveningBefore')).toEqual([['a2', 'a3']]);
}, 30_000);

describe('09:00, the day before an event and before its registration closes', () => {
  const TOMORROW = '2026-12-01';
  const tags = () => (h.calls as Array<[string, Array<{ athlete_id: string }>, { tag?: string }]>)
    .filter((c) => c[0] === 'sendPushLocalized' && /^(eventReminder|regDeadline):/.test(String(c[2]?.tag)))
    .map((c) => [c[2].tag, c[1].map((d) => d.athlete_id)]);
  beforeEach(() => {
    const named = (f: unknown[][]) => (f.some((x) => x[0] === 'eq' && (x[1] === 'date' || x[1] === 'registration_deadline')) ? [{ id: 'e1', name: 'e1' }] : []);
    tables = { events: named, event_registrations: [{ event_id: 'e1', athlete_id: 'a1' }] } as never;
  });

  it('who registered was not read: nobody is told and nothing is marked; the next run tells each their own, once', async () => {
    failing.add('table:event_registrations');
    await run(9);
    expect(tags()).toEqual([]);
    expect(ledger.filter((l) => /^(eventReminder|regDeadline):/.test(l.tag))).toEqual([]);
    failing.clear();
    await run(9, 5);
    await run(9, 10); // this ledger answers a list of tags with "none": only the question about the one tag stops a second push
    expect(tags()).toEqual([[`eventReminder:e1:${TOMORROW}`, ['a1']], [`regDeadline:e1:${TOMORROW}`, ['a2', 'a3']]]);
  }, 30_000);

  it('sent, and then the ledger cannot be read: no second push', async () => {
    await run(9);
    failing.add('ledger');
    await run(9, 5);
    expect(tags()).toHaveLength(2);
  }, 30_000);
});

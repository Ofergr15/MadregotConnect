import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dev, fakeDb, newHarnessState } from './helpers/notifSenderHarness';

/**
 * R93-01: a manager turned this week's "day before" / "evening before" push off, gave it to one pack, moved it
 * or answered "don't send", and that choice cannot be READ when the push is due. The push then waits for the next
 * five-minute run and is not marked as sent; it never goes out against the choice. Read later the same day, it goes
 * then; not read before its window closes, the staff are told. The real route runs here,
 * run after run, on a ledger that remembers; the transport is a recording stand-in, so nothing is sent.
 */

const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
const quality = vi.hoisted(() => ({ down: false }));
const staff = vi.hoisted(() => ({ unsure: false }));
vi.mock('@/lib/notifications/staff', async (orig) => {
  const real = await orig<typeof import('@/lib/notifications/staff')>();
  return { ...real, notifyStaff: async (o: Parameters<typeof real.notifyStaff>[0]) => ({ ...(await real.notifyStaff(o)), ...(staff.unsure ? { failed: true as const } : {}) }) };
});
/** The send of a stage's push (`stage`) throws: before its first message left, or after it. */
const sending = vi.hoisted(() => ({ throws: null as null | 'before' | 'after', stage: 'dayBefore' }));
vi.mock('@/lib/push', async (orig) => {
  const push = (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h);
  return {
    ...push,
    sendPushLocalized: async (subs: Parameters<typeof push.sendPushLocalized>[0], build: (l: 'he' | 'en') => { tag?: string }, started?: () => void) => {
      const its = String(build('he').tag).startsWith(`${sending.stage}:`);
      if (its && sending.throws === 'before') throw new Error('push down');
      const out = await push.sendPushLocalized(subs, build);
      if (its && sending.throws === 'after') { started?.(); throw new Error('cut on the way'); }
      return out;
    },
  };
});
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', async () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/stories/gate', async (orig) => ({ ...(await orig<object>()), readStorySettings: async () => null, storyGateMany: async (_: string, ids: string[]) => new Set(ids) }));
vi.mock('@/lib/stories/instances', async (orig) => ({ ...(await orig<object>()), readInstances: async () => ({ map: new Map() }) }));
const sees = vi.hoisted(() => ({ down: false, not: [] as string[], asked: [] as unknown[] }));
vi.mock('@/lib/day-session/who-sees', () => ({
  whoOfTheseSees: async (_db: unknown, ids: string[], date: string, opts: unknown) => {
    sees.asked.push([date, opts]);
    if (sees.down) throw new Error('timeout');
    return ids.filter((id) => !sees.not.includes(id));
  },
}));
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
let ledger: Array<{ id?: string; tag: string; count: number }>;
let tables: Record<string, unknown[] | ((filters: unknown[]) => unknown[])>;
/** The next question to the ledger about this tag fails, and only that one. */
let failOnce: string | null = null;
/** What a run's try to take the push of `sending.stage` meets: the row is refused, or another run has just taken it (`rows`: what that run wrote). */
let claim: { error: { code: string; message: string }; rows?: string[] } | null = null;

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
    let count: number | null = null;
    let gone = false;
    const own: any = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'then') {
          if (!counts || !tag) return inner.then;
          const once = tag === failOnce;
          if (once) failOnce = null;
          const answer = once || failing.has('ledger') ? { count: null, error: DOWN } : { count: ledger.filter((l) => l.tag === tag).length, error: null };
          return (ok: any, no: any) => Promise.resolve(answer).then(ok, no);
        }
        return (...args: any[]) => {
          if (prop === 'insert' && failing.has('ledger write') && String(args[0]?.url).startsWith('#ledger:notSent:')) return Promise.resolve({ error: DOWN });
          if (prop === 'insert' && claim && String(args[0]?.url).startsWith(`#ledger:${sending.stage}:`)) {
            for (const t of claim.rows ?? []) ledger.push({ tag: t, count: 3 });
            return Promise.resolve({ error: claim.error });
          }
          if (prop === 'delete') gone = true;
          if (prop === 'eq' && args[0] === 'id' && gone) ledger = ledger.filter((l) => l.id !== args[1]);
          if (prop === 'select' && args[1]?.count) counts = true;
          if (prop === 'eq' && args[0] === 'url') tag = String(args[1]).replace('#ledger:', '');
          if (prop === 'insert' && String(args[0]?.url).startsWith('#ledger:')) ledger.push({ id: args[0].id, tag: args[0].url.slice(8), count: args[0].sent_count });
          // The count is written on the claimed row once the send is over (lib/cron/tick-ledger.ts).
          if (prop === 'update' && 'sent_count' in args[0]) count = args[0].sent_count;
          if (prop === 'eq' && args[0] === 'id' && count !== null) for (const l of ledger) if (l.id === args[1]) l.count = count;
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
/** Who of the staff was told that the stage's push went to nobody. */
const told = (stage: string) => (h.calls as Array<[string, Array<{ athlete_id: string }>, { tag?: string }]>)
  .filter((c) => c[0] === 'sendPushLocalized' && String(c[2]?.tag).startsWith(`push-not-sent-${stage}:`))
  .map((c) => c[1].map((d) => d.athlete_id));
const marks = (stage: string) => ledger.filter((l) => l.tag === `${stage}:${WEEK}:2`).map((l) => l.count);

beforeEach(() => {
  Object.assign(h, newHarnessState());
  h.audience['all:'] = ['a1', 'a2', 'a3'];
  h.audience['group:g1'] = ['a1'];
  settings = { notif_approvals: { mode: 'team', days: {} } };
  failing = new Set();
  ledger = [];
  failOnce = null;
  claim = null;
  Object.assign(sending, { throws: null, stage: 'dayBefore' });
  tables = {};
  quality.down = false;
  Object.assign(sees, { down: false, not: [], asked: [] });
  staff.unsure = false;
  delete process.env.CRON_SECRET;
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// Who gets the push is not read: the choice is known, and the push is still owed.
describe.each([
  ['dayBefore', 8, 13, 18, 'who has the practice'],
  ['eveningBefore', 18, 20, 21, 'who has the practice'],
  ['eveningBefore', 18, 20, 21, 'who answered already'],
] as const)('%s, %i:00: its people are not read', (stage, hour, moved, end, what) => {
  const down = (on: boolean) => {
    if (what === 'who has the practice') sees.down = on;
    else if (on) failing.add('table:workout_attendance'); else failing.delete('table:workout_attendance');
  };
  const note = `unread:${stage}:${WEEK}:2:${hour}`;
  const wholeHour = async () => {
    down(true); await run(hour); await run(hour, 55); down(false);
    expect(sends(stage)).toEqual([]); expect(marks(stage)).toEqual([]);
    expect(ledger.map((l) => l.tag)).toContain(note);
  };

  it('one run of the hour: the next run of the hour sends it, and the note sends no second one', async () => {
    down(true);
    await run(hour);
    expect(ledger.map((l) => l.tag)).toContain(note);
    down(false);
    for (const [h2, m] of [[hour, 5], [hour, 10], [hour + 1, 0], [end - 1, 55], [end, 0]]) await run(h2, m);
    expect(sends(stage)).toEqual([['a1', 'a2', 'a3']]);
  }, 30_000);
  it('the whole hour: the first run that can read sends it, once', async () => {
    await wholeHour();
    for (const m of [0, 5]) await run(hour + 1, m);
    await run(hour + 2);
    expect(sends(stage)).toEqual([['a1', 'a2', 'a3']]);
    expect(marks(stage)).toEqual([3]);
  }, 30_000);
  it.each([
    ['off this week', () => { settings.week_notif_overrides = { [WEEK]: { [`${stage}:2`]: { off: true } } }; }],
    ['"don\'t send"', () => { settings.notif_approvals = { mode: 'team', days: { [TEAM_DATE]: { status: 'skipped', by: 'A', at: 'T' } } }; }],
    ['off for good', () => { settings.reminder_config = { [stage]: { enabled: false, hour } }; }],
  ])('the whole hour, and then it is turned off (%s): nothing goes out', async (_n, off) => {
    await wholeHour();
    off();
    await run(hour + 1);
    await run(end - 1, 55);
    expect(sends(stage)).toEqual([]);
  }, 30_000);
  it('the whole hour, and then it is moved later: it goes at the new hour, once, and not before', async () => {
    await wholeHour();
    settings.week_notif_overrides = { [WEEK]: { [`${stage}:2`]: { hour: moved } } };
    for (const h2 of [hour + 1, moved - 1]) await run(h2, 30);
    expect(sends(stage)).toEqual([]);
    await run(moved);
    await run(moved, 5);
    expect(sends(stage)).toHaveLength(1);
  }, 30_000);
  it('until its window closed: nobody gets it after that, and the staff are told, once', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    await wholeHour();
    await run(end);
    await run(end, 5);
    expect(sends(stage)).toEqual([]);
    expect(told(stage)).toEqual([['staff1']]);
  }, 30_000);
});

describe('both pushes fall in 18:00, and the people of the first are not read', () => {
  const notes = () => ledger.map((l) => l.tag).filter((t) => t.startsWith('unread:') && t.endsWith(':18')).sort();
  const both = [`unread:dayBefore:${WEEK}:2:18`, `unread:eveningBefore:${WEEK}:2:18`];
  beforeEach(() => { settings.week_notif_overrides = { [WEEK]: { 'dayBefore:2': { hour: 18 } } }; sees.down = true; });

  it('one run: both are noted, and each goes once, whatever runs come after', async () => {
    await run(18);
    expect(notes()).toEqual(both);
    expect([...sends('dayBefore'), ...sends('eveningBefore')]).toEqual([]);
    sees.down = false;
    for (const [h2, m] of [[18, 5], [18, 10], [19, 0], [20, 55], [21, 0]]) await run(h2, m);
    expect(sends('dayBefore')).toEqual([['a1', 'a2', 'a3']]);
    expect(sends('eveningBefore')).toEqual([['a1', 'a2', 'a3']]);
  }, 30_000);
  it('the whole hour: the evening push goes in the first run that can read, once; the other one is over, and the staff are told once', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    await run(18); await run(18, 55);
    sees.down = false;
    for (const [h2, m] of [[19, 0], [19, 5], [20, 0], [21, 0]]) await run(h2, m);
    expect(sends('eveningBefore')).toEqual([['a1', 'a2', 'a3']]);
    expect(marks('eveningBefore')).toEqual([3]);
    expect(sends('dayBefore')).toEqual([]);
    expect(told('dayBefore')).toEqual([['staff1']]);
    expect(told('eveningBefore')).toEqual([]);
  }, 30_000);
  it.each([
    ['off this week', () => { settings.week_notif_overrides = { [WEEK]: { 'dayBefore:2': { hour: 18 }, 'eveningBefore:2': { off: true } } }; }],
    ['"don\'t send"', () => { settings.notif_approvals = { mode: 'team', days: { [TEAM_DATE]: { status: 'skipped', by: 'A', at: 'T' } } }; }],
    ['off for good', () => { settings.reminder_config = { eveningBefore: { enabled: false, hour: 18 } }; }],
  ])('the whole hour, and then the evening push is off (%s): it does not go out', async (_n, off) => {
    await run(18); await run(18, 55);
    sees.down = false;
    off();
    await run(19); await run(20, 55);
    expect(sends('eveningBefore')).toEqual([]);
  }, 30_000);
  it('the evening push is due at another hour, or off for good: no note about it', async () => {
    settings.week_notif_overrides = { [WEEK]: { 'dayBefore:2': { hour: 18 }, 'eveningBefore:2': { hour: 20 } } };
    await run(18);
    settings = { ...settings, week_notif_overrides: { [WEEK]: { 'dayBefore:2': { hour: 18 } } }, reminder_config: { eveningBefore: { enabled: false, hour: 18 } } };
    await run(18, 5);
    expect(new Set(notes())).toEqual(new Set([both[0]]));
  }, 30_000);
});

describe('both pushes fall in 18:00, and the first one does not go through', () => {
  const eveningNote = `unread:eveningBefore:${WEEK}:2:18`;
  const everybody = [['a1', 'a2', 'a3']];
  const AFTER = [[18, 5], [18, 10], [19, 0], [19, 5], [20, 55], [21, 0]] as const;
  beforeEach(() => { settings.week_notif_overrides = { [WEEK]: { 'dayBefore:2': { hour: 18 } } }; });
  const break_ = (how: string) => {
    if (how === 'its row is not written') claim = { error: DOWN };
    else sending.throws = how === 'the send throws before the first message' ? 'before' : 'after';
  };
  const mend = () => { claim = null; sending.throws = null; };

  describe.each([
    ['its row is not written', 0],
    ['the send throws before the first message', 0],
    ['the send throws on the way', 1],
  ] as const)('%s', (how, reached) => {
    it('one run: the evening push is noted, and each goes once, whatever runs come after', async () => {
      break_(how);
      await run(18);
      expect(ledger.map((l) => l.tag)).toContain(eveningNote);
      expect(sends('dayBefore')).toHaveLength(reached);
      expect(sends('eveningBefore')).toEqual([]);
      mend();
      for (const [h2, m] of AFTER) await run(h2, m);
      expect(sends('dayBefore')).toEqual(everybody);
      expect(sends('eveningBefore')).toEqual(everybody);
    }, 30_000);
    it('the last run of the hour: the evening push goes in the next one, once', async () => {
      break_(how);
      await run(18, 55);
      mend();
      for (const [h2, m] of AFTER.slice(2)) await run(h2, m);
      expect(sends('eveningBefore')).toEqual(everybody);
      expect(marks('eveningBefore')).toEqual([3]);
      expect(sends('dayBefore')).toHaveLength(reached);
    }, 30_000);
    it('and then the evening push is turned off: it does not go out', async () => {
      break_(how);
      await run(18, 55);
      mend();
      settings.week_notif_overrides = { [WEEK]: { 'dayBefore:2': { hour: 18 }, 'eveningBefore:2': { off: true } } };
      await run(19); await run(20, 55);
      expect(sends('eveningBefore')).toEqual([]);
    }, 30_000);
    it('the evening push is due at another hour: no note about it', async () => {
      settings.week_notif_overrides = { [WEEK]: { 'dayBefore:2': { hour: 18 }, 'eveningBefore:2': { hour: 20 } } };
      break_(how);
      await run(18);
      expect(ledger.map((l) => l.tag)).not.toContain(eveningNote);
    }, 30_000);
  });

  it('another run has just taken it and sends both: this one leaves a note, and nothing goes twice', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    claim = { error: { code: '23505', message: 'duplicate key' }, rows: [`dayBefore:${WEEK}:2`, `eveningBefore:${WEEK}:2`] };
    await run(18);
    claim = null;
    for (const [h2, m] of AFTER) await run(h2, m);
    expect([...sends('dayBefore'), ...sends('eveningBefore')]).toEqual([]);
    expect([...told('dayBefore'), ...told('eveningBefore')]).toEqual([]);
  }, 30_000);
});

describe.each([['dayBefore', 8, 18], ['eveningBefore', 18, 21]] as const)('%s, %i:00: it does not go through in the last run of its hour', (stage, hour, end) => {
  const broken = async (how: string, at: Array<[number, number]>) => {
    sending.stage = stage;
    if (how === 'its row is not written') claim = { error: DOWN }; else sending.throws = how === 'the send throws before the first message' ? 'before' : 'after';
    for (const [h2, m] of at) await run(h2, m);
    claim = null; sending.throws = null;
  };
  const LATER = [[hour + 1, 0], [hour + 1, 5], [end - 1, 55], [end, 0], [end, 5]] as const;

  it.each(['its row is not written', 'the send throws before the first message'])('%s: it goes in the next run, once', async (how) => {
    tables = { athletes: [{ id: 'staff1' }] };
    await broken(how, [[hour, 50], [hour, 55]]);
    expect(sends(stage)).toEqual([]);
    for (const [h2, m] of LATER) await run(h2, m);
    expect(sends(stage)).toHaveLength(1);
    expect(marks(stage)).toHaveLength(1);
    expect(told(stage)).toEqual([]);
  }, 30_000);
  it('the send throws on the way: nobody gets it again, and the staff are not told that nobody got it', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    await broken('the send throws on the way', [[hour, 55]]);
    for (const [h2, m] of LATER) await run(h2, m);
    expect(sends(stage)).toHaveLength(1);
    expect(told(stage)).toEqual([]);
  }, 30_000);
  it('another run has just taken it: nothing goes from this one, then or later', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    sending.stage = stage;
    claim = { error: { code: '23505', message: 'duplicate key' }, rows: [`${stage}:${WEEK}:2`] };
    await run(hour, 55);
    claim = null;
    for (const [h2, m] of LATER) await run(h2, m);
    expect(sends(stage)).toEqual([]);
    expect(told(stage)).toEqual([]);
  }, 30_000);
  it('and then it is turned off: it does not go out', async () => {
    await broken('its row is not written', [[hour, 55]]);
    settings.week_notif_overrides = { [WEEK]: { [`${stage}:2`]: { off: true } } };
    for (const [h2, m] of LATER) await run(h2, m);
    expect(sends(stage)).toEqual([]);
  }, 30_000);
  it('until its window closed: the staff are told, once', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    await broken('its row is not written', [[hour, 55], [end - 1, 55]]);
    await run(end); await run(end, 5);
    expect(sends(stage)).toEqual([]);
    expect(told(stage)).toEqual([['staff1']]);
  }, 30_000);
});

it('both pushes are missed: the staff hear of each by its name', async () => {
  tables = { athletes: [{ id: 'staff1' }] };
  settings.week_notif_overrides = { [WEEK]: { 'dayBefore:2': { hour: 18 } } };
  sees.down = true;
  await run(18, 55);
  await run(21);
  const titles = (h.calls as Array<[string, unknown, { tag?: string; title: string }, { title: string }]>)
    .filter((c) => c[0] === 'sendPushLocalized' && String(c[2]?.tag).startsWith('push-not-sent-')).map((c) => [c[2].title, c[3].title]);
  expect(titles).toEqual([
    ['⚠️ תזכורת "יום לפני" ליום שלישי לא נשלחה', '⚠️ The "day before" reminder for Tuesday wasn\'t sent'],
    ['⚠️ תזכורת "ערב לפני" ליום שלישי לא נשלחה', '⚠️ The "evening before" reminder for Tuesday wasn\'t sent'],
  ]);
}, 30_000);

it('eveningBefore: whoever answered while its people were not read is not asked', async () => {
  sees.down = true;
  await run(18);
  await run(18, 55);
  sees.down = false;
  tables = { workout_attendance: [{ athlete_id: 'a1', attending: true }] };
  await run(19);
  expect(sends('eveningBefore')).toEqual([['a2', 'a3']]);
}, 30_000);

it('the staff message is true for both reasons, and no longer than it was', async () => {
  const { pushNotSentCopy } = await import('@/lib/notifications/copy');
  const he = pushNotSentCopy('he', { day: 2 }).body;
  const en = pushNotSentCopy('en', { day: 2 }).body;
  expect(he).toBe('לא הצלחנו לקרוא את הנתונים שלה, ולכן היא לא יצאה לאף אחד. אפשר לשלוח הודעה במקומה');
  expect(en).toBe("We couldn't read what it needed, so it went to nobody. You can send a message instead");
  expect(pushNotSentCopy('he', { day: null }).body).toBe(he);
});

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
    expect(ledger.filter((l) => l.tag === `unread:${stage}:${WEEK}:2:${hour}`)).toHaveLength(1); // noted once
    failing.clear();
    await run(hour + 1); // read again: still "don't send"
    expect(sends(stage)).toEqual([]);
  }, 30_000);

  it('moved to a later hour, and "don\'t send" cannot be read in that hour: it waits there too, and goes when it can be read', async () => {
    choose({ hour: hour + 1 });
    await run(hour);
    failing.add('notif_approvals'); // the hour is readable, "don't send" is not
    await run(hour + 1);
    await run(hour + 1, 55);
    expect(sends(stage)).toEqual([]);
    failing.clear();
    await run(hour + 2);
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
    ledger = [`${stage}:${WEEK}:2:${hour}`, `${other}:${WEEK}:2:${hour}`, `${stage}:2026-11-22:2:${hour}`].map((t) => ({ tag: `unread:${t}`, count: 0 }));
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

  it.each(['week_notif_overrides', 'notif_approvals', 'reminder_config'])('%s fails in every run of the hour: nothing goes out, and the first run that can read sends it, once', async (key) => {
    failing.add(key);
    for (const m of RUNS) await run(hour, m);
    expect(sends(stage)).toEqual([]);
    expect(marks(stage)).toEqual([]);
    failing.clear();
    await run(hour + 1);
    await run(hour + 1, 5);
    expect(sends(stage)).toEqual([['a1', 'a2', 'a3']]);
    expect(marks(stage)).toEqual([3]);
  }, 60_000);

  it.each([['off', { off: true }, []], ['one pack', { audience: 'g1' }, [['a1']]]] as const)('not read for the whole hour, and then read as "%s": what was chosen is kept', async (_n, o, want) => {
    // The evening push reads who is in the pack from `athletes`; the day-before push from the audience.
    tables = { athletes: (filters: unknown[]) => (JSON.stringify(filters).includes('["eq","group_id","g1"]') ? [{ id: 'a1' }] : []) };
    choose(o);
    failing.add('week_notif_overrides');
    await run(hour);
    await run(hour, 55);
    failing.clear();
    await run(hour + 1);
    await run(hour + 1, 5);
    expect(sends(stage)).toEqual(want);
    expect(marks(stage)).toHaveLength(1);
  }, 30_000);

  it('moved EARLIER, and not read in that hour: it goes in the first run that can read', async () => {
    choose({ hour: hour - 1 });
    failing.add('week_notif_overrides');
    await run(hour - 1);
    failing.clear();
    await run(hour);
    await run(hour, 5);
    expect(sends(stage)).toHaveLength(1);
  }, 30_000);

  it('turned off for good in the settings, which cannot be read: nothing goes out', async () => {
    settings.reminder_config = { [stage]: { enabled: false, hour } };
    failing.add('reminder_config');
    await run(hour);
    failing.clear();
    await run(hour, 5);
    await run(hour + 1);
    expect(sends(stage)).toEqual([]);
  }, 30_000);

  it('a run that was missed for another reason is not caught up: only a note about this push and hour does that', async () => {
    await run(hour + 1);
    expect(sends(stage)).toEqual([]);
  }, 30_000);

  it.each([['still not read', false], ['read again too late', true]])('not read until the window closed (%s): nobody gets it, and the staff are told, once', async (_n, back) => {
    tables = { athletes: [{ id: 'staff1' }] };
    failing.add('week_notif_overrides');
    await run(hour);
    await run(hour, 55);
    expect(told(stage)).toEqual([]);
    if (back) failing.clear();
    await run(21);
    await run(21, 5);
    expect(sends(stage)).toEqual([]);
    expect(told(stage)).toEqual([['staff1']]);
  }, 30_000);

  it('"don\'t send" was read in its hour, and nothing can be read at night: no false alarm', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    settings.notif_approvals = { mode: 'team', days: { [TEAM_DATE]: { status: 'skipped', by: 'A', at: 'T' } } };
    await run(hour);
    failing.add('notif_approvals');
    await run(21);
    expect(told(stage)).toEqual([]);
  }, 30_000);

  const dontSend = () => { settings.notif_approvals = { mode: 'team', days: { [TEAM_DATE]: { status: 'skipped', by: 'A', at: 'T' } } }; };
  const reset = () => { settings.notif_approvals = { mode: 'team', days: {} }; };

  it.each([['not read, then read', [true, false]], ['read, then not read', [false, true]]] as const)('"don\'t send" (%s in its hour), taken back an hour later: nothing goes out late', async (_n, order) => {
    dontSend();
    for (const [i, down] of order.entries()) {
      if (down) failing.add('notif_approvals'); else failing.clear();
      await run(hour, i * 5);
    }
    failing.clear();
    reset();
    await run(hour + 1);
    expect(sends(stage)).toEqual([]);
  }, 30_000);

  it('"don\'t send" was read after a run that could not, and nothing can be read at night: nobody is told', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    dontSend();
    failing.add('notif_approvals');
    await run(hour);
    failing.clear();
    await run(hour, 5);
    failing.add('notif_approvals');
    await run(21);
    expect(told(stage)).toEqual([]);
  }, 30_000);

  it('off for good, read after a run that could not, and turned on an hour later: nothing goes out late', async () => {
    settings.reminder_config = { [stage]: { enabled: false, hour } };
    failing.add('reminder_config');
    await run(hour);
    failing.clear();
    await run(hour, 5);
    settings.reminder_config = { [stage]: { enabled: true, hour } };
    await run(hour + 1);
    expect(sends(stage)).toEqual([]);
  }, 30_000);

  it('a later hour was read after a run that could not, and then moved back: nothing goes out late', async () => {
    choose({ hour: hour + 2 });
    failing.add('week_notif_overrides');
    await run(hour);
    failing.clear();
    await run(hour, 5);
    delete settings.week_notif_overrides;
    await run(hour + 1);
    expect(sends(stage)).toEqual([]);
  }, 30_000);

  it('owed from an hour that was not read, and the ledger fails once when it is looked up: the run after that sends it', async () => {
    failing.add('week_notif_overrides');
    for (const m of [0, 55]) await run(hour, m);
    failing.clear();
    failOnce = `unread:${stage}:${WEEK}:2:${hour}`;
    await run(hour + 1);
    expect(failOnce).toBeNull(); // it was asked, and failed
    expect(sends(stage)).toEqual([]);
    expect(ledger.filter((l) => l.tag.startsWith(`read:${stage}:`))).toEqual([]);
    await run(hour + 1, 5);
    await run(hour + 1, 10);
    expect(sends(stage)).toHaveLength(1);
  }, 30_000);

  it('the settings themselves are not read all day: nobody is told, the push may be off for good', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    failing.add('reminder_config');
    await run(hour);
    await run(21);
    expect(told(stage)).toEqual([]);
    expect(sends(stage)).toEqual([]);
  }, 30_000);

  it('the ledger is read but takes no row: the staff are not told on every run, and once when it does', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    failing.add('week_notif_overrides');
    await run(hour);
    failing.add('ledger write');
    await run(21);
    await run(21, 5);
    expect(told(stage)).toEqual([]);
    failing.delete('ledger write');
    await run(21, 10);
    await run(21, 15);
    expect(told(stage)).toEqual([['staff1']]);
  }, 30_000);

  it('the staff message reached a phone, and somebody else may not have heard: not again on every run', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    failing.add('week_notif_overrides');
    await run(hour);
    staff.unsure = true;
    await run(21);
    await run(21, 5);
    expect(told(stage)).toHaveLength(1);
  }, 30_000);

  it('not read until the window closed, and then read as "off": there is nothing to tell', async () => {
    tables = { athletes: [{ id: 'staff1' }] };
    choose({ off: true });
    failing.add('week_notif_overrides');
    await run(hour);
    failing.clear();
    await run(21);
    expect(told(stage)).toEqual([]);
  }, 30_000);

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

  it('never readable: it goes to nobody, and at 20:00 the staff are told, once', async () => {
    failing.add('week_notif_overrides');
    for (const [hr, m] of [[12, 0], [15, 55], [19, 55], [20, 0], [20, 5]]) await saturday(hr, m);
    expect(stories()).toEqual([]);
    expect(storyMarks()).toEqual([]);
    expect(told('report7')).toEqual([['a1']]);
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

it.each([['dayBefore', 8], ['eveningBefore', 18]] as const)('%s asks only who has the practice; while that is not read nobody is asked, and the next run asks once', async (stage, hour) => {
  sees.not = ['a2'];
  sees.down = true;
  expect(await run(hour)).toBe(1);
  expect(sends(stage)).toEqual([]);
  expect(marks(stage)).toEqual([]);
  sees.down = false;
  await run(hour, 5);
  await run(hour, 10);
  expect(sends(stage)).toEqual([['a1', 'a3']]);
  expect(sees.asked).toEqual([[TEAM_DATE, { practice: true }], [TEAM_DATE, { practice: true }]]);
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

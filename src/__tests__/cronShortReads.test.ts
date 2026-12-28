// One database read that hangs may not take the 60 s a cron lives. Which reads give up after 8 s and which keep 30 s, over the
// REAL client, routes and send path; only the network and the clock are made up. Synthetic people only, and nothing is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The routes are read in here, before any test's time limit starts: they bring most of the server with them.
import { GET as notificationsRoute } from '@/app/api/cron/notifications/route';
import { GET as tickRoute } from '@/app/api/cron/tick/route';
import { COACH_ID } from '@/lib/constants';
import { localesForAthletes, sendPushDetailed, sendPushLocalized } from '@/lib/push';
import { PeopleNotRead } from '@/lib/notifications/people-not-read';
import { deferredStillEligible } from '@/lib/notifications/quiet-deferred';
import { setPushDryRun } from '@/lib/push-dry-run';
import { resetObservations } from '@/lib/supabase/observe';
import { createServerClient } from '@/lib/supabase/server';
import { REMINDER_KIND } from '@/lib/survey-reminders';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn(), captureException: vi.fn(), withMonitor: (_n: string, fn: () => unknown) => fn() }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/sentry/cron', () => ({ monitorCron: (_n: string, fn: unknown) => fn }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => unified.on }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));
vi.mock('@/lib/day-session/who-sees', () => ({ whoOfTheseSees: async (_db: unknown, ids: string[]) => ids })); // its own test: daySessionWhoSees
vi.mock('@/lib/notifications/quiet-deferred', async (orig) => { const real = await orig<typeof import('@/lib/notifications/quiet-deferred')>(); return { ...real, deferredStillEligible: vi.fn(real.deferredStillEligible) }; });
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
const unified = vi.hoisted(() => ({ on: false }));

const SHORT = 8_000;
const LONG = 30_000;
/** Noon in Israel. By the real clock every push of this file was held from 22:00 to 07:00, the members' quiet hours. */
const NOON = new Date('2026-10-18T09:00:00Z');
type Call = { method: string; table: string; query: string; body: string; ms: number };
let calls: Call[];
let hangs: (c: Call) => boolean;
let answer: (c: Call, url: URL, init: RequestInit) => unknown;
/** What each phone got: whose it is, and the number on the icon. */
let phones: Array<{ who: string; badge: number }>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  calls = []; phones = []; hangs = () => false; answer = () => []; unified.on = false;
  resetObservations();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.example.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'key');
  for (const k of ['SUPABASE_DB_TIMEOUT_MS', 'DB_SHORT_READ_MS', 'DB_REPEAT_AFTER_TIMEOUT', 'CRON_SECRET']) vi.stubEnv(k, undefined);
  // The time limits as they are asked for. The call that is made next is the one it was asked for; a limit ends only for a call
  // that hangs, and at once: the made-up clock moves by the whole of it, and no real time passes.
  let asked = 0;
  let limit = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { asked = ms; limit = new AbortController(); return limit.signal; });
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const c = { method: init.method ?? 'GET', table: url.pathname.split('/').at(-1)!, query: decodeURIComponent(url.search), body: String(init.body ?? ''), ms: asked };
    calls.push(c);
    if (hangs(c)) {
      const mine = limit;
      vi.setSystemTime(Date.now() + c.ms);
      await new Promise((_ok, no) => {
        init.signal!.addEventListener('abort', () => no(init.signal!.reason));
        mine.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      });
    }
    const body = answer(c, url, init);
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'content-range': `*/${Array.isArray(body) ? body.length : 0}` } });
  });
  setPushDryRun((d) => { phones.push({ who: d.athleteId, badge: JSON.parse(d.body).badge }); return { ok: true }; });
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { setPushDryRun(null); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const waited = (table: string, query = '') => [...new Set(calls.filter((c) => c.table === table && c.query.includes(query) && ['GET', 'HEAD'].includes(c.method)).map((c) => c.ms))];

describe('the client with shortReads', () => {
  const short = () => createServerClient({ shortReads: true });
  it('a read gives up after the short time, one call; a write and an rpc keep theirs', async () => {
    hangs = () => true;
    for (const run of [
      () => short().from('athletes').select('id'),
      () => short().from('athletes').select('id', { count: 'exact', head: true }),
      () => short().from('athletes').insert({ id: 'a' }),
      () => short().from('athletes').update({ name: 'x' }).eq('id', 'a').select('id'),
      () => short().from('athletes').delete().eq('id', 'a'),
      () => short().rpc('claim', { p: 1 }),
      () => createServerClient().from('athletes').select('id'),
    ]) expect((await run()).error).toBeTruthy();
    expect(calls.map((c) => [c.method, c.ms])).toEqual([['GET', SHORT], ['HEAD', SHORT], ['POST', LONG], ['PATCH', LONG], ['DELETE', LONG], ['POST', LONG], ['GET', LONG]]);
  });
  it.each(['-1', '0', '999', '1500.5', 'x', ''])('DB_SHORT_READ_MS=%j is not used: 8 s', async (value) => {
    vi.stubEnv('DB_SHORT_READ_MS', value);
    expect((await short().from('athletes').select('id')).error).toBeNull();
    expect(calls.map((c) => c.ms)).toEqual([SHORT]);
  });
  it('never makes a read wait longer than the ordinary time, and DB_SHORT_READ_MS brings that back', async () => {
    vi.stubEnv('SUPABASE_DB_TIMEOUT_MS', '5000');
    await short().from('athletes').select('id');
    vi.stubEnv('SUPABASE_DB_TIMEOUT_MS', undefined);
    vi.stubEnv('DB_SHORT_READ_MS', '30000');
    await short().from('athletes').select('id');
    expect(calls.map((c) => c.ms)).toEqual([5_000, LONG]);
  });
});

/** The rows of `scheduled_notifications`, as PostgREST answers: a PATCH changes a row only while every `eq` of it holds. */
let table: Array<Record<string, unknown>>;
function notifications(url: URL, init: RequestInit): unknown {
  if (init.method === 'POST') { const b = JSON.parse(String(init.body));
    if (b.id && table.some((r) => r.id === b.id)) return new Response(JSON.stringify({ code: '23505', message: 'duplicate key' }), { status: 409 });
    table.push(...(Array.isArray(b) ? b : [b])); return []; }
  const hit = table.filter((r) => [...url.searchParams].every(([k, v]) => !v.startsWith('eq.') || String(r[k]) === v.slice(3)) && (!url.searchParams.has('next_run_at') || r.next_run_at != null));
  if (url.searchParams.get('order')?.startsWith('next_run_at')) hit.sort((a, b) => String(a.next_run_at).localeCompare(String(b.next_run_at)));
  if (init.method === 'PATCH') for (const r of hit) Object.assign(r, JSON.parse(String(init.body)));
  return hit;
}
const device = { id: 's1', endpoint: 'e', p256dh: 'k', auth: 'a', athlete_id: 'a1' };
/** A club of one, who may have switched something off. */
const club = (person: Record<string, unknown> = {}) => (c: Call, url: URL, init: RequestInit): unknown => {
  if (c.table === 'scheduled_notifications') return notifications(url, init);
  if (c.table === 'push_subscriptions') return [device];
  if (c.table === 'athletes') return [{ id: 'a1', status: 'active', role: 'athlete', group_id: 'g1', last_seen_at: '2026-10-01T00:00:00Z', ...person }];
  if (c.table === 'surveys') return [{ closes_at: null }];
  return [];
};
const people = (c: Call) => c.table === 'athletes' && c.query.includes(`coach_id=eq.${COACH_ID}`);

describe('the notifications job', () => {
  const DUE = '2026-10-18T05:00:00.000Z';
  const row = (id: string, more: object = {}) => ({ id, kind: 'custom', status: 'scheduled', schedule_type: 'once_at', next_run_at: DUE, last_sent_at: null, sent_count: 0, audience_type: 'all', audience_id: null, title_he: 'x', body_he: 'y', ...more });
  const scan = async () => notificationsRoute(new Request('http://x/api/cron/notifications')) as Promise<Response>;

  it('what is due hangs: 8 s, nothing is claimed', async () => {
    table = [row('n1')]; answer = club();
    hangs = (c) => c.table === 'scheduled_notifications' && c.method === 'GET';
    expect((await scan()).status).toBe(500);
    expect(calls.map((c) => [c.method, c.ms])).toEqual([['GET', SHORT]]);
    expect(table[0].status).toBe('scheduled');
  });

  it('the approval of group sends (item 142, off): read after the rows that are due, and short', async () => {
    table = [row('n1')]; answer = club();
    await scan();
    const mine = calls.filter((c) => c.table === 'app_settings' && c.query.includes('send_approval'));
    expect(mine.map((c) => [c.method, c.ms])).toEqual([['GET', SHORT], ['GET', SHORT]]);
    expect(calls[0].table).toBe('scheduled_notifications');
    expect(table[0].status).toBe('sent');
    calls = [];
    const { readApprovalSwitch } = await vi.importActual<typeof import('@/lib/notifications/send-approval-switch')>('@/lib/notifications/send-approval-switch');
    expect(await readApprovalSwitch()).toBe(false);
    expect(calls.map((c) => [c.table, c.ms])).toEqual([['feature_enablements', SHORT]]);
  });

  it.each([['old sender', false], ['new sender', true]])('the people hang for one row (%s): 8 s, that row is given back, the next one goes out, and then the first, each once', async (_n, on) => {
    unified.on = on;
    table = [row('n1'), row('n2')]; answer = club();
    let once = true;
    hangs = (c) => people(c) && once && !(once = false);
    await scan();
    expect(waited('athletes', 'coach_id=')).toEqual([SHORT]);
    expect(table.map((r) => [r.id, r.status, r.sent_count])).toEqual([['n1', 'scheduled', 0], ['n2', 'sent', 1]]);
    expect(phones).toHaveLength(1);
    await scan(); await scan();
    expect(phones).toHaveLength(2);
    expect(table.map((r) => r.status)).toEqual(['sent', 'sent']);
  });

  it.each([['the poll', 'surveys'], ['who answered it', 'survey_responses']])("a poll's reminder and %s hangs: 8 s, given back, nobody is asked", async (_n, hung) => {
    table = [row('n1', { kind: REMINDER_KIND, survey_id: 'v1' })]; answer = club();
    hangs = (c) => c.table === hung;
    await scan();
    expect(waited(hung)).toEqual([SHORT]);
    expect(table[0]).toMatchObject({ status: 'scheduled', last_sent_at: null });
    expect(phones).toEqual([]);
  });

  const back = (c: Call) => c.method === 'PATCH' && c.body.includes('"status":"scheduled"');
  it.each([['the people', 'custom', people], ["who answered a poll", 'poll', (c: Call) => c.table === 'survey_responses']])('the database stalls for 18 s, over %s and the first 10 s of the give-back: the row is given back, and goes out once', async (_n, kind, what) => {
    table = [row('n1', kind === 'poll' ? { kind: REMINDER_KIND, survey_id: 'v1' } : {})]; answer = club();
    // A give-back that is given less than those 10 s never arrives.
    hangs = (c) => what(c) || (back(c) && c.ms <= 10_000);
    await scan();
    expect(calls.filter(back).map((c) => c.ms)).toEqual([LONG]);
    expect(table[0]).toMatchObject({ status: 'scheduled', next_run_at: DUE, last_sent_at: null, sent_count: 0 });
    expect(phones).toEqual([]);
    hangs = () => false;
    await scan(); await scan();
    expect(phones.map((p) => p.who)).toEqual(['a1']);
    expect(table[0]).toMatchObject({ sent_count: 1 });
  });

  it('everything after the claims hangs, three rows: every wait ends by 58 s, and the row there is no time for is not claimed', async () => {
    const t0 = Date.now();
    table = [row('n1'), row('n2'), row('n3')]; answer = club();
    hangs = (c) => people(c) || back(c);
    await scan();
    // 8 + 30, then 8 + the 12 that are left.
    expect(calls.filter(back).map((c) => c.ms)).toEqual([30_000, 12_000]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(57_000);
    expect(Date.now() - t0).toBeLessThan(59_000);
    expect(table[2]).toMatchObject({ id: 'n3', status: 'scheduled', last_sent_at: null });
    expect(calls.filter((c) => c.method === 'PATCH' && c.query.includes('n3'))).toEqual([]);
    expect(vi.mocked(console.warn).mock.calls.filter((a) => /left/.test(String(a[0])))).toEqual([['[cron/notifications] out of time, rows left for the next run: 1']]);
    hangs = () => false;
    await scan();
    expect(table[2]).toMatchObject({ status: 'sent', sent_count: 1 });
  });

  it('the oldest row goes first, and a row with no time is not taken', async () => {
    table = [row('new', { next_run_at: '2026-10-18T05:02:00.000Z' }), row('none', { next_run_at: null }), row('old'), row('mid', { next_run_at: '2026-10-18T05:01:00.000Z' })];
    answer = club();
    await scan();
    const read = calls.find((c) => c.table === 'scheduled_notifications' && c.method === 'GET')!;
    expect(read.query).toContain('order=next_run_at.asc');
    expect(read.query).toContain('next_run_at=lte.');
    expect(calls.filter((c) => c.method === 'PATCH' && c.body.includes('"status":"sent"')).map((c) => /[?&]id=eq\.(\w+)/.exec(c.query)![1])).toEqual(['old', 'mid', 'new']);
    expect(table.find((r) => r.id === 'none')).toMatchObject({ status: 'scheduled', last_sent_at: null });
  });

  it('a held row is given back in 5 s, as it was', async () => {
    table = [row('n1', { kind: 'quiet_deferred', created_by: 'quiet:training_before', audience_type: 'athlete', audience_id: 'a1', next_run_at: new Date(Date.now() - 60_000).toISOString() })];
    answer = club();
    vi.mocked(deferredStillEligible).mockRejectedValueOnce(new PeopleNotRead('made up'));
    await scan();
    expect(calls.filter(back).map((c) => c.ms)).toEqual([5_000]);
    expect(table[0].status).toBe('scheduled');
    expect(phones).toEqual([]);
  });

  it('the claim is a write: 30 s, one call, and a claim that hangs sends nothing', async () => {
    table = [row('n1')]; answer = club();
    hangs = (c) => c.method === 'PATCH';
    await scan();
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.ms)).toEqual([LONG]);
    expect(phones).toEqual([]);
  });
});

describe('a push that is on its way', () => {
  const send = () => sendPushLocalized([device], () => ({ title: 't', body: 'b', kind: 'custom', category: 'news' }));
  beforeEach(() => { table = []; answer = club(); });

  it.each([
    ['the number: the person', (c: Call) => c.query.includes('notifications_seen_at')],
    ['the number: what is unread', (c: Call) => c.table === 'scheduled_notifications'],
  ])('%s hangs: 8 s, and it goes out once', async (_n, what) => {
    let hung = null as Call | null;
    hangs = (c) => c.method === 'GET' && !hung && what(c) && !!(hung = c);
    expect((await send()).sent).toBe(1);
    expect(hung!.ms).toBe(SHORT);
    expect(phones).toEqual([{ who: 'a1', badge: 1 }]);
  });

  it('what decides whether it goes at all keeps 30 s: maintenance, muted, quiet hours, a second copy on one phone', async () => {
    await sendPushDetailed([device], { title: 't', body: 'b', kind: 'custom', category: 'news', badge: 1 });
    expect(calls.filter((c) => c.method === 'GET').map((c) => c.table)).toEqual(['app_settings', 'athletes', 'athletes', 'push_subscriptions']);
    expect(new Set(calls.map((c) => c.ms))).toEqual(new Set([LONG]));
  });

  it('the language keeps 30 s: it is written on inbox rows too', async () => {
    await localesForAthletes(['a1']);
    expect(calls.map((c) => [c.table, c.ms])).toEqual([['athletes', LONG]]);
  });

  it('and somebody who muted it does not get it while the number hangs', async () => {
    answer = club({ notification_prefs: { news: false } });
    hangs = (c) => c.ms === SHORT;
    expect((await send()).sent).toBe(0);
    expect(phones).toEqual([]);
  });
});

describe('the tick', () => {
  // Monday 08:00 in Israel, the day before a team day: its push is due.
  const tick = async (at: string) => {
    vi.setSystemTime(new Date(at));
    const res = await tickRoute(new Request('http://x/api/cron/tick')) as Response;
    return (await res.json()) as { fired: string[]; errors: { failed: Array<{ step: string }> } };
  };
  const TAG = 'dayBefore:2026-11-29:2';
  const setting = (key: string) => (c: Call) => c.table === 'app_settings' && c.query.includes(`key=eq.${key}`);
  const ledgerRow = (tag: string) => table.filter((r) => r.url === `#ledger:${tag}`);
  beforeEach(() => { table = []; answer = club(); });

  it.each([['the approvals', setting('notif_approvals')], ["this week's changes", setting('week_notif_overrides')], ['the people', people]])('%s hang: 8 s, the push waits, and goes out once when they are read', async (_n, what) => {
    let hung = null as Call | null;
    hangs = (c) => what(c) && !!(hung = c);
    expect((await tick('2026-11-30T06:00:00Z')).fired).toContain(`${TAG} → waits, not read`);
    expect(hung!.ms).toBe(SHORT);
    expect(ledgerRow(TAG)).toEqual([]);
    expect(phones).toEqual([]);
    hangs = () => false;
    await tick('2026-11-30T06:05:00Z');
    await tick('2026-11-30T06:10:00Z');
    expect(ledgerRow(TAG)).toHaveLength(1);
    expect(phones.map((p) => p.who)).toEqual(['a1']);
  }, 30_000);

  const NOTE = `unread:${TAG}:8`;
  const note = (c: Call) => c.method === 'POST' && c.body.includes(`#ledger:${NOTE}`);
  it('the people hang twice: the note is written without a read before it, and the second one is refused', async () => {
    hangs = people;
    await tick('2026-11-30T06:00:00Z');
    await tick('2026-11-30T06:05:00Z');
    expect(waited('scheduled_notifications', `#ledger:${NOTE}`)).toEqual([]);
    expect(calls.filter(note)).toHaveLength(2);
    expect(ledgerRow(NOTE)).toHaveLength(1);
  }, 30_000);

  it('the people hang and so does the note: the stage is not stopped by it, and the next run sends the push, once', async () => {
    hangs = (c) => people(c) || note(c);
    const r = await tick('2026-11-30T06:00:00Z');
    expect(calls.filter(note)).toHaveLength(1);
    expect(ledgerRow(NOTE)).toEqual([]);
    expect(r.fired).toContain(`${TAG} → waits, not read`);
    expect(r.errors.failed.map((f) => f.step).filter((s) => s.startsWith('stage stopped: day before'))).toEqual([]);
    hangs = () => false;
    await tick('2026-11-30T06:15:00Z');
    await tick('2026-11-30T06:20:00Z');
    expect(phones.map((p) => p.who)).toEqual(['a1']);
  }, 30_000);

  it('the ledger hangs: 8 s for a message that then waits, and nothing is claimed for it', async () => {
    // Monday 09:00: the sync check asks the ledger first.
    hangs = (c) => c.method === 'HEAD' && c.query.includes('sync-stalled');
    await tick('2026-11-30T07:00:00Z');
    expect(waited('scheduled_notifications', 'sync-stalled')).toEqual([SHORT]);
    expect(table.filter((r) => String(r.url).includes('sync-stalled'))).toEqual([]);
  }, 30_000);

  it('the reminder settings and the ledger of the due push itself keep 30 s, and so does every write', async () => {
    await tick('2026-11-30T06:00:00Z');
    expect(waited('app_settings', 'key=eq.reminder_config')).toEqual([LONG]);
    expect(waited('scheduled_notifications', `#ledger:${TAG}`)).toEqual([LONG]);
    expect(new Set(calls.filter((c) => !['GET', 'HEAD'].includes(c.method)).map((c) => c.ms))).toEqual(new Set([LONG]));
  }, 30_000);
});

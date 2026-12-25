// R134-04: a runner connects another Garmin account. The rows of the earlier one still said "on the watch", so the send
// after the connect found nothing missing and the site said "sent", while the new account was empty.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireAthlete: async () => ({ ok: true, user: { athleteId: 'a' } }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaff: async () => null }));
vi.mock('@/lib/encryption', () => ({ encrypt: (o: object) => JSON.stringify(o), decrypt: (s: string) => JSON.parse(s) }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => {}, deviceFromUa: () => 'test' }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/day-session/server', async (orig) => ({
  ...(await orig<object>()),
  readDaySession: async (date: string) => ({ setup: true, session: { id: 's', date, title: 'one day', publishedAt: '2026-12-20T00:00:00Z', steps: w.workout(5, '').steps } }),
}));

const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { storeGarminTokens } = await import('@/lib/data-sources/server');
const { storeGarminAuth } = await import('@/lib/garmin/store-auth');
const { GET: historyRoute } = await import('@/app/api/plans/history/route');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { garminAccountRef } = await import('@/lib/garmin/account-change');
const { EARLIER_ACCOUNT } = await import('@/lib/garmin/earlier-account');
const { reasonText } = await import('@/lib/day-session/watch-status');
const { sameOnWatch } = await import('@/lib/watch/changes');
const { POST: disconnectRoute } = await import('@/app/api/me/data-sources/disconnect/route');

let issued = 0;
/** What Garmin's token exchange answers: every token is new, and names its account. */
const tokens = (account: string | null) => {
  const claims = { jti: `t${++issued}`, iss: 'https://diauth.garmin.com', ...(account ? { garmin_guid: account } : {}) };
  return { oauth1: { oauth_token: `o${issued}` }, oauth2: { access_token: `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s` } };
};
const A = '0000000a-0000-4000-8000-000000000000', B = '0000000b-0000-4000-8000-000000000000';

const native = async (account: string | null) => {
  expect(await storeGarminTokens(w.client as never, 'a', tokens(account), 'sso-login', 'sso')).toBe('saved');
  return sendWaitingAfterReconnect('a');
};
const web = async (account: string | null) => {
  const r = await storeGarminAuth(new Request('https://x/api/garmin/ticket-auth'), w.client as never, { athleteId: 'a' }, { email: 'sso-login', tokens: tokens(account) });
  return r.ok ? r.watchResent : -1;
};
const disconnect = async () => {
  const res = await disconnectRoute(new Request('https://x/api/me/data-sources/disconnect', { method: 'POST', body: JSON.stringify({ provider: 'garmin' }) }));
  expect(res.status).toBe(200);
  expect(w.tables.athletes[0].garmin_auth).toBeNull();
};
const missing = async () => (await missingForAthletes([w.tables.athletes[0] as never], WEEK, dateOf(3), w.client as never)).get('a')!.missing;
const rows = () => w.tables.workout_deliveries.filter((r) => r.athlete_id === 'a');
const row = (id: string) => w.tables.workout_deliveries.find((r) => r.id === id)!;
const sent = () => onAccount().filter((x) => !x.includes('קודם'));
/** The switch: a club row, or no row at all. */
const change = (on: boolean) => {
  w.tables.feature_enablements = on ? [{ feature: 'garmin_account_change', scope_type: 'club', scope_id: '*', enabled: true }] : [];
};
let club: string;
/** The four rows of the club's week as they were sent to account A: Monday, today (Wednesday), Thursday, Saturday. */
let ids: string[];
let deleted: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  log = vi.spyOn(console, 'info').mockImplementation(() => {});
  // Garmin deletes only what is on the connected account.
  const remove = FakeGarminClient.prototype.deleteWorkout;
  deleted = vi.spyOn(FakeGarminClient.prototype, 'deleteWorkout').mockImplementation(async (id: string) => {
    if (id.startsWith('a-')) throw new Error('Request failed with status code 404');
    return remove(id);
  });
  w = watchWorld();
  change(true);
  club = w.plan(null, [1, 3, 4, 6], 'club');
  w.runner('a', { garmin_auth: JSON.stringify({ email: 'sso-login', tokens: tokens(A) }) });
  w.runner('b');
  w.delivery('b', club, 4);
  ids = [1, 3, 4, 6].map((d) => w.delivery('a', club, d, { garmin_workout_id: `a-${d}`, workout_data: { workoutName: 'club' } }));
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe.each([['the app', native], ['the website', web]] as const)('connecting from %s', (_where, connect) => {
  it.each([
    ['over the earlier one', async () => {}],
    ['after a disconnect', disconnect],
  ])('another account, %s: the coming days go to it, and nothing of the earlier one is deleted', async (_how, first) => {
    await first();
    expect(await connect(B)).toBe(3);
    expect(sent()).toEqual([`${dateOf(3)} club`, `${dateOf(4)} club`, `${dateOf(6)} club`]);
    expect(await missing()).toEqual([]);
    expect(deleted).not.toHaveBeenCalled();
    // The earlier rows are all there. Monday was before today and is as it was.
    expect(ids.map((id) => row(id).status)).toEqual(['success', 'failed', 'failed', 'failed']);
    expect(row(ids[0]).error_message).toBeNull();
    expect(rows()).toHaveLength(7);
  });

  it.each([
    ['over itself', async () => {}],
    ['after a disconnect', disconnect],
  ])('the same account, %s: nothing is sent and every row is as it was', async (_how, first) => {
    const before = structuredClone(rows());
    await first();
    expect(await connect(A)).toBe(0);
    expect(rows()).toEqual(before);
    expect(garmin.creates).toBe(0);
    expect(deleted).not.toHaveBeenCalled();
  });

  it('a token that does not name its account: as before', async () => {
    const before = structuredClone(rows());
    expect(await connect(null)).toBe(0);
    expect(rows()).toEqual(before);
    w.tables.athletes[0].garmin_auth = JSON.stringify({ tokens: tokens(null) });
    expect(await connect(B)).toBe(0);
    expect(rows()).toEqual(before);
  });
});

it('while the send to the new account has not gone through, the days are missing', async () => {
  garmin.fail = 'Request failed with status code 503';
  expect(await native(B)).toBe(0);
  expect(await missing()).toEqual([dateOf(3), dateOf(4), dateOf(6)]);
});

it('a workout that was run today is not sent again', async () => {
  row(ids[1]).device_confirmed_at = '2026-12-23T06:00:00Z';
  expect(await native(B)).toBe(2);
  expect(row(ids[1]).status).toBe('success');
  expect(sent()).toEqual([`${dateOf(4)} club`, `${dateOf(6)} club`]);
});

it('back to the first account: its own rows count again, and nothing is sent twice', async () => {
  await native(B);
  const creates = garmin.creates;
  expect(await native(A)).toBe(0);
  expect(garmin.creates).toBe(creates);
  expect(ids.map((id) => [row(id).status, row(id).error_message])).toEqual(ids.map(() => ['success', null]));
  expect(rows().filter((r) => !ids.includes(r.id as string)).map((r) => r.status)).toEqual(['failed', 'failed', 'failed']);
  expect(await missing()).toEqual([]);
});

it('a one-day session goes to the new account too, and its earlier row stays', async () => {
  w.daySession(5);
  const day = w.delivery('a', null, 5, { workout_key: `day:${dateOf(5)}`, garmin_workout_id: 'a-5' });
  expect(await native(B)).toBe(4);
  expect(sent().some((x) => x.startsWith(`${dateOf(5)} `))).toBe(true);
  expect(row(day).status).toBe('failed');
  expect(deleted).not.toHaveBeenCalled();
  expect(await missing()).toEqual([]);
});

it('a later send of the week to the new account replaces its own copies only', async () => {
  await native(B);
  const { pushOwnWeek } = await import('@/lib/watch/own-week');
  const earlier = ids.slice(1).map((id) => row(id).garmin_workout_id);
  expect(await pushOwnWeek('a', WEEK)).toMatchObject({ status: 'ok' });
  const asked = deleted.mock.calls.map((c: unknown[]) => c[0]);
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.filter((id: unknown) => earlier.includes(id as string))).toEqual([]);
  expect(ids.every((id) => !!row(id))).toBe(true);
});

it('rows that could not be read or marked: the connect still succeeds, as before', async () => {
  const from = w.client.from.bind(w.client);
  let broken = true;
  w.client.from = ((t: string) => { if (broken && t === 'workout_deliveries') throw new Error('down'); return from(t); }) as never;
  expect(await storeGarminTokens(w.client as never, 'a', tokens(B), 'sso-login', 'sso')).toBe('saved');
  broken = false;
  expect(ids.map((id) => row(id).status)).toEqual(['success', 'success', 'success', 'success']);
});

const hashOf = (account: string) => garminAccountRef({ tokens: tokens(account) })!;

it('whose a row is stays inside workout_data: not in the error text, an answer or a log', async () => {
  const [a, b] = [hashOf(A), hashOf(B)];
  expect(a).toMatch(/^[0-9a-f]{16}$/);
  await disconnect();
  // The mark is really there, so what follows is not true for nothing.
  expect(row(ids[2]).workout_data).toMatchObject({ garminAccountRef: a });
  expect(row(ids[2]).error_message).toBeNull();
  await native(B);
  expect(row(ids[2])).toMatchObject({ status: 'failed', error_message: EARLIER_ACCOUNT, workout_data: { garminAccountRef: a } });

  const history = await historyRoute(new Request(`https://x/api/plans/history?planId=${club}`) as never);
  expect(history.status).toBe(200);
  const answers = [
    await history.text(),
    JSON.stringify(await planWatchStatus(club, WEEK)),
    JSON.stringify([...(await missingForAthletes([w.tables.athletes[0] as never], WEEK, dateOf(3), w.client as never)).values()]),
    JSON.stringify(rows().map((r) => ({ ...r, workout_data: null }))),
    JSON.stringify([log, vi.mocked(console.warn), vi.mocked(console.error)].map((x) => x.mock.calls)),
  ];
  expect(answers[0]).toContain(EARLIER_ACCOUNT);
  for (const text of answers) for (const secret of [a, b, A, B]) expect(text).not.toContain(secret);
});

it('the log says only yes or no: could the account be told apart', async () => {
  await disconnect();
  await native(B);
  await native(B);
  await native(null);
  await disconnect();
  expect(log.mock.calls.filter((c: unknown[]) => String(c[0]).startsWith('[garmin-account]'))).toEqual([
    ['[garmin-account] disconnect: account told apart: yes'],
    ['[garmin-account] connect: account told apart: yes, same account: no'],
    ['[garmin-account] connect: account told apart: yes, same account: yes'],
    ['[garmin-account] connect: account told apart: no, same account: not known'],
    ['[garmin-account] disconnect: account told apart: no'],
  ]);
});

it('the mark is not a change of the workout', () => {
  const sentAs = { workoutName: 'x', workoutSegments: [] };
  expect(sameOnWatch(sentAs, { ...sentAs, garminAccountRef: hashOf(A), garminAccountLeft: hashOf(A) })).toBe(true);
});

it('the reason on the watch lists is a plain line', () => {
  expect(reasonText(EARLIER_ACCOUNT)).toBe('נשלח לחשבון גרמין קודם');
});

const said = () => log.mock.calls.map((c: unknown[]) => String(c[0])).filter((x: string) => x.includes('] connect:')).map((x: string) => x.split('same account: ')[1]);

describe.each([['on', true], ['off', false]] as const)('the log at a connect, switch %s', (_name, on) => {
  beforeEach(() => change(on));

  it.each([['the app', native], ['the website', web]] as const)('from %s: same, other or not known', async (_where, connect) => {
    await connect(A);
    await disconnect();
    await connect(A);
    await connect(B);
    // The rows of A are still there: what counts is the account that was left last.
    await disconnect();
    await connect(B);
    await disconnect();
    await connect(A);
    expect(said()).toEqual(['yes', 'yes', 'no', 'yes', 'no']);
  });

  it('nothing to compare with, or a token that names no account: not known', async () => {
    await connectNew();
    w.tables.athletes[0].garmin_auth = JSON.stringify({ tokens: tokens(null) });
    await native(A);
    await native(null);
    expect(said()).toEqual(['not known', 'not known', 'not known']);
  });

  it('a week that is over is enough to compare with', async () => {
    for (const r of rows()) r.workout_date = '2026-12-10';
    await disconnect();
    await native(A);
    expect(said()).toEqual(['yes']);
  });
});
/** Nothing was ever connected or sent. */
async function connectNew() {
  w.tables.athletes[0].garmin_auth = null;
  w.tables.workout_deliveries = w.tables.workout_deliveries.filter((r) => r.athlete_id !== 'a');
  await native(A);
}

describe('the switch is off', () => {
  beforeEach(() => change(false));
  const seen = () => rows().map((r) => [r.id, r.status, r.error_message, r.garmin_workout_id]);

  it.each([
    ['over the earlier one', async () => {}],
    ['after a disconnect', disconnect],
  ])('another account, %s: nothing is sent and no row changes but for the mark', async (_how, first) => {
    const before = seen();
    await first();
    expect(await native(B)).toBe(0);
    expect(garmin.creates).toBe(0);
    expect(seen()).toEqual(before);
    expect(await missing()).toEqual([]);
    expect(row(ids[2]).workout_data).toEqual({ workoutName: 'club', garminAccountRef: hashOf(A) });
  });

  it('the same account: every row is as it was', async () => {
    const before = structuredClone(rows());
    await disconnect();
    await native(A);
    expect(rows()).toEqual(before);
  });

  it('a later send of the week replaces every earlier copy, as always', async () => {
    await native(B);
    const { pushOwnWeek } = await import('@/lib/watch/own-week');
    await pushOwnWeek('a', WEEK);
    expect(deleted.mock.calls.map((c: unknown[]) => c[0])).toEqual(expect.arrayContaining(['a-3', 'a-4', 'a-6']));
  });

  it('rows marked before it was turned off are treated as always too', async () => {
    change(true);
    await disconnect();
    garmin.fail = 'Request failed with status code 503';
    await native(B);
    garmin.fail = null;
    change(false);
    const { pushOwnWeek } = await import('@/lib/watch/own-week');
    await pushOwnWeek('a', WEEK);
    expect(deleted.mock.calls.map((c: unknown[]) => c[0])).toEqual(expect.arrayContaining(['a-3', 'a-4', 'a-6']));
  });

  it('turned on later: the next connect of the new account sends what is not on it', async () => {
    await native(B);
    change(true);
    expect(await native(B)).toBe(3);
    expect(said()).toEqual(['no', 'yes']);
  });
});

it('a switch that can not be read is off', async () => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => { if (t === 'feature_enablements') throw new Error('down'); return from(t); }) as never;
  expect(await native(B)).toBe(0);
  expect(ids.map((id) => row(id).status)).toEqual(['success', 'success', 'success', 'success']);
});

describe('taking a one-day session back after another account was connected', () => {
  let day: string;
  const asked: string[] = [];
  beforeEach(async () => {
    asked.length = 0;
    w.tables.day_sessions = [];
    w.daySession(5);
    day = w.delivery('a', null, 5, { workout_key: `day:${dateOf(5)}`, garmin_workout_id: 'a-5' });
    // Garmin refuses to say anything of a workout on somebody else's account.
    (FakeGarminClient.prototype as unknown as { workoutExists: (id: string) => Promise<boolean> }).workoutExists = async (id) => {
      asked.push(id);
      if (id.startsWith('a-')) throw new Error('Request failed with status code 403');
      return garmin.account.has(id);
    };
  });
  const dayRows = () => rows().filter((r) => r.workout_key === `day:${dateOf(5)}`);

  it('the new copy goes, and the earlier account is not asked', async () => {
    const { removeFromOneWatch, watchHolders } = await import('@/lib/day-session/watch');
    await native(B);
    const fresh = dayRows().find((r) => r.id !== day)!.garmin_workout_id as string;
    expect((await watchHolders(dateOf(5))).map((h) => h.garminIds)).toEqual([[fresh]]);
    expect(await removeFromOneWatch(dateOf(5), 'a')).toEqual({ athleteId: 'a', status: 'removed' });
    expect(asked).toEqual([fresh]);
    expect(garmin.account.has(fresh)).toBe(false);
    // Nobody took the earlier copy off its account, so its row stays.
    expect(dayRows().map((r) => r.id)).toEqual([day]);
    expect(await watchHolders(dateOf(5))).toEqual([]);
  });

  /** The runner's own rows of the day can't be read; the day's list of everybody can. */
  const unread = () => {
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => {
      const q = from(t);
      if (t !== 'workout_deliveries') return q;
      const select = q.select, only = q.in;
      let mine = false;
      q.select = (...x: unknown[]) => { mine = String(x[0]).startsWith('id, athlete_id, status'); return select.apply(q, x as never); };
      q.in = (...x: unknown[]) => (mine && x[0] === 'athlete_id' ? Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }) : only.apply(q, x as never)) as never;
      return q;
    }) as never;
    return () => { w.client.from = from as never; };
  };

  it('the rows could not be read: it stops before anything is taken off', async () => {
    const { removeFromOneWatch } = await import('@/lib/day-session/watch');
    await native(B);
    const before = dayRows().map((r) => r.id);
    const on = garmin.account.size;
    const again = unread();
    await expect(removeFromOneWatch(dateOf(5), 'a')).rejects.toThrow('could not be read');
    again();
    expect(dayRows().map((r) => r.id)).toEqual(before);
    expect([garmin.account.size, asked]).toEqual([on, []]);
  });

  it('the switch is off: that read is not made, and the removal goes on as always', async () => {
    const { removeFromOneWatch } = await import('@/lib/day-session/watch');
    change(false);
    w.tables.workout_deliveries = w.tables.workout_deliveries.filter((r) => r.id !== day);
    w.delivery('a', null, 5, { workout_key: `day:${dateOf(5)}` });
    unread();
    expect(await removeFromOneWatch(dateOf(5), 'a')).toEqual({ athleteId: 'a', status: 'removed' });
    expect(dayRows()).toEqual([]);
  });

  it('the switch is off: the earlier copy is asked about, as always', async () => {
    const { removeFromOneWatch } = await import('@/lib/day-session/watch');
    await native(B);
    change(false);
    expect(await removeFromOneWatch(dateOf(5), 'a')).toMatchObject({ status: 'failed' });
    expect(asked).toEqual(['a-5']);
  });
});

describe("with the package's rules for a send", () => {
  const connectIn = async (timeZone?: string) => {
    expect(await storeGarminTokens(w.client as never, 'a', tokens(B), 'sso-login', 'sso', timeZone)).toBe('saved');
  };

  it("yesterday, while it may still be the runner's day: its row is kept and marked, not deleted", async () => {
    const tuesday = w.delivery('a', club, 2, { garmin_workout_id: 'a-2', workout_data: { workoutName: 'club' } });
    await native(B);
    expect(row(tuesday)).toMatchObject({ status: 'failed', error_message: EARLIER_ACCOUNT });
    expect(deleted).not.toHaveBeenCalled();
  });

  it('the phone said its zone: a day that has passed there stays as it is', async () => {
    const tuesday = w.delivery('a', club, 2, { garmin_workout_id: 'a-2' });
    await connectIn('Asia/Jerusalem');
    expect(row(tuesday).status).toBe('success');
    expect(row(ids[1]).status).toBe('failed');
    // Tuesday is still today in Honolulu.
    vi.setSystemTime(new Date('2026-12-23T08:00:00Z'));
    change(true);
    row(ids[1]).status = 'success'; row(ids[1]).error_message = null;
    w.tables.athletes[0].garmin_auth = JSON.stringify({ tokens: tokens(A) });
    await connectIn('Pacific/Honolulu');
    expect(row(tuesday).status).toBe('failed');
  });

  it('a workout that was run, and only the activity says it, stays as it is and is not sent again', async () => {
    w.tables.athlete_activities.push({ id: 'run', athlete_id: 'a', garmin_workout_id: 'a-3' });
    expect(await native(B)).toBe(2);
    expect(row(ids[1]).status).toBe('success');
    expect(sent()).toEqual([`${dateOf(4)} club`, `${dateOf(6)} club`]);
  });

  it('the comparison of a coach\'s save with what was sent does not see the mark', async () => {
    const { withoutAccountMark } = await import('@/lib/garmin/account-change');
    await disconnect();
    expect(row(ids[3]).workout_data).toHaveProperty('garminAccountRef');
    expect(withoutAccountMark(row(ids[3]).workout_data)).toEqual({ workoutName: 'club' });
    expect(rows().map((r) => withoutAccountMark(r.workout_data))).toEqual(rows().map(() => ({ workoutName: 'club' })));
  });
});

describe("taking the club's week off somebody with no pace group", () => {
  const clean = async () => {
    const { cleanClubWeekStrays } = await import('@/lib/plans/club-week-cleanup');
    const asked: string[] = [];
    const out = await cleanClubWeekStrays(w.client as never, {
      dryRun: false, gapMs: 0, athleteIds: ['a'],
      clientFor: () => ({ deleteWorkout: async (id: string) => { asked.push(id); if (id.startsWith('a-')) throw new Error('Request failed with status code 404'); } }),
    });
    return { out, asked };
  };

  it('copies on an earlier account are not asked about, and their rows stay', async () => {
    await native(B);
    w.tables.athletes[0].group_id = null;
    const { out, asked } = await clean();
    expect(asked).toHaveLength(2);
    expect(asked.filter((id) => id.startsWith('a-'))).toEqual([]);
    expect(out).toMatchObject({ removed: 2, failed: [] });
    expect(ids.every((id) => !!row(id))).toBe(true);
  });

  it('the switch is off: every coming copy goes, as always', async () => {
    await native(B);
    change(false);
    w.tables.athletes[0].group_id = null;
    const { asked } = await clean();
    expect(asked).toEqual(expect.arrayContaining(['a-4', 'a-6']));
    expect(row(ids[2])).toBeUndefined();
  });
});

describe('a coach moved Wednesday to Friday for them, on the earlier account', () => {
  const TUESDAY = new Date('2026-12-22T13:00:00Z'), THURSDAY = new Date('2026-12-24T13:00:00Z'); // the day before is over in every zone
  const KEY = 'day-3-part-1-single';
  const status = async () => (await planWatchStatus(club, WEEK)).runners.find((r) => r.athleteId === 'a')!;
  const due = async (day: number) => (await missingForAthletes([w.tables.athletes[0] as never], WEEK, dateOf(day), w.client as never, { reconnected: true })).get('a')!;
  beforeEach(() => { row(ids[1]).workout_date = dateOf(5); });

  it.each([['before Wednesday', TUESDAY, 2], ['after Wednesday', THURSDAY, 4]] as const)('another account, %s: it goes to Friday there, and Wednesday stays empty', async (_when, now, today) => {
    vi.setSystemTime(now);
    expect(await native(B)).toBe(3);
    expect(sent()).toEqual([`${dateOf(4)} club`, `${dateOf(5)} club`, `${dateOf(6)} club`]);
    expect(rows().filter((r) => r.workout_key === KEY).map((r) => `${r.workout_date} ${r.status}`)).toEqual([`${dateOf(5)} failed`, `${dateOf(5)} success`]);
    expect((await due(today)).missing).toEqual([]);
    expect(await status()).toMatchObject({ days: ['none', 'ok', 'none', 'none', 'ok', 'ok', 'ok'], state: 'ok', error: null });
    expect(await sendWaitingAfterReconnect('a')).toBe(0);
    expect(deleted).not.toHaveBeenCalled();
  });

  it.each([['before Wednesday', TUESDAY, 2], ['after Wednesday', THURSDAY, 4]] as const)('%s, and Garmin takes nothing: Friday is the day that is missing and red, not Wednesday', async (_when, now, today) => {
    vi.setSystemTime(now);
    const { accountConnected } = await import('@/lib/garmin/account-change');
    const next = tokens(B);
    await accountConnected(w.client as never, 'a', garminAccountRef(w.tables.athletes[0].garmin_auth), next);
    w.tables.athletes[0].garmin_auth = JSON.stringify({ tokens: next });
    expect(await due(today)).toMatchObject({ missing: [dateOf(4), dateOf(5), dateOf(6)] });
    expect(await status()).toMatchObject({ days: ['none', 'ok', 'none', 'none', 'failed', 'failed', 'failed'], state: 'failed', error: EARLIER_ACCOUNT, ok: 1, total: 4 });
    garmin.fail = '429';
    vi.setSystemTime(now.getTime() + 60_000);
    expect(await sendWaitingAfterReconnect('a')).toBe(0);
    expect(await status()).toMatchObject({ days: ['none', 'ok', 'none', 'none', 'failed', 'failed', 'failed'], state: 'failed' });
    expect((await status()).error).toContain('429');
    // Garmin answers again.
    garmin.fail = null;
    vi.setSystemTime(now.getTime() + 120_000);
    expect(await sendWaitingAfterReconnect('a')).toBe(3);
    expect(sent()).toEqual([`${dateOf(4)} club`, `${dateOf(5)} club`, `${dateOf(6)} club`]);
  });

  it('the day has a second session that was not moved: Wednesday is due too, and each goes to its own day', async () => {
    vi.setSystemTime(TUESDAY);
    const plan = w.tables.weekly_plans.find((p) => p.id === club)!;
    (plan.parsed_workouts as { workouts: unknown[] }).workouts.push({ ...w.workout(3, 'second'), workoutKey: undefined });
    const { planKeys } = await import('@/lib/plans/pack-copies');
    const [first, other] = [...planKeys(plan as never)].filter((k) => k.startsWith('day-3-'));
    row(ids[1]).workout_key = first;
    w.delivery('a', club, 3, { workout_key: other, garmin_workout_id: 'a-32' });
    expect(await native(B)).toBe(4);
    expect(sent()).toEqual([`${dateOf(3)} second`, `${dateOf(4)} club`, `${dateOf(5)} club`, `${dateOf(6)} club`]);
  });

  it('the same account again: nothing is sent', async () => {
    vi.setSystemTime(TUESDAY);
    expect(await native(A)).toBe(0);
    expect(sent()).toEqual([]);
  });

  it('the switch is off: as before, nothing is missing and nothing is sent', async () => {
    vi.setSystemTime(TUESDAY);
    change(false);
    expect(await native(B)).toBe(0);
    expect(row(ids[1])).toMatchObject({ workout_date: dateOf(5), status: 'success' });
    expect(await status()).toMatchObject({ days: ['none', 'ok', 'none', 'none', 'ok', 'ok', 'ok'], state: 'ok' });
  });

  it('the switch went off after the rows were marked: every reader is as it was without it', async () => {
    vi.setSystemTime(TUESDAY);
    const { accountConnected } = await import('@/lib/garmin/account-change');
    const next = tokens(B);
    await accountConnected(w.client as never, 'a', garminAccountRef(w.tables.athletes[0].garmin_auth), next);
    w.tables.athletes[0].garmin_auth = JSON.stringify({ tokens: next });
    change(false);
    expect((await due(2)).expected).toEqual([dateOf(3), dateOf(4), dateOf(6)]);
    expect((await status()).days[5]).toBe('none');
    vi.setSystemTime(TUESDAY.getTime() + 60_000);
    await sendWaitingAfterReconnect('a');
    expect(sent()).toEqual([`${dateOf(3)} club`, `${dateOf(4)} club`, `${dateOf(6)} club`]);
  });
});

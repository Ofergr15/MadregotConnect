// `watch_changed_days_only`: a fix of a trainee's week that is sent to their Garmin sends only the days that are not on it already.
// The real publish and the real sender, on a Garmin and a database in memory. Made-up people, nothing leaves here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
/** What was asked of Garmin that changes the account. */
const calls: string[] = [];
let refuse: string | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient {
    async createWorkout(o: { workoutName: string }) { if (refuse && o.workoutName.includes(refuse)) throw new Error('ERROR: (400), x, {}'); calls.push(`+ ${o.workoutName}`); return super.createWorkout(o); }
    async deleteWorkout(id: string) { calls.push(`- ${garmin.account.get(id)?.date} ${garmin.account.get(id)?.name}`); return super.deleteWorkout(id); }
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
const said = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async (o: { kind: string; copy: (l: string) => { title: string; body: string } }) => { said.push(`${o.kind} ${o.copy('he').body}`); }), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/plans/match-at-publish', async (o) => ({ ...(await o<object>()), matchAtPublish: () => {} }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/plan-builder/route-helpers', async (o) => ({ ...(await o<object>()), gate: async () => ({ denied: null, me: 'coach', caller: {}, who: 'a' }) }));
const { draftFor, publishVersion, pushSummary, retryPush } = await import('@/lib/plan-builder/server');
const { GET, PUT } = await import('@/app/api/plan-builder/weeks/[week]/route');
const { savePersonalWorkout } = await import('@/lib/plans/personal-week');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
await Promise.all([import('@/lib/watch/changes'), import('@/lib/watch/cancelled-off')]);

const db = () => w.client as never;
type W = ReturnType<typeof w.workout>;
const turn = (on: boolean) => { w.tables.feature_enablements = on ? [{ feature: 'watch_changed_days_only', scope_type: 'athlete', scope_id: 'a', enabled: true }] : []; };
let version = 0;
let week = WEEK;
/** The coach's publish of this week, to the watch unless `o` says otherwise. */
const publish = async (workouts: Array<W & { important?: boolean }>, o: object = {}) => {
  calls.length = 0; said.length = 0;
  vi.setSystemTime(Date.now() + 60_000);
  w.tables.weekly_plan_versions.push({ id: `v${++version}`, plan_id: null, state: 'draft', week_start: week, athlete_id: 'a', version, body: { workouts }, created_at: new Date().toISOString(), published_at: null, publish_at: null, source: {}, created_by: 'coach' });
  await publishVersion(db(), (await draftFor(db(), week, 'a'))!, { notify: false, push: true, overwriteWatch: true, ...o } as never, 'coach');
  return { calls: [...calls].sort(), state: w.tables.plan_push_status.find((l) => l.version_id === `v${version}`)?.state };
};
const x = (d: number, name: string) => w.workout(d, name);
const first = () => publish([x(3, 'קל'), x(4, 'טמפו'), x(5, 'ארוך')]);
const fixed = () => [x(3, 'קל'), x(4, 'גבעות'), x(5, 'ארוך')];
const WHOLE = [`+ גבעות`, `+ ארוך`, `+ קל`, `- ${dateOf(3)} קל`, `- ${dateOf(4)} טמפו`, `- ${dateOf(5)} ארוך`].sort();
const ONE = ['+ גבעות', `- ${dateOf(4)} טמפו`];
const AFTER = [`${dateOf(3)} קל`, `${dateOf(4)} גבעות`, `${dateOf(5)} ארוך`];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  w = watchWorld({ schema: { athletes: ['notification_prefs', 'is_test_account', 'academy_track'], weekly_plan_versions: ['notes'], plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'locked_at', 'updated_at'] } });
  w.runner('a', { is_academy: true }); version = 0; refuse = null; week = WEEK;
  turn(true);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('off: every day still ahead is sent again, as on the commit before this one', async () => {
  turn(false);
  const all = [await first(), await publish(fixed()), await retryPush(db(), 'v2', null), await publish([x(4, 'גבעות')])];
  expect(all[1]).toEqual({ calls: WHOLE, state: 'sent' });
  const plain = JSON.stringify([all, onAccount(), said, w.tables.plan_push_status, w.tables.workout_deliveries.map(({ id: _i, plan_id: _p, ...r }) => r)]);
  if (process.env.OFF_ANSWER) (await import('node:fs')).writeFileSync(process.env.OFF_ANSWER, plain);
});

describe('on', () => {
  it('only the day that changed is taken off and sent, and the message names it alone', async () => {
    await first();
    expect(await publish(fixed())).toEqual({ calls: ONE, state: 'sent' });
    expect(onAccount()).toEqual(AFTER);
    expect(said.join()).toContain('גבעות'); expect(said.join()).not.toContain('ארוך');
    // The next one is compared with this one.
    expect((await publish([x(3, 'קל'), x(4, 'גבעות'), x(5, 'ארוך מאוד')])).calls).toEqual(['+ ארוך מאוד', `- ${dateOf(5)} ארוך`]);
  });
  it('a first send is the whole week', async () => { expect((await first()).calls).toHaveLength(3); });
  it('a change that was published without the watch goes with the next one that is sent', async () => {
    await first(); await publish(fixed(), { push: false });
    expect((await publish([x(3, 'קל מאוד'), x(4, 'גבעות'), x(5, 'ארוך')])).calls).toEqual(['+ גבעות', '+ קל מאוד', `- ${dateOf(3)} קל`, `- ${dateOf(4)} טמפו`]);
  });
  it('only a mark changed: nothing goes, and nothing is said', async () => {
    await first();
    expect(await publish([{ ...x(3, 'קל'), important: true }, x(4, 'טמפו'), x(5, 'ארוך')])).toMatchObject({ calls: [] });
    expect(said).toEqual([]); expect(onAccount()).toHaveLength(3);
  });
  it('a day taken out of the week: nothing more comes off the watch than before', async () => {
    await first();
    expect((await publish([x(3, 'קל'), x(4, 'גבעות')])).calls).toEqual(ONE);
    expect(onAccount()).toEqual(AFTER);
  });
  it('a send that failed half way: the next try sends what is not there', async () => {
    await first(); refuse = 'גבעות';
    expect((await publish(fixed())).state).not.toBe('sent');
    refuse = null; calls.length = 0;
    await retryPush(db(), 'v2', null);
    expect(calls).toEqual(['+ גבעות']); expect(onAccount()).toEqual(AFTER);
  });
  it('pressed again on a week that was sent: the whole week, it may be there to put a day back', async () => {
    await first(); await publish(fixed()); calls.length = 0;
    await retryPush(db(), 'v2', ['a']);
    expect(calls).toHaveLength(6);
  });
  describe('not known = the whole week, as before', () => {
    it.each<[string, () => void]>([
      ['no earlier version was sent', () => { w.tables.plan_push_status = []; }],
      ['what was sent was not read', () => { const from = w.client.from.bind(w.client); let n = 0; w.client.from = ((t: string) => { const q = from(t) as { select: (c: string) => unknown }; const real = q.select.bind(q); q.select = (c: string) => { if (t === 'plan_push_status' && c === 'version_id' && !n++) throw new Error('down'); return real(c); }; return q; }) as never; }],
      ['another door saved the week since', () => { w.tables.weekly_plan_versions[0].source = { kind: 'dayPlan' }; }],
      ['the week was taken back', () => { w.tables.weekly_plan_versions[0].state = 'unpublished'; }],
    ])('%s', async (_n, change) => {
      await first(); change();
      expect((await publish(fixed())).calls).toEqual(expect.arrayContaining(['+ קל', '+ גבעות', '+ ארוך']));
    });
  });
  describe('a day that did not change is sent when the watch does not hold it as it is', () => {
    const row = (d: number) => w.tables.workout_deliveries.find((r) => r.workout_date === dateOf(d))!;
    it.each<[string, () => void]>([
      ['the delivery failed', () => { row(5).status = 'failed'; }],
      ['the runner deleted it', () => { garmin.account.delete(String(row(5).garmin_workout_id)); }],
      ['the runner took it off the calendar, and it is still in their library', () => { garmin.account.get(String(row(5).garmin_workout_id))!.date = ''; }],
      ['the runner moved it to another day', () => { garmin.account.get(String(row(5).garmin_workout_id))!.date = dateOf(6); }],
      ['it was sent with other paces', () => { row(5).workout_data = { ...(row(5).workout_data as object), workoutName: 'אחר' }; }],
      ['the club\'s workout stands beside it', () => { w.delivery('a', 'club', 5); }],
      ['it is on another day too', () => { w.delivery('a', String(row(5).plan_id), 6, { workout_key: 'day-5-part-1-single' }); }],
    ])('%s', async (_n, change) => {
      await first(); change();
      const c = (await publish(fixed())).calls;
      expect(c).toContain('+ ארוך'); expect(c).not.toContain('+ קל');
    });
    it('the calendar is asked once in a week of one month, and a day that is not in the answer is sent', async () => {
      await first();
      const real = FakeGarminClient.prototype.workoutsInMonthOf;
      const month = vi.spyOn(FakeGarminClient.prototype, 'workoutsInMonthOf').mockImplementation(async function (this: FakeGarminClient, d: string) { return (await real.call(this, d)).filter((e) => e.date !== dateOf(5)); });
      const c = (await publish(fixed())).calls;
      expect(c).toContain('+ ארוך'); expect(c).not.toContain('+ קל');
      expect(month).toHaveBeenCalledTimes(1);
    });
    describe('a week over two months, 27.12 to 2.1: each month is asked once', () => {
      const days = () => [x(1, 'קל'), x(3, 'טמפו'), x(4, 'גבעות'), x(5, 'ארוך'), x(6, 'התאוששות')];
      /** Sent, and published again with only a mark changed. `down`: the months that are not read. */
      const again = async (down: string[]) => {
        week = '2026-12-27'; vi.setSystemTime(new Date('2026-12-27T10:00:00Z'));
        expect((await publish(days())).calls).toHaveLength(5);
        const real = FakeGarminClient.prototype.workoutsInMonthOf;
        const asked: string[] = [];
        vi.spyOn(FakeGarminClient.prototype, 'workoutsInMonthOf').mockImplementation(async function (this: FakeGarminClient, d: string) {
          asked.push(d.slice(0, 7));
          if (down.includes(d.slice(0, 7))) throw new Error('ERROR: (500), x, {}');
          return real.call(this, d);
        });
        const [one, ...rest] = days();
        const { calls: c } = await publish([{ ...one, important: true }, ...rest]);
        expect(onAccount()).toHaveLength(5);
        return { sent: c.filter((l) => l.startsWith('+')), asked };
      };
      it.each<[string, string[], string[]]>([
        ['both read: nothing is sent again', [], []],
        ['January not read: only Friday and Saturday are sent', ['2027-01'], ['+ ארוך', '+ התאוששות']],
        ['December not read: only its days are sent', ['2026-12'], ['+ גבעות', '+ טמפו', '+ קל']],
      ])('%s', async (_n, down, sent) => {
        expect(await again(down)).toEqual({ sent, asked: ['2026-12', '2027-01'] });
      });
    });
  });
});

describe('before the press: the answer names the days (`watchSendDays`)', () => {
  const params = { params: Promise.resolve({ week: WEEK }) };
  const url = `http://x/api/plan-builder/weeks/${WEEK}?athleteId=a`;
  const read = async () => (await (await GET(new Request(url) as never, params)).json()) as Record<string, unknown>;
  const save = async (workouts: unknown[]) => (await (await PUT(new Request(url, { method: 'PUT', body: JSON.stringify({ body: { workouts } }) }) as never, params)).json()) as { draft: { id: string }; watchSendDays?: number[] };
  /** The saved draft goes out as the coach presses it. What was asked of Garmin. */
  const press = async () => {
    calls.length = 0;
    await publishVersion(db(), (await draftFor(db(), WEEK, 'a'))!, { notify: false, push: true, overwriteWatch: true } as never, 'coach');
    return calls.filter((c) => c.startsWith('+')).sort();
  };

  it('off: not there, and nothing else in the answer is different', async () => {
    await first(); turn(false);
    const saved = await save(fixed());
    expect(saved).not.toHaveProperty('watchSendDays');
    const off = await read(); turn(true);
    expect(off).not.toHaveProperty('watchSendDays');
    expect(await read()).toEqual({ ...off, watchSendDays: [4] });
  });
  it('the day that changed, on the save and on the read, and it is what goes. Reading asks Garmin nothing and writes nothing', async () => {
    await first(); calls.length = 0;
    expect((await save(fixed())).watchSendDays).toEqual([4]);
    const before = JSON.stringify([w.tables.workout_deliveries, w.tables.plan_push_status, w.tables.weekly_plans]);
    const exists = vi.spyOn(FakeGarminClient.prototype, 'workoutExists');
    expect((await read()).watchSendDays).toEqual([4]);
    expect(exists).not.toHaveBeenCalled(); expect(calls).toEqual([]);
    expect(JSON.stringify([w.tables.workout_deliveries, w.tables.plan_push_status, w.tables.weekly_plans])).toBe(before);
    expect(await press()).toEqual(['+ גבעות']);
  });
  it('two days, in order; a day whose delivery failed is one of them', async () => {
    await first();
    w.tables.workout_deliveries.find((r) => r.workout_date === dateOf(5))!.status = 'failed';
    expect((await save(fixed())).watchSendDays).toEqual([4, 5]);
    expect(await press()).toEqual(['+ ארוך', '+ גבעות']);
  });
  it('only a mark changed: nothing new for the watch, []', async () => {
    await first();
    expect((await save([{ ...x(3, 'קל'), important: true }, x(4, 'טמפו'), x(5, 'ארוך')])).watchSendDays).toEqual([]);
    expect(await press()).toEqual([]);
  });
  it.each<[string, () => void]>([
    ['a first week', () => { w.tables.plan_push_status = []; }],
    ['the account was not connected', () => { w.tables.athletes.find((a) => a.id === 'a')!.garmin_auth = null; }],
    ['another door saved the week since', () => { w.tables.weekly_plan_versions[0].source = { kind: 'dayPlan' }; }],
  ])('not there, so every day ahead: %s', async (_n, change) => {
    await first(); change();
    expect(await save(fixed())).not.toHaveProperty('watchSendDays');
  });
  it('not there on a week that is on the watch with no draft: a press sends it whole', async () => {
    await first();
    expect(await read()).not.toHaveProperty('watchSendDays');
  });
});

describe('a race that staff wrote keeps its day', () => {
  const race = async (d: number) => {
    const { planId } = await savePersonalWorkout(w.client as never, 'a', dateOf(d), w.workout(0, 'מרוץ') as never);
    await pushOwnWeek('a', WEEK, { planId, date: dateOf(d) });
    expect(onAccount()).toContain(`${dateOf(d)} מרוץ`);
  };
  const lines = async () => (await pushSummary(db(), `v${version}`)).athletes.map((a) => ({ state: a.state, code: a.errorCode, nothingNew: a.nothingNew }));
  it('only that day was changed: the rest is on the watch, so it is "sent" with nothing new, not "nothing to send"', async () => {
    await first(); await race(4);
    expect((await publish(fixed())).calls).toEqual([]);
    expect(await lines()).toEqual([{ state: 'sent', code: null, nothingNew: true }]);
  });
  it('the race keeps the whole week: "nothing to send", as before', async () => {
    await publish([x(5, 'ארוך')]); await race(5);
    expect((await publish([{ ...x(5, 'ארוך'), important: true }])).calls).toEqual([]);
    expect(await lines()).toEqual([{ state: 'skipped', code: 'nothing_to_send', nothingNew: undefined }]);
  });
});

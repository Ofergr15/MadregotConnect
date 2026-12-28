// Why a workout is not on the watch, as the coach reads it: the installed apps show the server's `error` as it is, so a
// one-day session's answer has a Hebrew sentence and never Garmin's own text. Two reasons keep the fixed English that the
// installed apps look for and never show. Synthetic people, no Garmin.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
const { removeFromOneWatch, startDaySessionSend, watchStatus } = await import('@/lib/day-session/watch');
const { answerReason, reasonText } = await import('@/lib/day-session/watch-status');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { NOT_APPROVED_ERROR, SEND_RUNNING_ERROR, SEND_RUNNING_MESSAGE } = await import('@/lib/watch/send-words');

const SENTENCE = 'לא הצלחנו לבדוק את השבוע האישי, ולכן שום אימון לא נשלח לשעון. צריך לשלוח שוב.';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); w.runner('a');
});
/** The read of the runner's own week answers an error whose words look like an expired login. */
const weekUnread = () => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t) as never as Record<string, unknown>;
    if (t !== 'weekly_plans') return q;
    const select = (q.select as (c: string) => object).bind(q);
    q.select = (c: string) => (/parsed_workouts/.test(c)
      ? Object.assign(select(c), { then: (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } }).then(ok) }) : select(c));
    return q;
  }) as never;
};
const session = () => ({ date: dateOf(4), title: 'x', steps: w.workout(4, 'x').steps }) as never;
const logged = () => vi.mocked(console.error).mock.calls.map((c) => c.join(' ')).join('\n');
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('a one-day session: the sentence is what the app gets, and what the website writes', async () => {
  weekUnread();
  await (await startDaySessionSend(session(), ['a'], null)).work;
  const [row] = (await watchStatus(dateOf(4))).runners;
  expect(row).toMatchObject({ athleteId: 'a', state: 'failed', error: SENTENCE, reminder: null });
  expect(reasonText(row.error)).toBe(SENTENCE);
  expect(garmin.creates).toBe(0);
});

it("the club's week: the same sentence, in the answer and in the stored row", async () => {
  weekUnread();
  const planId = w.plan(null, [4], 'x');
  const out = await pushWeekToAthlete({
    supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: [w.workout(4, 'x')] as never,
    weekStartDate: WEEK, planId, paceTarget: false, notify: false, cleanDayOnce: true,
  });
  expect(out).toMatchObject({ status: 'failed', error: SENTENCE });
  expect(w.tables.workout_deliveries).toMatchObject([{ status: 'failed', error_message: SENTENCE }]);
});

it.each([
  ['429 Too Many Requests', 'גרמין עמוס. לנסות שוב עוד כמה דקות', 'garmin_busy'],
  ['Garmin API 502: Bad Gateway', 'גרמין לא ענה. לנסות שוב', 'no_answer'],
  ['boom', 'גרמין לא קיבל את האימון', 'other'],
])('a one-day session that failed with "%s": Hebrew in the answer, a fixed word in the log, the original only in the row', async (raw, said, word) => {
  garmin.fail = raw;
  await (await startDaySessionSend(session(), ['a'], null)).work;
  const [row] = (await watchStatus(dateOf(4))).runners;
  expect(row).toMatchObject({ state: 'failed', error: said });
  expect(reasonText(row.error)).toBe(said); // the website reads the same answer
  expect(logged()).toBe(`[day-session/watch] send failed: a ${word}`);
  // The stored row keeps it: who has to reconnect is decided by it.
  expect(w.tables.workout_deliveries.map((r) => r.error_message)).toContain(raw);
});

it('an expired Garmin login: the text the installed apps know as "connect again", and Hebrew on the website', async () => {
  garmin.fail = 'Request failed with status code 401';
  await (await startDaySessionSend(session(), ['a'], null)).work;
  const [row] = (await watchStatus(dateOf(4))).runners;
  // Word for word: WatchFailureBlame.isReconnect in the app compares it.
  expect(row).toMatchObject({ state: 'failed', error: 'No Garmin auth token', reminder: 'tonight' });
  expect(reasonText(row.error)).toBe('החיבור לגרמין פג. צריך להתחבר מחדש');
  expect(logged()).toBe('[day-session/watch] send failed: a login_expired');
});

it.each([
  ['boom', 'לא הצלחנו להסיר את האימון. אפשר לנסות שוב.', 'other'],
  ['429 Too Many Requests', 'גרמין עמוס. לנסות שוב עוד כמה דקות', 'garmin_busy'],
])('not taken off the watch, "%s": Hebrew, and not "did not accept"', async (raw, said, word) => {
  w.delivery('a', null, 4, { workout_key: `day:${dateOf(4)}` });
  vi.spyOn(FakeGarminClient.prototype, 'workoutExists').mockRejectedValue(new Error(raw));
  expect(await removeFromOneWatch(dateOf(4), 'a')).toEqual({ athleteId: 'a', status: 'failed', error: said });
  expect(logged()).toBe(`[day-session/watch] not removed: a ${word} Error`);
});

it('our own refusals have their own sentence', () => {
  // The app looks for these first words.
  expect(answerReason(NOT_APPROVED_ERROR)).toMatch(/^Not sent: this runner is not approved/);
  expect(reasonText(answerReason(NOT_APPROVED_ERROR))).toMatch(/ההצטרפות למועדון עוד לא אושרה/);
  expect(reasonText(SEND_RUNNING_ERROR)).toBe(SEND_RUNNING_MESSAGE);
  expect(reasonText(null)).toBe('לא הגיע');
});

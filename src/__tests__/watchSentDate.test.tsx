// @vitest-environment happy-dom
// `watch_sent_date`: "נשלח לגרמין ב־28.12". What the screens say of a workout that was sent, with a time and without one.
import { cleanup, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../messages/en.json';
import he from '../../messages/he.json';

vi.mock('@/components/ui/ProfileBar', () => ({ ProfileBar: () => null }));
const { TodayWorkoutCard, RestCard } = await import('@/components/trainee/TodayWorkoutCard');
const { dayCards, watchDates, watchKeys } = await import('@/lib/academy/day-cards');
const { sentDay } = await import('@/lib/watch/day-status');
const { FEATURES } = await import('@/lib/features/flags');

const AT = '2026-12-27T22:30:00Z'; // 28.12, half past midnight in Israel
const card = (sentAt?: string) => ({
  date: '2026-12-29', dayOfWeek: 2, title: 'קל', distanceM: 8000, durationSec: 2700, paceSec: 330, paceOf: 'run' as const, kind: 'easy' as const, bar: [], note: null,
  onWatch: true, expectedLoad: null, done: false, paceBasis: 'own' as const, ...(sentAt ? { sentAt } : {}),
});
const text = (ui: ReactNode, locale: 'he' | 'en' = 'he') => {
  cleanup();
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
  return document.body.textContent ?? '';
};
afterEach(cleanup);

it('is off by default', () => { expect(FEATURES.watch_sent_date.defaultEnabled).toBe(false); });

it('the day in Israel, and nothing for a time that is not one', () => {
  expect([AT, '2026-01-05T10:00:00+00:00', '', null, undefined, 'x'].map(sentDay)).toEqual(['28.12', '5.1', null, null, null, null]);
});

describe('the words', () => {
  const props = { when: 'today' as const, coachName: null, test: null };
  it('the day it was sent; with no time, as before', () => {
    expect(text(<TodayWorkoutCard card={card(AT)} {...props} />)).toContain('⌚ נשלח לגרמין ב־28.12 · לסנכרן');
    expect(text(<TodayWorkoutCard card={card()} {...props} />)).toContain('⌚ נשלח לגרמין · לסנכרן');
    expect(text(<TodayWorkoutCard card={card(AT)} {...props} />, 'en')).toContain('Sent to Garmin on 28.12');
  });
  it('the next workout under a rest day', () => {
    expect(text(<RestCard date="2026-12-28" when="today" next={card(AT)} prevKind={null} test={null} />)).toContain('נשלח לגרמין ב־28.12');
    expect(text(<RestCard date="2026-12-28" when="today" next={card()} prevKind={null} test={null} />)).not.toContain('ב־28');
  });
  it('the new words never say that it is on the watch', () => {
    const all = [he.planner.onWatchesSent, he.planner.watchChangedSubSent, he.workoutBook.onWatchShortOn, he.trainee.home.onWatchOn, he.trainee.week.onWatchOn, he.trainee.workout.sentTitleOn];
    for (const w of all) expect(w).not.toContain('בשעון');
  });
});

describe('two workouts on a day', () => {
  const steps = (m: number) => [{ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' }];
  const [A, B] = ['day-2-part-1-main', 'day-2-part-2-main'];
  const plan = { id: 'p', week_start_date: '2026-12-27', athlete_id: 'a', status: 'pushed', parsed_workouts: { workouts: [
    { dayOfWeek: 2, name: 'one', partIndex: 1, partKind: 'main', workoutKey: A, steps: steps(8000) }, { dayOfWeek: 2, name: 'two', partIndex: 2, partKind: 'main', workoutKey: B, steps: steps(4000) }] } };
  const row = (key: string, created_at?: string, status = 'success') => ({ workout_date: '2026-12-29', status, plan_id: 'p', workout_key: key, created_at });
  const times = () => ({ days: new Map<string, string>(), keys: new Map<string, string>() });

  it('each by its own row, the later of two, and the answer itself does not change', () => {
    const deliveries = [row(A, '2026-12-26T10:00:00Z'), row(A, '2026-12-25T10:00:00Z'), row(B, AT), row(B, '2026-12-28T10:00:00Z', 'failed')];
    const input = { athleteId: 'a', planRows: [plan], deliveries, today: '2026-12-28' };
    const sent = times();
    expect(watchKeys({ ...input, sent })).toEqual(watchKeys(input));
    expect(Object.fromEntries(sent.keys)).toEqual({ [`2026-12-29|${A}`]: '2026-12-26T10:00:00.000Z', [`2026-12-29|${B}`]: '2026-12-27T22:30:00.000Z' });
    const dates = { ...input, dates: ['2026-12-28', '2026-12-29'], weekStartOf: () => '2026-12-27' };
    expect(watchDates({ ...dates, sent })).toEqual(watchDates(dates));
    expect([...sent.days.keys()]).toEqual(['2026-12-29']);
  });

  it('a card is given a time only when it is said to be there', () => {
    const sent = { days: new Map([['2026-12-29', AT]]), keys: new Map<string, string>() };
    const input = { dates: ['2026-12-29'], athleteId: 'a', groupId: null, planRows: [plan], packs: { refs: { 1: 250, 2: 260, 3: 270 }, versionOf: () => 2 } as never, tests: [], doneOn: () => false };
    const of = (onWatch: string[], s?: typeof sent) => dayCards({ ...input, onWatch: new Set(onWatch), sent: s }).cards['2026-12-29'];
    expect(of(['2026-12-29'], sent).sentAt).toBe(AT);
    expect(of([], sent)).not.toHaveProperty('sentAt');
    expect(of(['2026-12-29'])).not.toHaveProperty('sentAt');
  });
});

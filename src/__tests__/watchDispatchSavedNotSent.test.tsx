// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { buildDispatchReport } from '@/lib/academy/dispatch';
import type { DispatchRosterEntry } from '@/lib/academy/week-status';
import type { RosterWithUnsent } from '@/lib/academy/unsent-days';
import { DispatchList } from '@/components/academy/WatchDispatch';

// Synthetic data, through the real report builder, called as the route calls it: no `expected`,
// so a week that was never sent has no row and only the roster knows about it.
const DAY = '2026-12-22';
const W = he.watchDispatch;

const entry = (athleteId: string, planWorkouts: number | null, hasGarmin = true, sendableWorkouts = planWorkouts): DispatchRosterEntry =>
  ({ athleteId, name: `Name ${athleteId}`, hasGarmin, connection: hasGarmin ? 'ok' : 'none', planWorkouts, sendableWorkouts });

async function show(
  roster: RosterWithUnsent[] | undefined,
  sent: string[],
  { status = 'success', locale = 'he' as 'he' | 'en' } = {},
) {
  const report = buildDispatchReport({
    athletes: sent.map((id) => ({ id, name: `Name ${id}`, connection: 'ok' as const })),
    deliveries: sent.map((athlete_id) => ({
      athlete_id, workout_date: DAY, status, created_at: '2026-12-20T19:00:00.000Z',
    })),
    activityDays: new Set<string>(),
    today: '2026-12-21',
  });
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <DispatchList report={{ ...report, ...(roster ? { roster } : {}) }} weekStart="2026-12-20" />
      </NextIntlClientProvider>,
    );
  });
  return document.body.textContent!;
}

describe('a saved week that did not go to the watch', () => {
  afterEach(cleanup);

  it('is named, and nothing says that all was sent', async () => {
    const text = await show([entry('a', 4), entry('b', 3), entry('c', 5)], ['a']);
    expect(W.savedNotSent).toBe('שבוע שמור שלא נשלח לשעון');
    expect(text).toContain(`${W.savedNotSent}Name b, Name c`);
    expect(text).not.toContain(W.allSent);
    expect(text).not.toContain(W.savedNotChecked);
  });

  it('leaves out who has a row, who has no Garmin and who has no saved week', async () => {
    const text = await show([entry('a', 4), entry('strava', 3, false), entry('none', 0)], ['a']);
    expect(text).not.toContain(W.savedNotSent);
    expect(text).toContain(W.allSent);
  });

  it('leaves out a week of rest rows only: there is nothing to send', async () => {
    const text = await show([entry('a', 4), entry('rest', 7, true, 0)], ['a']);
    expect(text).not.toContain(W.savedNotSent);
    expect(text).toContain(W.allSent);
    cleanup();
    expect(await show([entry('a', 4), entry('rest', 7, true, 0), entry('mixed', 7, true, 3)], ['a']))
      .toContain(`${W.savedNotSent}Name mixed`);
  });

  it('is named also when nothing was sent to anybody', async () => {
    const text = await show([entry('a', 4)], []);
    expect(text).toContain(W.empty);
    expect(text).toContain(`${W.savedNotSent}Name a`);
  });

  it('is named beside a send that failed', async () => {
    const text = await show([entry('a', 4), entry('b', 3)], ['a'], { status: 'failed' });
    expect(text).toContain(W.brokenOne);
    expect(text).toContain(`${W.savedNotSent}Name b`);
  });

  it.each([[['a']], [[]]])('says it could not be checked when the weeks were not read (sent: %j)', async (sent) => {
    const text = await show([entry('a', null), entry('b', null)], sent);
    expect(text).toContain(W.savedNotChecked);
    expect(text).not.toContain(W.allSent);
    expect(text).not.toContain('Name b');
  });

  it('a report with no roster reads as before', async () => {
    const text = await show(undefined, ['a']);
    expect(text).toContain(W.allSent);
    expect(text).not.toContain(W.savedNotChecked);
  });

  it('has English', async () => {
    const text = await show([entry('a', 4), entry('b', 3)], ['a'], { locale: 'en' });
    expect(text).toContain('A saved week that was not sent to the watchName b');
    expect(text).not.toMatch(/[\u0590-\u05FF]/);
  });
});

describe('days of an own week that did not go, beside days that did', () => {
  afterEach(cleanup);
  const part = (id: string, unsentDays: string[] | null, uncheckedDays: string[] = [], hasGarmin = true): RosterWithUnsent =>
    ({ ...entry(id, 4, hasGarmin), unsentDays, uncheckedDays });

  it('are named per trainee, and nothing says that all was sent', async () => {
    const text = await show([part('a', ['2026-12-21', '2026-12-23']), part('b', ['2026-12-24']), part('c', [])], ['a', 'b', 'c']);
    expect(W.partNotSent).toBe('ימים מהשבוע האישי שלא נשלחו לשעון');
    expect(text).toContain(`${W.partNotSent}Name a: יום שני 21.12, יום רביעי 23.12Name b: יום חמישי 24.12`);
    expect(text).not.toContain('Name c:');
    expect(text).not.toContain(W.allSent);
    expect(text).not.toContain(W.savedNotSent);
  });

  it('are named beside a send that failed', async () => {
    const text = await show([part('a', ['2026-12-23'])], ['a'], { status: 'failed' });
    expect(text).toContain(W.brokenOne);
    expect(text).toContain('Name a: יום רביעי 23.12');
  });

  it('a week with no row at all stays in its own line, once', async () => {
    const text = await show([part('a', []), part('b', ['2026-12-23'])], ['a']);
    expect(text).toContain(`${W.savedNotSent}Name b`);
    expect(text).not.toContain(W.partNotSent);
  });

  it('every day has a delivery: all sent; no Garmin is not asked', async () => {
    const text = await show([part('a', []), part('strava', ['2026-12-23'], ['2026-12-20'], false)], ['a']);
    expect(text).toContain(W.allSent);
    expect(text).not.toContain(W.partNotSent);
  });

  it('a passed day that could not be decided is not named, and is not "all sent"', async () => {
    const text = await show([part('a', [], ['2026-12-20'])], ['a']);
    expect(text).not.toContain(W.allSent);
    expect(text).not.toContain(W.partNotSent);
    expect(text).not.toContain(W.savedNotChecked);
  });

  it('not decided at all: says it was not checked', async () => {
    const text = await show([part('a', null)], ['a']);
    expect(text).toContain(W.savedNotChecked);
    expect(text).not.toContain(W.allSent);
  });

  it('has English', async () => {
    const text = await show([part('a', ['2026-12-21'])], ['a'], { locale: 'en' });
    expect(text).toContain('Days of their own week that were not sent to the watchName a: Monday 21.12');
    expect(text).not.toMatch(/[\u0590-\u05FF]/);
  });
});

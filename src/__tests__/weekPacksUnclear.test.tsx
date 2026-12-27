// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { MissedPayload } from '@/lib/academy/coach-tools-payload';
import type { DayPlanData, Draft } from '@/components/academy/book/types';
import { PACE_GROUPS_UNCLEAR_ANSWER } from '@/lib/plans/pace-group';

/**
 * R78-01: copying the club's week and changing a missed one answer 400 `pace-groups-unclear` when the packs'
 * marathon goals do not say which pack is 1, 2 or 3. The screen says that nothing was written and why;
 * any other failure keeps the general words.
 */

vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/components/tour/Hotspot', () => ({ Hotspot: ({ children }: { children: ReactNode }) => <>{children}</> }));

type Locale = 'he' | 'en';
const M = { he, en };
const wrap = (locale: Locale, node: ReactNode) => (
  <NextIntlClientProvider locale={locale} messages={M[locale]} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>
);
const text = () => document.body.textContent ?? '';
const press = async (label: string) => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes(label));
  await act(async () => { fireEvent.click(b!); });
};
const answers = (status: number, body: object) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
const missed: MissedPayload = {
  athleteId: 'a1', name: 'Dana', weekStart: '2026-12-13', missed: 2, planned: 4, rule: 'half', note: null, sessions: [],
  preselect: 'light', targetKm: 30, lightKm: 21, missedKm: 28,
} as unknown as MissedPayload;

/** Copy the club's week / change the missed one; what the page says after, and whether it called itself done. */
async function copy(locale: Locale) {
  const { GroupWeek } = await import('@/components/academy/book/WeekBoard');
  const onDone = vi.fn();
  render(wrap(locale, <GroupWeek athleteId="a1" weekStart="2026-12-13" days={[]} today="2026-12-14" name="Dana" replaces={false} onTake={() => {}} onDone={onDone} />));
  await press(M[locale].weekBoard.wholeWeek);
  return onDone;
}
async function change(locale: Locale) {
  const { MissedWeekScreen } = await import('@/components/academy/tools/MissedWeekScreen');
  const onDone = vi.fn();
  render(wrap(locale, <MissedWeekScreen missed={missed} thisWeek="2026-12-20" onClose={() => {}} onDone={onDone} onTalk={() => {}} />));
  await press(M[locale].academyTools.missed.apply);
  return onDone;
}

beforeAll(async () => {
  await import('@/components/academy/book/WeekBoard');
  await import('@/components/academy/tools/MissedWeekScreen');
}, 120_000);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('missed week: a plan that was not read is said, and next week is not called empty', async () => {
  const { MissedWeekScreen } = await import('@/components/academy/tools/MissedWeekScreen');
  const show = (over: Partial<MissedPayload>) => {
    cleanup();
    render(wrap('he', <MissedWeekScreen missed={{ ...missed, targetKm: null, ...over }} thisWeek="2026-12-20" onClose={() => {}} onDone={() => {}} onTalk={() => {}} />));
    return [text().includes(he.academyTools.missed.plannedEmpty), text().includes(he.loadError.partial)];
  };
  expect(show({})).toEqual([true, false]);
  expect(show({ kmUnread: true })).toEqual([false, true]);
});

describe.each([
  ['copy week', copy, (l: Locale) => M[l].weekBoard.packsUnclear, (l: Locale) => M[l].weekBoard.failed],
  ['missed week', change, (l: Locale) => M[l].academyTools.missed.packsUnclear.replace(/<\/?m>/g, ''), (l: Locale) => M[l].academyTools.error],
] as const)('%s', (_, go, unclear, general) => {
  it.each(['he', 'en'] as const)('%s: names the packs\u2019 goals when they are not clear', async (locale) => {
    answers(400, PACE_GROUPS_UNCLEAR_ANSWER);
    const onDone = await go(locale);
    expect(text()).toContain(unclear(locale));
    expect(text()).not.toContain(general(locale));
    expect(onDone).not.toHaveBeenCalled();
  });
  it('keeps the general words for any other refusal', async () => {
    for (const [status, body] of [[400, { error: 'bad' }], [500, {}]] as const) {
      answers(status, body);
      const onDone = await go('he');
      expect(text()).toContain(general('he'));
      expect(text()).not.toContain(unclear('he'));
      expect(onDone).not.toHaveBeenCalled();
      cleanup();
    }
  });
});

describe('send to more trainees', () => {
  const DAY = {
    date: '2026-12-15', weekStart: '2026-12-13', dayOfWeek: 2, lanesDiffer: false, hasClubWeek: true, existing: [],
    trainee: { id: 'a1', name: 'Dana', bandNumber: null, lane: 1, bandLane: null, thresholdSec: 240, hasGarmin: true },
  };
  const other = (id: string, name: string) => ({ id, name, thresholdSec: 250, hasGarmin: true, lane: 1, busy: false });
  async function sendOthers(locale: Locale) {
    const { SendScreen } = await import('@/components/academy/book/SendScreen');
    const data = { ...DAY, others: [other('a2', 'Noa'), other('a3', 'Gil')] } as unknown as DayPlanData;
    const draft = { source: 'senior', name: 'Easy 10', notes: null, entryId: null, kind: 'easy', original: null, model: null, steps: [] } as unknown as Draft;
    render(wrap(locale, <SendScreen data={data} draft={draft} day="Tue" primary={{ athleteId: 'a1', name: 'Dana', status: 'sent' }} onBack={() => {}} onClose={() => {}} />));
    await press(locale === 'he' ? 'לשלוח גם ל־2' : 'Also send to 2');
  }
  const count = (s: string) => text().split(s).length - 1;

  it.each(['he', 'en'] as const)('%s: gives the reason once, and marks each one as not sent', async (locale) => {
    answers(400, PACE_GROUPS_UNCLEAR_ANSWER);
    await sendOthers(locale);
    expect(count(M[locale].workoutBook.othersPacksUnclear)).toBe(1);
    expect(count(M[locale].workoutBook.result.failed)).toBe(2);
  });
  it('gives no reason for any other refusal', async () => {
    for (const [status, body] of [[400, { error: 'bad' }], [500, {}]] as const) {
      answers(status, body);
      await sendOthers('he');
      expect(count(he.workoutBook.othersPacksUnclear)).toBe(0);
      expect(count(he.workoutBook.result.failed)).toBe(2);
      cleanup();
    }
  });
});

it('says in Hebrew that nothing was written, with the pack word', () => {
  expect(he.weekBoard.packsUnclear).toMatch(/^השבוע לא הועתק\. .*יעדי המרתון.*דבוקה/);
  expect(he.workoutBook.othersPacksUnclear).toMatch(/^האימון לא נשלח למתאמנים הנוספים\. .*יעדי המרתון.*דבוקה/);
  expect(he.academyTools.missed.packsUnclear).toMatch(/^השבוע לא השתנה\. .*יעדי המרתון.*דבוקה/);
});

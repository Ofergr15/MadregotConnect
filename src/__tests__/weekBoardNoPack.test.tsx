// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/** A trainee who is in no pack: where the pack's week would be, the coach reads that there is none, in the app's words. */

const h = vi.hoisted(() => ({ data: undefined as unknown, v2: false }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}), useApi: () => ({ data: h.data, isLoading: false, error: undefined, mutate: vi.fn() }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/trainee/v2', () => ({ useTraineeV2: () => h.v2 }));
const { WeekBoard } = await import('@/components/academy/book/WeekBoard');

const text = (over: object, locale: 'he' | 'en' = 'he') => {
  h.data = {
    weekStart: '2026-12-20', weekEnd: '2026-12-26', today: '2026-12-23', athlete: { id: 't1', name: 'Trainee One' }, coachName: null, thresholdSec: null, referenceSec: 252, fromClub: false,
    totals: { doneKm: 0, plannedKm: 0, doneCount: 0, plannedCount: 0, doneSec: 0, plannedSec: 0, plannedLoad: null, doneLoad: null },
    workouts: [], restDays: [], unplanned: [], loadOk: false, test: null, canWatch: true, feedGap: null, joinedOn: null, canPlan: true, groupDays: [], ...over,
  };
  return render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><WeekBoard athleteId="t1" /></NextIntlClientProvider>).container.textContent!;
};
const NONE = 'אין שבוע של דבוקה';

afterEach(cleanup);

describe.each([[false], [true]])('the week board of a trainee in no pack, new layout: %s', (v2) => {
  beforeEach(() => { h.v2 = v2; });
  it('says it once, in Hebrew and in English', () => {
    const he1 = text({ groupWeekNotTheirs: true, athlete: { id: 't1', name: 'מתאמן אחד' } });
    expect(he1.split(`${NONE} למתאמן. התוכנית כאן היא רק השבוע האישי.`)).toHaveLength(2);
    cleanup();
    expect(text({ groupWeekNotTheirs: true })).toContain(`${NONE} ל־Trainee. התוכנית כאן היא רק השבוע האישי.`);
    cleanup();
    expect(text({ groupWeekNotTheirs: true }, 'en')).toContain("Trainee has no pack's week. The plan here is only their personal week.");
  });
  it('says nothing with a pack, to the trainee, of a plan kept elsewhere, or when the server does not say', () => {
    for (const over of [
      { groupDays: [{ date: '2026-12-22', name: 'Alpha' }] },
      { groupWeekNotTheirs: true, canPlan: false },
      { groupWeekNotTheirs: true, monitorOnly: true },
      {},
    ]) {
      expect(text(over)).not.toContain(NONE);
      cleanup();
    }
  });
});

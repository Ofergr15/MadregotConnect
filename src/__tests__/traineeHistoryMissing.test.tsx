import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** /api/academy/me with `missing: ['history']`: the weeks are not known, so no streak of 0 and no "still learning you". */

let api: (url: string) => unknown = () => undefined;
vi.mock('@/lib/api', () => ({
  useApi: (url: string | null) => ({ data: url ? api(url) : undefined, error: undefined, isLoading: false, mutate: async () => {} }),
}));

import { JourneyTiles } from '@/components/trainee/JourneyTiles';
import { MonthBoard } from '@/components/trainee/MonthBoard';
import { ProgressScreen } from '@/components/trainee/ProgressScreen';

const html = (node: React.ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>,
);
const tile = (out: string, label: string) => new RegExp(`<bdi dir="ltr">([^<]*)</bdi></b><span[^>]*>${label}</span>`).exec(out)?.[1];
const STREAK = he.trainee.tests.journey.streak;
const PARTIAL = he.loadError.partial;
const LEARNING = he.trainee.month.kmLearning;

describe('the tests behind the numbers were not read', () => {
  const progress = (over: object) => {
    api = () => ({
      status: { kind: 'ok' }, range: '3m', today: { fitness: 47, fatigue: 50, form: -3, ramp: 1, band: 'maintain', rampWord: 'maintaining' }, series: [], weekly: [],
      thresholdSec: null, basisTestDate: null, previousTest: null, firstLoadDate: null, formWeeks: [], raceDate: null, formTomorrow: null, testKind: 'none', ...over,
    });
    return html(<ProgressScreen athleteId="a1" gender="male" testsHref="/tests" />);
  };
  const NONE = [he.trainee.progress.threshold.none, he.trainee.home.form.hrEstimate];

  it('a part did not load, not "no test yet"', () => {
    const none = progress({});
    for (const words of NONE) expect(none).toContain(words);
    expect(none).not.toContain(PARTIAL);
    const out = progress({ testKind: null, testsUnread: true });
    for (const words of NONE) expect(out).not.toContain(words);
    expect(out).toContain(PARTIAL);
  });

  it('the plan was not read: a part did not load', () => {
    expect(progress({ planUnread: true })).toContain(PARTIAL);
  });
});

describe('the weeks behind the numbers were not read', () => {
  const journey = { monthsWithUs: 3, runs: 47, km: 486, planPct: null, streakWeeks: 0, longestKm: 21.3 };

  it('the streak is a dash; a real 0 stays 0', () => {
    expect(tile(html(<JourneyTiles journey={journey} />), STREAK)).toBe('0');
    expect(tile(html(<JourneyTiles journey={journey} historyMissing />), STREAK)).toBe('—');
  });

  const month = (missing?: ['history']) => {
    api = (url) => url.startsWith('/api/academy/month')
      ? { month: '2026-10', today: '2026-10-13', days: [], summary: { planned: 0, done: 0, km: 0, onPlan: 0, bitOff: 0, farOff: 0, missed: 0 } }
      : url.startsWith('/api/academy/load')
        ? { status: { kind: 'learning' }, weekly: [] }
        : { isMember: true, ...(missing ? { missing } : {}), km: { weeks: [], plannedKm: 40, avgKm: null }, week: { plannedCount: 4, completedCount: 1, workouts: [] } };
    return html(<MonthBoard athleteId="a1" onView={() => {}} onOpenDay={() => {}} />);
  };

  it('a run on a day with nothing planned is drawn grey and said, and opens', () => {
    api = (url) => (String(url).includes('/month') ? { month: '2026-12', today: '2026-12-28', summary: { done: 0, planned: 0, km: 9, onPlan: 0, bitOff: 0, farOff: 0, missed: 0 },
      days: [{ date: '2026-12-27', color: null, race: false, today: false, ran: true }, { date: '2026-12-28', color: null, race: false, today: true }] } : undefined);
    const out = html(<MonthBoard athleteId="a1" onView={() => {}} onOpenDay={() => {}} />);
    expect(out).toContain(`<button type="button" aria-label="27 · ${he.execution.unplannedTitle}"`);
    expect(out.split('#D5D6DE').length - 1).toBe(1);
    expect(out).toContain('aria-label="28 · ');
    expect(out).not.toContain(`<button type="button" aria-label="28 · `);
  });

  it('the month says part did not load, not that the trainee has too few weeks', () => {
    expect(month()).toContain(LEARNING);
    const out = month(['history']);
    expect(out).toContain(PARTIAL);
    expect(out).not.toContain(LEARNING);
  });
});

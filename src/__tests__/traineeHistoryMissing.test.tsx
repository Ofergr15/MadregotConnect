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

const html = (node: React.ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>,
);
const tile = (out: string, label: string) => new RegExp(`<bdi dir="ltr">([^<]*)</bdi></b><span[^>]*>${label}</span>`).exec(out)?.[1];
const STREAK = he.trainee.tests.journey.streak;
const PARTIAL = he.loadError.partial;
const LEARNING = he.trainee.month.kmLearning;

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

  it('the month says part did not load, not that the trainee has too few weeks', () => {
    expect(month()).toContain(LEARNING);
    const out = month(['history']);
    expect(out).toContain(PARTIAL);
    expect(out).not.toContain(LEARNING);
  });
});

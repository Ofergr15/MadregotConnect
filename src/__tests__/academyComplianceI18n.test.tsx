// @vitest-environment happy-dom
/**
 * AcademyCompliance moved from hardcoded Hebrew to `academyCompliance.*`. The Hebrew
 * sentences below are the pre-migration ones, spelled out, so the screen still reads
 * the same; the English pass opens everything and checks no Hebrew is left.
 */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const h = vi.hoisted(() => ({ data: {} as unknown }));
vi.mock('@/lib/api', () => ({
  useApi: () => ({ data: h.data, isLoading: false }),
  apiHeaders: async () => ({}),
}));

const { AcademyCompliance } = await import('@/components/AcademyCompliance');
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const done = {
  date: '2026-12-13', name: 'Intervals', completed: true,
  distance: { status: 'under', plannedMin: 10000, plannedMax: 12000, actual: 8000 },
  duration: { status: 'unknown', planned: 3000, actual: 2400, estimated: true },
  pace: { status: 'on_target', plannedMin: 210, plannedMax: 220, comparedMin: null, comparedMax: null, actual: 215 },
  score: 0.5, execution: null,
};
const missed = { ...done, date: '2026-12-14', name: 'Easy', completed: false };
const athlete = (id: string, avgAccuracy: number) => ({
  athleteId: id, name: `Runner ${id}`,
  week: { plannedCount: 2, completedCount: 2, completionRate: 1, avgScore: 0.5, avgAccuracy, gradedCount: 1, workouts: [done, missed] },
});
const report = (athletes: unknown[]) => ({ athletes, tolerances: { distance: 0.1, duration: 0.15, paceSec: 10 } });

async function openEverything(locale: 'he' | 'en') {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    aligned: false, segments: [],
    efforts: {
      verdict: 'partial', foundTotal: 3, neededTotal: 6, attemptedTotal: 5, reason: null, medianLapM: 400,
      requirements: [
        { needed: 6, distanceM: 400, paceMin: 210, paceMax: 220, found: 3, attempted: 5, paces: [212], verifiable: true },
        { needed: 4, distanceM: 80, paceMin: 180, paceMax: 180, found: 0, attempted: 0, paces: [], verifiable: false },
      ],
    },
  }))));
  const m = locale === 'he' ? he : en;
  const view = rtlRender(
    <NextIntlClientProvider locale={locale} messages={m} timeZone="Asia/Jerusalem">
      <AcademyCompliance />
    </NextIntlClientProvider>,
  );
  fireEvent.click(view.getByText(m.academyCompliance.legendShow));
  fireEvent.click(view.getByText('Runner a'));
  fireEvent.click(view.getByRole('button', { name: m.academyCompliance.segmentsTitle }));
  await waitFor(() => expect(view.container.textContent).toContain(m.academyCompliance.effortsNote));
  return view.container;
}

describe('AcademyCompliance copy', () => {
  it('Hebrew reads exactly as it did when it was hardcoded', async () => {
    h.data = report([athlete('a', 0.5), athlete('b', 0.4)]);
    const container = await openEverything('he');
    const text = container.textContent ?? '';
    for (const s of [
      'הביצוע בתוך הסטייה המותרת: ±10% במרחק, ±15% בזמן, ±10 שנ׳/ק״מ בקצב.',
      'מרחק מתחת + קצב בטווח — בוצע רק חלק מהאימון, אבל מה שבוצע היה בקצב שנקבע.',
      'ומציגה כמה מתוך כמה נמצאו.',
      '2/2 אימונים בוצעו',
      'מרחק:8.0 ק"מ/ 10.0 ק"מ–12.0 ק"ממתחת',
      "זמן:40 דק'/ לא נקבע—",
      'קצב:3:35/ק"מ/ 3:30–3:40/ק"מבטווח',
      'אין ציון דיוק',
      'בוצע חלקית — 3 מתוך 6 חזרות בקצב היעד',
      '5 מתוך 6 החזרות בוצעו, 3 מהן בקצב שנקבע.',
      '6×400 מ׳ ב-3:30–3:40/ק"מ',
      'נמדד על 2 מתוך 4 אימונים',
      '4 מתוך 4 אימונים',
      '2 מתאמנים מתחת ל־60% דיוק‏.',
    ]) expect(text).toContain(s);
    // The numbers inside Hebrew prose keep their LTR isolation.
    expect([...container.querySelectorAll('p bdi[dir="ltr"]')].map((n) => n.textContent)).toEqual(['2', '60%']);
  });

  it('one trainee below the bar is said in words', () => {
    h.data = report([athlete('a', 0.5)]);
    const { container } = rtlRender(
      <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyCompliance /></NextIntlClientProvider>,
    );
    expect(container.textContent).toContain('מתאמן אחד מתחת ל־60% דיוק‏.');
  });

  it.each([
    ['he', {}, 'חסרות חזרות', 'חסרים חלקים'],
    ['he', { partsNotReps: true }, 'חסרים חלקים', 'חסרות חזרות'],
    ['en', {}, 'Reps missing', 'Parts missing'],
    ['en', { partsNotReps: true }, 'Parts missing', 'Reps missing'],
  ] as const)('%s: parts missing %j reads "%s" under the workout', (locale, mark, says, not) => {
    const graded = { ...done, execution: { score: 61, direction: 'incomplete', ...mark } };
    const one = athlete('a', 0.61);
    h.data = report([{ ...one, week: { ...one.week, workouts: [graded] } }]);
    const view = rtlRender(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><AcademyCompliance /></NextIntlClientProvider>,
    );
    fireEvent.click(view.getByText('Runner a'));
    expect(view.container.textContent).toContain(says);
    expect(view.container.textContent).not.toContain(not);
  });

  it('English leaves no Hebrew on the screen, titles and labels included', async () => {
    h.data = report([athlete('a', 0.5), athlete('b', 0.4)]);
    const container = await openEverything('en');
    expect(container.textContent).toContain('2 trainees are below 60% accuracy.');
    expect(container.innerHTML).not.toMatch(/[֐-׿]/);
  });

  // The two fallbacks of useSegmentReport, reached when the route sends no efforts.
  const unaligned = async () => new Response(JSON.stringify({ aligned: false, segments: [] }));
  const offline = async () => { throw new Error('offline'); };
  it.each([
    ['he', 'no reason from the route', unaligned, 'נתוני מקטעים לא זמינים'],
    ['he', 'a failed load', offline, 'טעינת המקטעים נכשלה'],
    ['en', 'no reason from the route', unaligned, 'Segment data is not available'],
    ['en', 'a failed load', offline, 'Could not load the segments'],
  ] as const)('%s: the segments panel says why it is empty on %s', async (locale, _case, respond, expected) => {
    const fetchMock = vi.fn(respond);
    vi.stubGlobal('fetch', fetchMock);
    h.data = report([athlete('a', 0.5)]);
    const m = locale === 'he' ? he : en;
    const view = rtlRender(
      <NextIntlClientProvider locale={locale} messages={m} timeZone="Asia/Jerusalem"><AcademyCompliance /></NextIntlClientProvider>,
    );
    fireEvent.click(view.getByText('Runner a'));
    fireEvent.click(view.getByRole('button', { name: m.academyCompliance.segmentsTitle }));
    await waitFor(() => expect(view.container.textContent).toContain(expected));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

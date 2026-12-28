// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// Their own copy is still Hebrew-only; this file is about AcademyHome's.
vi.mock('@/components/academy/BandPaces', () => ({ BandPaces: () => null }));
vi.mock('@/components/academy/completion/TestApprovalCard', () => ({ TestApprovalCard: () => null, AfterApprovalNote: () => null }));

import { AcademyHome } from '@/components/academy/AcademyHome';

type Props = ComponentProps<typeof AcademyHome>;
const noop = () => {};

const member = (id: string, name: string, over: object = {}) => ({
  athleteId: id, name, approved: true, weekRuns: 3, weekKm: 30, attention: [], avatarUrl: null, band: null,
  academyCoachId: 'c1', academyCoachIds: ['c1'], academyCoachNames: ['Dana Levi'], hasPersonalPlan: true, hasGarmin: true, ...over,
});

const MEMBERS = [
  member('a', 'Noa Barak'),
  member('b', 'Yoav Cohen', { attention: ['low_adherence'], hasPersonalPlan: false, hasGarmin: false }),
  member('c', 'Raz Kedem', { weekRuns: 0, academyCoachId: null, academyCoachIds: [], academyCoachNames: [] }),
];
const team = (completionRate: number) => ({ members: 3, approved: 3, activeThisWeek: 2, weekKm: 1234.4, completionRate });
const week = (weekStart: string, trainees: number, joined = 0, left = 0) => ({ weekStart, trainees, existing: trainees - joined, joined, left });
const waiting = ['1', '2', '3', '4'].map((k) => ({ key: k, kind: 'dispatch', title: `T${k}`, sub: 'S', action: 'Go', ageHours: null, target: {} }));

function props(over: object = {}): Props {
  return {
    data: { members: MEMBERS, team: team(0.81), coaches: [{ coachId: 'c1', coachName: 'Dana Levi' }], bands: [], scope: 'academy' },
    prev: { team: team(0.77) },
    home: {
      weeks: [week('2026-11-29', 2), week('2026-12-06', 2), week('2026-12-13', 3, 1, 1)],
      month: { joined: 2, left: 1 }, funnel: { live: 4, forms: [], stuck: [] },
    },
    waiting, suggestion: { title: 'Title', sub: 'Sub', primary: 'Do' }, isLoading: false, capacity: 8, isManager: true,
    threadsCount: 5, threadsUnread: 1, onThreads: noop, onTrainee: noop,
    onSquare: noop, onSuggestion: noop, onSuggestionMore: noop, onQuick: noop, onWaiting: noop,
    ...over,
  } as unknown as Props;
}

const html = (locale: 'he' | 'en', over: object = {}) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <AcademyHome {...props(over)} />
    </NextIntlClientProvider>,
  );

/** After the taps: the whole waiting list open, and the last week's bar picked. */
function tapped(locale: 'he' | 'en') {
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <AcademyHome {...props()} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(container.querySelector('button.text-xs.font-extrabold')!);
  fireEvent.click(Array.from(container.querySelectorAll('svg[role="img"] g')).pop()!);
  return container.innerHTML;
}

const CASES: Record<string, object> = {
  manager: {},
  coach: { isManager: false },
  twoLeft: { home: { weeks: [], month: { joined: 0, left: 2 }, funnel: null } },
  empty: { data: undefined },
};

it('the suggestion card says that it was not saved, and only then', () => {
  expect(html('en', { suggestionFailed: 'Not saved' })).toMatch(/role="alert"[^>]*>Not saved</);
  expect(html('en')).not.toContain('role="alert"');
});

describe('AcademyHome copy', () => {
  afterEach(cleanup);

  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const out = html('he');
    expect(out).toMatch(/aria-label="עלייה".*?<\/span> <bdi dir="ltr">2<\/bdi> החודש/);
    expect(out).toContain('<bdi dir="ltr">1</bdi> עזב</span>');
    expect(out).toContain('<bdi dir="ltr">81%</bdi> מהתוכנית');
    expect(out).toContain('aria-label="מתאמנים לפי שבוע, 2 לפני 3 שבועות ו־3 השבוע"');
    expect(out).toContain('המתאמנים · <bdi dir="ltr">3</bdi>');
    expect(out).toContain('שיחות · <bdi dir="ltr">5</bdi>');
    expect(html('he', CASES.twoLeft)).toContain('<bdi dir="ltr">2</bdi> עזבו</span>');
    expect(html('he', CASES.coach)).toContain('המתאמנים שלי');
    expect(html('he', CASES.empty)).toContain('עוד אין מתאמנים באקדמיה');
  });

  it.each(Object.keys(CASES))('reads in English with no Hebrew left (%s)', (name) => {
    expect(html('en', CASES[name])).not.toMatch(/[א-ת]/);
  });

  it('names the picked week and folds the waiting list back, in both languages', () => {
    const heOut = tapped('he');
    expect(heOut).toContain('שבוע <bdi dir="ltr">13.12</bdi> · <bdi dir="ltr">3</bdi> מתאמנים · <bdi dir="ltr">+1</bdi> · <bdi dir="ltr">1</bdi> עזב</div>');
    expect(heOut).toContain('>פחות</button>');
    cleanup();
    const enOut = tapped('en');
    expect(enOut).toContain('Week of <bdi dir="ltr">13.12</bdi> · <bdi dir="ltr">3</bdi> trainees · <bdi dir="ltr">+1</bdi> · <bdi dir="ltr">1</bdi> left</div>');
    expect(enOut).toContain('>Less</button>');
    expect(enOut).not.toMatch(/[א-ת]/);
  });

  it('says the same numbers in English', () => {
    const out = html('en');
    expect(out).toMatch(/aria-label="Up".*?<\/span> <bdi dir="ltr">2<\/bdi> this month/);
    expect(out).toContain('<bdi dir="ltr">81%</bdi> of the plan');
    expect(out).toContain('aria-label="Trainees by week, from 2 (3 weeks ago) to 3 this week"');
  });
});

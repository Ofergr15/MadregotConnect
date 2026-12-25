// @vitest-environment happy-dom
// The coach space reads one feedback list on three screens. A list that was not read is said with a retry: no endless
// skeleton, no "0" on the pain chip, no runner card that just leaves the pain out. A kept list stays. Synthetic data only.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const TODAY = '2026-12-15';
const person = { id: 'a1', name: 'Test Runner', role: 'runner', groupName: 'A', status: 'active', approved: true, source: 'garmin', lastRunDay: TODAY, lastSeenAt: `${TODAY}T08:00:00Z` };
const list = { items: [{ id: 'f1', athleteId: 'a1', name: 'Test Runner', createdAt: `${TODAY}T08:00:00Z`, pain: true, painDetail: 'knee', comment: null, wantsFeedback: true, messages: [] }] };
const mutate = vi.fn();
let feedback: { data?: unknown; error?: Error };

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: () => ({ data: undefined }) }));
vi.mock('@/components/coach-space/shared', async (orig) => ({
  ...(await orig<object>()),
  usePeople: () => ({ data: { people: [person], today: TODAY } }),
  useVolume: () => ({ data: { weeks: ['2026-12-06', '2026-12-13'], athletes: [{ athleteId: 'a1', squad: 'A', series: [10, 20], thisWeekKm: 20, thisWeekRuns: 1, avgKm: 15, peakKm: 20 }] } }),
  useFeedback: () => ({ ...feedback, mutate }),
  useOpenRunner: () => () => {},
  useWeek: () => ({ week: { data: undefined }, watch: { data: undefined } }),
}));
// First: shared.tsx imports the card itself, and through it the card would get the real hooks.
const { RunnerCard } = await import('@/components/coach-space/RunnerCard');
const { CoachToday } = await import('@/components/coach-space/Today');
const { CoachRunners } = await import('@/components/coach-space/Runners');

const note = he.loadError.partial;
const t = he.coachSpaceRunners;
const show = (el: React.ReactNode) => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>); };
const text = () => document.body.textContent!;
const button = (s: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent!.startsWith(s))!;
const failed = new Error('500');

beforeEach(() => { mutate.mockClear(); feedback = { error: failed }; });
afterEach(cleanup);

describe('not read', () => {
  it.each([['today', <CoachToday key="t" />], ['runners', <CoachRunners key="r" />], ['runner card', <RunnerCard key="c" athleteId="a1" />]] as const)('%s: said, and the retry reads it again', (_n, el) => {
    show(el);
    expect(text()).toContain(note);
    fireEvent.click(button(he.loadError.retry));
    expect(mutate).toHaveBeenCalledTimes(1);
  });
  it('today: not "nothing is waiting"', () => {
    show(<CoachToday />);
    expect(text()).not.toContain(he.coachSpaceToday.waitingEmpty);
  });
  it('runners: the pain chip has no number, the others keep theirs, and choosing it does not say nobody has pain', () => {
    show(<CoachRunners />);
    expect(button(t.pain).textContent).toBe(t.pain);
    expect(button(t.all).textContent).toBe(`${t.all}1`);
    expect(text()).toContain('Test Runner');
    fireEvent.click(button(t.pain));
    expect(text()).not.toContain(t.empty);
    expect(text()).toContain(note);
  });
});

it('still loading: no note and no number', () => {
  feedback = {};
  show(<CoachRunners />);
  expect(button(t.pain).textContent).toBe(t.pain);
  expect(text()).not.toContain(note);
});

it.each([['read', undefined], ['kept after a failed refresh', failed]] as const)('%s: the list shows, without a note', (_n, error) => {
  feedback = { data: list, error };
  show(<><CoachToday /><CoachRunners /><RunnerCard athleteId="a1" /></>);
  expect(text()).not.toContain(note);
  expect(button(t.pain).textContent).toBe(`${t.pain}1`);
  expect(text()).toContain(t.flagPain);
  expect(text()).toContain(he.coachSpaceRunnerCard.recentFeedback);
  expect(text().match(/knee/g)!.length).toBeGreaterThanOrEqual(2); // today's waiting list and the card
});

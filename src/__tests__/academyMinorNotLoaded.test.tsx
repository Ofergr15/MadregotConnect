// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** R126-06: a mark that was not saved goes back, and a week or applicants that did not load are not shown as none. */

const api = vi.hoisted(() => ({ of: (() => ({})) as (url: string) => object, mutate: vi.fn(async () => {}) }));
vi.mock('@/lib/api', async (o) => ({
  ...(await o<object>()), apiHeaders: async () => ({}),
  useApi: (url: string | null) => ({ data: undefined, error: undefined, isLoading: false, mutate: api.mutate, ...(url ? api.of(url) : {}) }),
}));
// The sheet animates in: here it is there at once.
vi.mock('@/components/ui', async (o) => ({
  ...(await o<object>()), Sheet: ({ open, children }: { open: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => '/dashboard' }));
vi.mock('@/components/academy/AcademyTrendChart', () => ({ AcademyTrendChart: () => null }));
vi.mock('@/components/academy/BandPaces', () => ({ BandPaces: () => null }));
vi.mock('@/components/academy/CoachPairing', () => ({ CoachPairing: () => null }));
vi.mock('@/components/profile/AthleteProgress', () => ({ AthleteProgress: () => null }));
const { TraineeSetupBanner } = await import('@/components/academy/TraineeSetup');
const { MemberSheet } = await import('@/components/academy/MemberSheet');
const { AcademyOverview } = await import('@/components/academy/AcademyOverview');
const wrap = (node: ReactNode) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>;
const text = () => document.body.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
const press = (label: string) => act(async () => { fireEvent.click(button(label)!); });
let answers: Array<() => Promise<Response>> = [];
const ok = (body: object = {}) => async () => new Response(JSON.stringify(body));
const bad = (status: number) => async () => new Response('{"error":"x"}', { status });
beforeEach(() => {
  answers = []; api.mutate.mockClear(); api.of = () => ({});
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT' || String(url).includes('/adherence')) return answers.shift()!();
    return new Response('{}');
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the trainee's setup", () => {
  const SETUP = {
    name: 'Dana', coachingType: null, bandId: 'b1', bands: [{ id: 'b1', name: 'Band One' }, { id: 'b2', name: 'Band Two' }, { id: 'b3', name: 'Band Three' }],
    candidateId: null, tested: true, fromTrainee: { medicalHistory: null, medicalDetails: null }, missing: ['goal'],
  };
  const open = async () => {
    api.of = () => ({ data: SETUP });
    render(wrap(<TraineeSetupBanner athleteId="a1" />));
    await press(he.traineeSetup.complete);
  };
  const marked = () => [...document.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent).join();

  it('refused: the old one is marked again', async () => {
    answers = [bad(500)];
    await open();
    await press('Band Two');
    expect(marked()).toContain('Band One');
    expect(marked()).not.toContain('Band Two');
    expect(text()).toContain(he.traineeSetup.saveFailed);
    expect(api.mutate).not.toHaveBeenCalled();
  });
  it('back to the last one that was stored, not to the first', async () => {
    answers = [ok(), bad(500)];
    await open();
    await press('Band Two');
    await press('Band Three');
    expect(marked()).toContain('Band Two');
  });
  it('another one chosen meanwhile stays', async () => {
    let fail!: (r: Response) => void;
    answers = [() => new Promise((r) => { fail = r; }), ok()];
    await open();
    await press('Band Two');
    await press('Band Three');
    await act(async () => { fail(new Response('{}', { status: 500 })); });
    expect(marked()).toContain('Band Three');
  });
  it('no answer: what is stored is read', async () => {
    answers = [async () => { throw new TypeError('x'); }];
    await open();
    await press('Band Two');
    expect(marked()).toContain('Band One');
    expect(api.mutate).toHaveBeenCalledTimes(1);
  });
});

describe('the member card', () => {
  const MEMBER = {
    athleteId: 'a1', name: 'Dana Levi', avatarUrl: null, approved: true, attention: [], academyJoinedOn: null,
    academyCoachId: null, academyCoachName: null, academyCoachIds: [], academyCoachNames: [], band: null,
    plannedCount: 0, completedCount: 0, weekKm: 12, weekRuns: 1, weekDurationMin: 60, totalKm: 40, totalRuns: 5, daysSinceActivity: 1,
  } as never;
  const open = () => act(async () => { render(wrap(<MemberSheet member={MEMBER} weekStart="2026-12-13" onOpenChange={() => {}} />)); });

  it('a week that did not load is said, and read again on a tap', async () => {
    answers = [bad(503), ok({ athletes: [] })];
    await open();
    expect(text()).toContain(he.trainee.week.error);
    expect(text()).not.toContain(he.academy.noPlannedWorkouts);
    await press(he.loadError.retry);
    expect(text()).toContain(he.academy.noPlannedWorkouts);
    expect(text()).not.toContain(he.trainee.week.error);
  });
});

describe('the academy home', () => {
  const member = (name: string) => ({
    athleteId: name, name, avatarUrl: null, approved: true, attention: [], academyJoinedOn: null, academyCoachId: null,
    academyCoachName: null, academyCoachIds: [], academyCoachNames: [], band: null, plannedCount: 0, completedCount: 0, weekKm: 1, daysSinceActivity: 1,
  });
  const show = (scope: string, candidates: object) => {
    api.of = (url) => (url === '/api/academy/candidates' ? candidates : {});
    const data = {
      scope, weekStart: '2026-12-13', groups: [], bands: [], members: [member('Dana')], coaches: [], pending: { registrations: 0, results: 0 },
      team: { members: 1, approved: 1, activeThisWeek: 1, completionRate: 1, weekKm: 1 },
    };
    render(wrap(<AcademyOverview data={data as never} isLoading={false} weekStart="2026-12-13" onWeekChange={() => {}} onSelectMember={() => {}} onGoTab={() => {}} onChanged={() => {}} />));
    return text().includes(he.candidateFunnel.loadError);
  };
  it('applicants that did not load are said, with a retry', async () => {
    expect(show('academy', { error: new Error('x') })).toBe(true);
    await press(he.loadError.retry);
    expect(api.mutate).toHaveBeenCalledTimes(1);
  });
  it('loaded, or not theirs to see: nothing is said', () => {
    expect(show('academy', { data: { candidates: [], events: [] } })).toBe(false);
    cleanup();
    expect(show('coach', { error: new Error('x') })).toBe(false);
  });
});

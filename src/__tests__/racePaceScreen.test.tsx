// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { axeIssues } from './helpers/a11y';

/**
 * Race Pace web screen (components/games/RacePaceGame) and the home card: the menus around the engine, what is
 * read and saved through /api/games/race-pace, and that the card shows only with the flag on.
 */

const h = vi.hoisted(() => ({
  onState: null as null | ((s: string, i: Record<string, number>) => void),
  calls: [] as string[],
  flag: false,
}));
vi.mock('@/lib/games/race-pace/engine', () => ({
  GAME_H: 512,
  COURSE_LIST: [{ id: 'yarkon' }, { id: 'valencia' }],
  PACKS: { 1: { topPace: 210 }, 2: { topPace: 220 }, 3: { topPace: 225 } },
  CHARACTERS: [{ id: 'club' }, { id: 'josel' }, { id: 'shalev' }],
  renderPortrait: () => {},
  createRacePace: (o: { onState: (s: string, i: Record<string, number>) => void }) => {
    h.onState = o.onState;
    const rec = (name: string) => (...a: unknown[]) => { h.calls.push(`${name}${a.length ? ':' + JSON.stringify(a[0]) : ''}`); };
    return {
      start: rec('start'), revive: rec('revive'), giveUp: rec('giveUp'), finish: rec('finish'), reset: rec('reset'),
      pause: rec('pause'), resume: rec('resume'), act: rec('act'), setBests: () => {}, setMuted: rec('setMuted'),
      setCourse: rec('setCourse'), setPack: rec('setPack'), setCharacter: rec('setCharacter'), resize: () => {}, state: () => 'ready', destroy: rec('destroy'),
    };
  },
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ authorization: 'Bearer t' }) }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => h.flag }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

const { RacePaceGame } = await import('@/components/games/RacePaceGame');
const { RacePaceCard } = await import('@/components/home/RacePaceCard');
const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="he" messages={he}>{ui}</NextIntlClientProvider>);

const bests = (personalBest: number | null) => ({
  course: 'yarkon', personalBest, clubBest: { name: 'נועה', meters: 4100 },
  board: [{ athleteId: 'a', name: 'נועה', avatarUrl: null, meters: 4100, me: false }],
});
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  h.calls = []; h.onState = null; h.flag = false;
  localStorage.clear();
  let marks = 0;
  fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    new Response(JSON.stringify({ ...bests(init?.method === 'POST' ? 5000 : 1200), runToken: `mark-${++marks}` }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Race Pace screen', () => {
  it('offers three runners, Josel and Shalev among them, and remembers the pick', async () => {
    const { getAllByRole } = wrap(<RacePaceGame />);
    const josel = getAllByRole('button').find((b) => b.textContent === 'Josel')!;
    await act(async () => { fireEvent.click(josel); });
    expect(josel.getAttribute('aria-pressed')).toBe('true');
    expect(h.calls).toContain('setCharacter:"josel"');
    expect(localStorage.getItem('race_pace_runner')).toBe('josel');
  });

  it('offers the three packs with their top pace, and remembers the pick', async () => {
    const { getByText, getAllByRole } = wrap(<RacePaceGame />);
    expect(getByText('עד 3:30 לק"מ')).toBeTruthy();
    expect(getByText('עד 3:45 לק"מ')).toBeTruthy();
    const pack3 = getAllByRole('button').find((b) => b.textContent?.includes('דבוקה 3'))!;
    await act(async () => { fireEvent.click(pack3); });
    expect(pack3.getAttribute('aria-pressed')).toBe('true');
    expect(h.calls).toContain('setPack:3');
    expect(localStorage.getItem('race_pace_pack')).toBe('3');
  });

  it('opens on the start screen with both courses, my best and the club best, and no axe issues', async () => {
    const { container, getByText, findByText } = wrap(<RacePaceGame />);
    expect(getByText(he.racePace.course_yarkon)).toBeTruthy();
    expect(getByText(he.racePace.course_valencia)).toBeTruthy();
    await findByText(/1,200|1,200/);
    expect(container.textContent).toContain('נועה');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/games/race-pace?course=yarkon');
    expect(await axeIssues(container)).toEqual([]);
  });

  it('picking a course moves the engine and reads that course', async () => {
    const { getByText } = wrap(<RacePaceGame />);
    fireEvent.click(getByText(he.racePace.course_valencia));
    expect(h.calls).toContain('setCourse:"valencia"');
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => c[0] === '/api/games/race-pace?course=valencia')).toBe(true));
  });

  it('Run starts the engine; a crash with gels offers one; the end of a run is saved and shown', async () => {
    const { getByText, findByText } = wrap(<RacePaceGame />);
    await findByText(/1,200/);
    fireEvent.click(getByText(he.racePace.run));
    expect(h.calls).toContain('start');
    act(() => h.onState!('running', { meters: 0, gels: 0, reviveSecondsLeft: 0, gelsUsed: 0, durationMs: 0 }));
    fireEvent.click(getByText('II'));
    expect(h.calls).toContain('pause');
    act(() => h.onState!('revive', { meters: 800, gels: 2, reviveSecondsLeft: 4, gelsUsed: 0, durationMs: 50_000 }));
    fireEvent.click(getByText('לקחת ג׳ל (נשארו 2)'));
    expect(h.calls).toContain('revive');
    act(() => h.onState!('over', { meters: 5000, gels: 0, reviveSecondsLeft: 0, gelsUsed: 1, durationMs: 300_000 }));
    await findByText(he.racePace.newPb);
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    expect(JSON.parse((post[1] as RequestInit).body as string)).toEqual({ course: 'yarkon', meters: 5000, durationMs: 300_000, gelsUsed: 1, runToken: 'mark-1' });
    fireEvent.click(getByText(he.racePace.again));
    expect(h.calls.filter((c) => c === 'start')).toHaveLength(2);
  });

  it('does not call a run a new best while the saved best has not loaded, and takes the answer from the save', async () => {
    let releaseGet: () => void = () => {};
    const getDone = new Promise<void>((r) => { releaseGet = r; });
    let postAnswer = false;
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({ ...bests(9000), newPersonalBest: postAnswer }), { status: 200 });
      await getDone; // the first read of the saved best is still on its way
      return new Response(JSON.stringify(bests(9000)), { status: 200 });
    });
    const { getByText, findByText, queryByText } = wrap(<RacePaceGame />);
    fireEvent.click(getByText(he.racePace.run));
    act(() => h.onState!('over', { meters: 700, gels: 0, reviveSecondsLeft: 0, gelsUsed: 0, durationMs: 60_000 }));
    await findByText(he.racePace.youRan);
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(true));
    expect(queryByText(he.racePace.newPb)).toBeNull();

    // the next run, with the server saying it beat the saved best
    postAnswer = true;
    fireEvent.click(getByText(he.racePace.again));
    act(() => h.onState!('over', { meters: 9500, gels: 0, reviveSecondsLeft: 0, gelsUsed: 0, durationMs: 500_000 }));
    await findByText(he.racePace.newPb);
    releaseGet();
  });

  it('does not call a run a new best when the save says it was not one', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({ ...bests(9000), newPersonalBest: false }), { status: 200 });
      return new Response('{}', { status: 500 }); // the first read failed
    });
    const { getByText, findByText, queryByText } = wrap(<RacePaceGame />);
    fireEvent.click(getByText(he.racePace.run));
    act(() => h.onState!('over', { meters: 700, gels: 0, reviveSecondsLeft: 0, gelsUsed: 0, durationMs: 60_000 }));
    await findByText(he.racePace.youRan);
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(queryByText(he.racePace.newPb)).toBeNull();
  });

  it('sends the run mark it held when the run started, not one that came during the run', async () => {
    const { getByText, findByText } = wrap(<RacePaceGame />);
    await findByText(/1,200/);
    fireEvent.click(getByText(he.racePace.run)); // starts with mark-1
    act(() => h.onState!('over', { meters: 300, gels: 0, reviveSecondsLeft: 0, gelsUsed: 0, durationMs: 30_000 }));
    await waitFor(() => expect(fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(1));
    fireEvent.click(getByText(he.racePace.again)); // the save answered with mark-2
    act(() => h.onState!('over', { meters: 400, gels: 0, reviveSecondsLeft: 0, gelsUsed: 0, durationMs: 40_000 }));
    await waitFor(() => expect(fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(2));
    const sent = fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => JSON.parse((c[1] as RequestInit).body as string).runToken);
    expect(sent).toEqual(['mark-1', 'mark-2']);
  });

  it('says so when scores are not saved yet (migration 470 not pasted), and still plays', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 503 }));
    const { findByText, getByText } = wrap(<RacePaceGame />);
    await findByText(he.racePace.notSetUp);
    fireEvent.click(getByText(he.racePace.run));
    expect(h.calls).toContain('start');
  });

  it('sends no save and shows no "couldn\'t save" line when a run ends before 470 is pasted', async () => {
    // As the route answers then: the board read 503 with no run mark, and a save without a mark 400.
    fetchMock.mockImplementation(async (_url: unknown, init?: RequestInit) =>
      new Response('{}', { status: init?.method === 'POST' ? 400 : 503 }));
    const { findByText, getByText, queryByText } = wrap(<RacePaceGame />);
    await findByText(he.racePace.notSetUp);
    fireEvent.click(getByText(he.racePace.run));
    act(() => h.onState!('over', { meters: 300, gels: 0, reviveSecondsLeft: 0, gelsUsed: 0, durationMs: 30_000 }));
    await findByText(he.racePace.youRan);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(0);
    expect(queryByText(he.racePace.saveFailed)).toBeNull();
  });
});

describe('Race Pace home card', () => {
  it('does not import the game engine into the home screen', () => {
    const source = readFileSync('src/components/home/RacePaceCard.tsx', 'utf8');
    expect(source).not.toMatch(/^import .*race-pace\/engine/m);
  });
  it('shows nothing while the flag is off, and a link into the game when it is on', () => {
    h.flag = false;
    expect(wrap(<RacePaceCard />).container.innerHTML).toBe('');
    cleanup();
    h.flag = true;
    const link = wrap(<RacePaceCard />).container.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/dashboard/race-pace');
  });
});

// @vitest-environment happy-dom
// Runners' own actions whose save failed in silence, or was shown as done. Each is asked with a refusal, with no answer
// at all, and with a good save, which must say nothing. Synthetic people only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => {
  const person = { id: 'a2', name: 'Synthetic Runner', avatarUrl: null, pack: 1 };
  const pack = { faces: [], count: 0 };
  const day = '2026-12-26';
  return {
    write: 'refuse' as 'refuse' | 'throw' | 'ok', writes: 0,
    data: {
      '/api/attendance/lineup': { homeIndex: 0, mine: null, total: 0, packs: [0, 1, 2].map((index) => ({ ...pack, index })) },
      '/api/surveys/s1': { survey: { options_he: ['כן', 'לא'], closes_at: null }, myResponse: null, results: null },
      '/api/runs/meetups': { today: '2026-12-24', meetups: [{
        id: 'm1', host: person, date: day, startTime: '06:00', location: 'Park', lat: null, lng: null, kind: null, plannedPace: null,
        distanceKm: 10, notes: null, pack: 1, going: [person], isHost: false, joined: false, messageCount: 0,
      }] },
      '/api/athletes/discover': { athletes: [{ id: 'a2', name: 'Synthetic Runner', avatarUrl: null, groupName: null, isFollowing: false }] },
    } as Record<string, unknown>,
  };
});
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => ({ data: h.data[(key ?? '').split('?')[0]], isLoading: false, mutate: async () => {} }),
}));
import { SessionRsvp } from '@/components/feed/SessionRsvp';
import { SurveyVote } from '@/components/feed/SurveyVote';
import { RunTogetherStrip } from '@/components/run-together/FeedStrip';
import { MemberDiscovery } from '@/components/MemberDiscovery';
import { PersonalInfo } from '@/components/PersonalInfo';

beforeEach(() => {
  h.writes = 0;
  localStorage.setItem('athlete_id', 'a1');
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { method?: string; body?: string }) => {
    if (!init?.method) return new Response(JSON.stringify({ athlete: { name: 'Synthetic Member', discoverable: true } }));
    h.writes += 1;
    if (h.write === 'throw') throw new TypeError('offline');
    // A good save answers with what it kept, as PUT /api/athletes/me does.
    return h.write === 'ok' ? new Response(JSON.stringify({ athlete: JSON.parse(init.body ?? '{}') })) : new Response('{}', { status: 503 });
  }));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

const alerts = () => Array.from(document.querySelectorAll('[role="alert"]')).map((e) => e.textContent);
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text));
async function press(node: React.ReactElement, find: () => Element | null | undefined) {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>); });
  await vi.waitFor(() => expect(find()).toBeTruthy());
  await act(async () => { fireEvent.click(find()!); });
  await vi.waitFor(() => expect(h.writes).toBe(1));
}

describe.each(['refuse', 'throw', 'ok'] as const)('the server: %s', (write) => {
  beforeEach(() => { h.write = write; });
  const said = (words: string) => vi.waitFor(() => expect(alerts()).toEqual(write === 'ok' ? [] : [words]));
  const SAVE = he.manageMembersSheets.saveFailed;
  const ACTION = he.notificationRouting.actionFailed;

  it('coming to the session: the card moves on only after a save', async () => {
    const answered = vi.fn();
    await press(<SessionRsvp weekStart="2026-12-20" day={6} paces={[null, null, null]} whenLabel="x" onAnswered={answered} />, () => button(he.nextSession.comingWith));
    await said(SAVE);
    await vi.waitFor(() => expect(answered).toHaveBeenCalledTimes(write === 'ok' ? 1 : 0));
  });
  it('a vote in a poll', async () => { await press(<SurveyVote surveyId="s1" myAthleteId="a1" />, () => button('כן')); await said(SAVE); });
  it('hiding a run from the feed', async () => {
    await press(<RunTogetherStrip />, () => document.querySelector(`[aria-label="${he.runTogether.feedHide}"]`)); await said(ACTION);
  });
  it('following a member', async () => {
    await press(<MemberDiscovery viewerId="a1" />, () => button(he.profile.discoverFollow));
    await said(ACTION);
    expect(button(he.profile.discoverFollowing) !== undefined).toBe(write === 'ok');
  });
  it('the privacy switch shows what is stored', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const find = () => document.querySelector('[role="switch"]');
    await press(<PersonalInfo athleteId="a1" />, find);
    // The old value is read twice, two seconds apart, before it is called not saved.
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(alerts()).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await said(SAVE);
    expect(find()?.getAttribute('aria-checked')).toBe(write === 'ok' ? 'false' : 'true');
  });
});

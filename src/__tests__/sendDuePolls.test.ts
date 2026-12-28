import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlannedPoll, PlannedPollStore } from '@/lib/week-setup/planned-polls';

// The cron tick's stage that sends the week's planned polls. Pinned: a poll goes out once,
// it is marked published BEFORE sending (a tick that dies must not resend), and one poll
// failing does not stop the next. Synthetic data only.

let stored: PlannedPollStore = {};
const saves: PlannedPollStore[] = [];
const created: string[] = [];
let failQuestion: string | null = null;
/** What staff do right after the list was read, once. */
let meanwhile: (() => void) | null = null;

vi.mock('@/lib/app-setting', () => ({
  changeSetting: async (_db: unknown, _key: string, _none: unknown, change: (now: PlannedPollStore) => PlannedPollStore) => {
    stored = structuredClone(change(structuredClone(stored))); saves.push(structuredClone(stored));
  },
}));
vi.mock('@/lib/week-setup/server', () => ({
  readSetting: async () => { const was = structuredClone(stored); meanwhile?.(); meanwhile = null; return was; },
  logWeek: async () => {},
}));
vi.mock('@/lib/surveys', () => ({
  SurveyExists: class extends Error {},
  dayBeforePushSoon: async () => null,
  createAndSendSurvey: async (o: { questionHe: string }) => {
    if (o.questionHe === failQuestion) throw new Error('survey insert failed');
    created.push(o.questionHe);
    return { survey: { id: `s-${created.length}` } };
  },
}));
vi.mock('@/lib/publish/server', () => ({ publishClubPost: async () => {} }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-01' }));

const { sendDuePolls } = await import('@/lib/week-setup/planned-polls-server');

const NOW = new Date('2026-12-01T10:00:00Z');
const poll = (id: string, over: Partial<PlannedPoll> = {}): PlannedPoll => ({
  id, question: `Q ${id}`, options: ['yes', 'no'], closesAt: null, multi: false, anonymous: false,
  audienceType: 'all', audienceId: null, sendAt: '2026-12-01T09:00:00Z', feed: false,
  by: 'Coach', byId: null, email: 'coach@example.test', createdAt: '2026-11-28T10:00:00Z', ...over,
});

beforeEach(() => { stored = {}; saves.length = 0; created.length = 0; failQuestion = null; meanwhile = null; });

describe('sendDuePolls', () => {
  it('sends nothing and writes nothing when no poll is due', async () => {
    stored = { '2026-11-29': [poll('a', { sendAt: '2026-12-02T09:00:00Z' })] };
    expect(await sendDuePolls({} as never, NOW)).toBe(0);
    expect(saves).toEqual([]);
  });

  it('marks the poll published before sending, then records the survey id', async () => {
    stored = { '2026-11-29': [poll('a')] };
    expect(await sendDuePolls({} as never, NOW)).toBe(1);
    expect(saves).toHaveLength(2);
    expect(saves[0]['2026-11-29'][0].publishedAt).toBe(NOW.toISOString());
    expect(saves[0]['2026-11-29'][0].surveyId).toBeUndefined();
    expect(saves[1]['2026-11-29'][0].surveyId).toBe('s-1');
  });

  it('a poll added while the approvals are read stays on the list; one taken off or changed is not sent as it was', async () => {
    stored = { '2026-11-29': [poll('a'), poll('b'), poll('c')] };
    meanwhile = () => { stored = { '2026-11-29': [poll('a'), poll('c', { question: 'Q new' }), poll('d', { sendAt: '2026-12-02T09:00:00Z' })] }; };
    expect(await sendDuePolls({} as never, NOW)).toBe(1);
    expect(created).toEqual(['Q a']);
    expect(stored['2026-11-29'].map((p) => [p.id, !!p.publishedAt]).sort()).toEqual([['a', true], ['c', false], ['d', false]]);
    expect(await sendDuePolls({} as never, new Date(NOW.getTime() + 5 * 60_000))).toBe(1);
    expect(created).toEqual(['Q a', 'Q new']);
  });

  it('never sends the same poll on the next tick', async () => {
    stored = { '2026-11-29': [poll('a')] };
    await sendDuePolls({} as never, NOW);
    expect(await sendDuePolls({} as never, new Date(NOW.getTime() + 5 * 60_000))).toBe(0);
    expect(created).toEqual(['Q a']);
  });

  it('a failing poll is recorded with its error and does not stop the next one', async () => {
    stored = { '2026-11-29': [poll('a', { sendAt: '2026-12-01T08:00:00Z' }), poll('b')] };
    failQuestion = 'Q a';
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await sendDuePolls({} as never, NOW)).toBe(1);
    err.mockRestore();
    const [a, b] = stored['2026-11-29'];
    expect(a.error).toBe('survey insert failed');
    expect(a.surveyId).toBeUndefined();
    expect(b.surveyId).toBe('s-1');
    // and a failed poll is not retried forever
    expect(await sendDuePolls({} as never, new Date(NOW.getTime() + 5 * 60_000))).toBe(0);
  });
});

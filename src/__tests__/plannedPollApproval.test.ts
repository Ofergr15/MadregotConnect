import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlannedPoll, PlannedPollStore } from '@/lib/week-setup/planned-polls';

// A planned poll with `send_approval_gate` on: what was approved is what goes out. Two people work on the list at once, so it is
// read again when the poll is marked, and a poll that is not the one that was asked about waits. Synthetic data only.

type Say = null | 'wait' | 'drop' | ((send: () => Promise<string>) => Promise<string | null>);
const h = vi.hoisted(() => ({ stored: {} as unknown, created: [] as string[], asked: [] as string[], rules: [] as string[], ask: (() => null) as (words: string) => unknown }));
vi.mock('@/lib/app-setting', () => ({ changeSetting: async (_db: unknown, _key: string, _none: unknown, change: (now: unknown) => unknown) => { h.stored = structuredClone(change(structuredClone(h.stored))); } }));
vi.mock('@/lib/week-setup/server', () => ({ readSetting: async () => structuredClone(h.stored), logWeek: async () => {} }));
vi.mock('@/lib/surveys', () => ({
  SurveyExists: class extends Error {}, dayBeforePushSoon: async () => null, surveyAudienceIds: async () => ['r1', 'r2'],
  createAndSendSurvey: async (o: { questionHe: string }) => { h.created.push(o.questionHe); return { survey: { id: `s-${h.created.length}` } }; },
}));
vi.mock('@/lib/publish/server', () => ({ publishClubPost: async () => {} }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-01' }));
vi.mock('@/lib/notifications/send-approval', async (orig) => ({
  ...(await orig<typeof import('@/lib/notifications/send-approval')>()),
  asksAhead: async () => true,
  askTimed: async (_db: unknown, a: { rule: unknown; texts: Array<{ title: string }> }) => { h.rules.push(JSON.stringify(a.rule)); h.asked.push(a.texts[0].title); return h.ask(a.texts[0].title); },
}));
const { sendDuePolls } = await import('@/lib/week-setup/planned-polls-server');

const NOW = new Date('2026-12-01T10:00:00Z');
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const WEEK = '2026-11-29';
const poll = (id: string, over: Partial<PlannedPoll> = {}): PlannedPoll => ({
  id, question: `Q ${id}`, options: ['yes', 'no'], closesAt: null, multi: false, anonymous: false, audienceType: 'all', audienceId: null,
  sendAt: '2026-12-01T09:59:00Z', feed: false, by: 'Coach', byId: null, email: 'coach@example.test', createdAt: '2026-11-28T10:00:00Z', ...over,
});
const list = () => (h.stored as PlannedPollStore)[WEEK];
const says = (fn: (words: string) => Say) => { h.ask = fn; };
const goes: Say = (send) => send();

beforeEach(() => { h.stored = { [WEEK]: [poll('a')] }; h.created = []; h.asked = []; h.rules = []; says(() => goes); });

describe('a planned poll and the approval', () => {
  it('approved: sent once', async () => {
    expect(await sendDuePolls({} as never, NOW)).toBe(1);
    expect(await sendDuePolls({} as never, later(5))).toBe(0);
    expect(h.created).toEqual(['Q a']);
    expect(list()[0]).toMatchObject({ surveyId: 's-1' });
  });
  it('waits: it is not marked, and the next run asks again', async () => {
    says(() => 'wait');
    expect(await sendDuePolls({} as never, NOW)).toBe(0);
    expect(list()[0].publishedAt).toBeUndefined();
    expect(h.created).toEqual([]);
  });
  it('not approved, or no longer when it is sent: ended with a reason, not sent', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const no of ['drop', async () => null] as Say[]) {
      h.stored = { [WEEK]: [poll('a')] };
      says(() => no);
      expect(await sendDuePolls({} as never, NOW)).toBe(0);
      expect(list()[0]).toMatchObject({ publishedAt: NOW.toISOString(), error: expect.stringContaining('not approved') });
    }
    err.mockRestore();
    expect(h.created).toEqual([]);
  });
  it('changed by somebody after it was asked about: neither text goes on the old answer; the next run asks about the new one', async () => {
    says(() => { h.stored = { [WEEK]: [poll('a', { question: 'Q new' })] }; return goes; });
    expect(await sendDuePolls({} as never, NOW)).toBe(0);
    expect(h.created).toEqual([]);
    expect(list()[0].publishedAt).toBeUndefined();
    says(() => goes);
    expect(await sendDuePolls({} as never, later(5))).toBe(1);
    expect(h.asked).toEqual(['Q a', 'Q new']);
    expect(h.created).toEqual(['Q new']);
  });
  it('names shown or hidden is part of what was approved: changed = asked again', async () => {
    says(() => 'wait');
    for (const anonymous of [false, false, true]) { h.stored = { [WEEK]: [poll('a', { anonymous })] }; await sendDuePolls({} as never, NOW); }
    expect(h.rules[1]).toBe(h.rules[0]);
    expect(h.rules[2]).not.toBe(h.rules[0]);
  });
  it('taken off the list after it was asked about: not sent', async () => {
    says(() => { h.stored = { [WEEK]: [] }; return goes; });
    expect(await sendDuePolls({} as never, NOW)).toBe(0);
    expect(h.created).toEqual([]);
  });
  it('another poll added meanwhile stays on the list, unasked and unsent', async () => {
    says(() => { h.stored = { [WEEK]: [poll('a'), poll('b')] }; return goes; });
    expect(await sendDuePolls({} as never, NOW)).toBe(1);
    expect(h.created).toEqual(['Q a']);
    expect(list().find((p) => p.id === 'b')!.publishedAt).toBeUndefined();
  });
});

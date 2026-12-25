import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A push to the coaches about a trainee's test names the trainee by id in its link, for all three kinds. */
const sent = vi.fn(async (_o: { athleteId: string; url: string; kind: string }) => {});
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: never) => sent(o) }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsOf: async () => ['coach-1'] }));

const { notifyTestConfirmed, notifyTestOtherTime, notifyTestSubmitted } = await import('@/lib/academy/loop-notify');
const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { name: 'Dana' }, error: null }) }) }) }) } as never;

beforeEach(() => sent.mockClear());

describe('staff links about a test', () => {
  it.each([
    ['confirmed', () => notifyTestConfirmed(db, { athleteId: 't-1', slot: null })],
    ['other time', () => notifyTestOtherTime(db, { athleteId: 't-1', note: null })],
    ['submitted', () => notifyTestSubmitted(db, { athleteId: 't-1' })],
  ])('%s', async (_name, send) => {
    await send();
    expect(sent.mock.calls.map((c) => [c[0].athleteId, c[0].url])).toEqual([['coach-1', '/dashboard/academy?tab=tests&athlete=t-1']]);
  });
});

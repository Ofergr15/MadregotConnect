// On a survey with several answers each tap flips its answer. A tap whose answer was lost read "not saved", and the same tap
// again took the answer off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', () => ({ REQUEST_TIMEOUT_MS: 1000, apiHeaders: async () => ({}) }));
const { answerSurvey, lostAnswer } = await import('@/lib/survey-answer');

let mine: number[], posts: number, reads: boolean, post: () => Response | null;
const flip = (i: number) => { mine = mine.includes(i) ? mine.filter((x) => x !== i) : [...mine, i]; };
const unsure = { current: false };
const tap = (option: number, shown: number[]) => answerSurvey({ surveyId: 's', athleteId: 'a', option, shown, unsure });
beforeEach(() => {
  mine = []; posts = 0; reads = true; unsure.current = false; post = () => new Response('{"success":true}');
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') {
      if (!reads) throw new TypeError('offline');
      return new Response(JSON.stringify({ myResponse: mine[0] ?? null, myResponses: mine }));
    }
    posts += 1;
    const res = post();
    if (!res || res.ok) flip(JSON.parse(init.body as string).optionIndex);
    if (!res) throw new TypeError('offline');
    return res;
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('an answer whose reply was lost', () => {
  it('kept: shown as it is on the server, not as failed', async () => {
    post = () => null;
    expect(await tap(1, [])).toMatchObject({ state: 'moved', now: { myResponses: [1] } });
    expect(unsure.current).toBe(false);
  });
  it('cannot be read: failed, and the same tap again reads first and does not take it off', async () => {
    post = () => null; reads = false;
    expect(await tap(1, [])).toEqual({ state: 'failed' });
    expect(await tap(1, [])).toEqual({ state: 'failed' });
    reads = true; post = () => new Response('{"success":true}');
    expect(await tap(1, [])).toMatchObject({ state: 'moved', now: { myResponses: [1] } });
    expect([posts, mine]).toEqual([1, [1]]);
  });
  it('not kept: failed, and the next tap is sent', async () => {
    post = () => new Response('{"error":"x"}', { status: 500 });
    expect(await tap(1, [])).toEqual({ state: 'failed' });
    post = () => new Response('{"success":true}');
    expect(await tap(1, [])).toEqual({ state: 'saved' });
    expect([posts, mine]).toEqual([2, [1]]);
  });
  it('refused: the reason, with nothing to look for', async () => {
    post = () => new Response('{"error":"This survey is closed"}', { status: 400 });
    expect(await tap(1, [])).toEqual({ state: 'failed', message: 'This survey is closed' });
    expect(unsure.current).toBe(false);
  });
});

describe('what was read back', () => {
  it('without my answers in it (no session): not read, and nothing more is sent', async () => {
    unsure.current = true;
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) => { if (init?.method === 'POST') posts += 1; return new Response('{"myResponse":null}'); }));
    expect(await tap(1, [1])).toEqual({ state: 'failed' });
    expect([posts, unsure.current]).toEqual([0, true]);
  });
  it('the old answer went and the new one did not stay: lost. Taking off the only answer is not', () => {
    const none = { myResponse: null, myResponses: [] };
    expect(lostAnswer(none, [0], 1)).toBe(true);
    expect(lostAnswer(none, [0], 0)).toBe(false);
    expect(lostAnswer({ myResponse: 1, myResponses: [1] }, [0], 1)).toBe(false);
    expect(lostAnswer({ myResponse: 1, myResponses: [1] }, [], 0)).toBe(false);
  });
});

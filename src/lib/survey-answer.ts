import { REQUEST_TIMEOUT_MS, apiHeaders } from '@/lib/api';
import { gotNoAnswer } from '@/lib/no-answer';

/** What GET /api/surveys/[id]?athleteId= says about the reader's own answers. */
export interface MyAnswers { myResponse: number | null; myResponses?: number[] }
export const mineOf = (d: MyAnswers): number[] => d.myResponses ?? (d.myResponse != null ? [d.myResponse] : []);

/** A new answer took the old one off and did not stay itself. Taking off the only answer leaves none too, and that is what was asked. */
export const lostAnswer = (now: MyAnswers, shown: number[], option: number) => shown.length > 0 && !shown.includes(option) && mineOf(now).length === 0;

export type AnswerEnd<T> =
  | { state: 'saved' }
  /** My answers are not the ones that were on screen: an earlier tap arrived. Shown, and nothing more is sent. */
  | { state: 'moved'; now: T }
  | { state: 'failed'; message?: string };

const same = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * One tap on an answer. On a survey with several answers the same tap again takes the answer off, so a tap that got no
 * answer is read back before it is said to have failed, and once more before the next tap is sent.
 * `unsure` is kept by the screen between taps.
 */
export async function answerSurvey<T extends MyAnswers>(p: { surveyId: string; athleteId: string; option: number; shown: number[]; unsure: { current: boolean } }): Promise<AnswerEnd<T>> {
  /** null = not read. */
  const moved = async (): Promise<T | 'same' | null> => {
    try {
      const res = await fetch(`/api/surveys/${p.surveyId}?athleteId=${p.athleteId}`, { headers: await apiHeaders(), cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!res.ok) return null;
      const now = (await res.json()) as T;
      if (!Array.isArray(now.myResponses)) return null; // no session: my answers are not in it
      return same(mineOf(now), p.shown) ? 'same' : now;
    } catch { return null; }
  };
  if (p.unsure.current) {
    const now = await moved();
    if (now === null) return { state: 'failed' };
    p.unsure.current = false;
    if (now !== 'same') return { state: 'moved', now };
  }
  const res = await apiHeaders(true)
    .then((headers) => fetch(`/api/surveys/${p.surveyId}/respond`, { method: 'POST', headers, body: JSON.stringify({ athleteId: p.athleteId, optionIndex: p.option }) }))
    .catch(() => null);
  const body = res ? ((await res.json().catch(() => null)) as { error?: string; message?: string } | null) : null;
  if (res && !gotNoAnswer(res, body)) {
    if (res.ok) return { state: 'saved' };
    // From 500 on, part of it may have been written.
    if (res.status < 500) return { state: 'failed', message: body?.message || body?.error };
  }
  p.unsure.current = true;
  const now = await moved();
  if (now === null || now === 'same') return { state: 'failed' };
  p.unsure.current = false;
  return { state: 'moved', now };
}

import { openFrom } from '@/lib/academy/coach-cover';

/**
 * One answer about a run, for whoever covers for the runner's coach (switch `coach_cover`). `from`: when the cover began (ms);
 * null or undefined = the reader is not here by a cover, and the row is as it is.
 *
 * Given since then: as it is. Given before, with nothing said in its thread since: null, it is not in the list or in any count.
 * Given before, and somebody wrote in the thread since: only what was written since. The answer itself (the pain, the effort,
 * the runner's words) is out, and `beforeCover` says so. When it was changed in those days it stays out: its old words are in it.
 */
export function feedbackSinceCover<T extends {
  createdAt?: string | null; coachReply?: unknown; coachReplyAt?: string | null; messages: Array<{ createdAt: string }>;
}>(f: T, from: number | null | undefined): (T & { beforeCover?: true }) | null {
  if (openFrom(from, f.createdAt)) return f;
  const messages = f.messages.filter((m) => openFrom(from, m.createdAt));
  if (!messages.length) return null;
  const answered = openFrom(from, f.coachReplyAt);
  return {
    ...f, difficulty: null, feel: null, pain: null, painDetail: null, wantsFeedback: null, comment: null,
    coachReply: answered ? f.coachReply : null, coachReplyAt: answered ? f.coachReplyAt : null, messages, beforeCover: true,
  };
}

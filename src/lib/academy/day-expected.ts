/**
 * A send that replaces a day asks the server to check the day first (day-plan POST `expected`):
 * it holds the workouts this screen showed, or nothing is sent and the answer says what is there.
 */

/** The names a POST expects to find, as the day-plan GET listed them. */
export function namesOnDay(existing: ReadonlyArray<{ name?: string | null }> | null | undefined): string[] {
  return (existing ?? []).map((w) => (w.name ?? '').trim());
}

export interface DayChanged { athleteId: string; existing: string[] }

/** The server's "that day holds something else", or null for every other answer. */
export function dayChanged(status: number, body: unknown): DayChanged | null {
  const b = body as { code?: unknown; athleteId?: unknown; existing?: unknown } | null;
  if (status !== 409 || b?.code !== 'day-changed') return null;
  return {
    athleteId: typeof b.athleteId === 'string' ? b.athleteId : '',
    existing: Array.isArray(b.existing) ? b.existing.map((n) => (typeof n === 'string' ? n : '')) : [],
  };
}

export interface PostAnswer { ok: boolean; status: number; body: unknown }

/**
 * The same workout to more trainees whose day was free. The server replaces only the first one's day and
 * skips the others who have a workout, so the first is sent as "expected: nothing there". One whose day was
 * filled meanwhile is left out and the rest go. `answer` is null when nobody was left.
 */
export async function sendToFreeDays(
  ids: readonly string[],
  post: (ids: string[], expected: string[]) => Promise<PostAnswer>,
): Promise<{ answer: PostAnswer | null; sentTo: string[]; changed: string[] }> {
  let left = [...ids];
  const changed: string[] = [];
  while (left.length) {
    const answer = await post(left, []);
    if (!dayChanged(answer.status, answer.body)) return { answer, sentTo: left, changed };
    changed.push(left[0]);
    left = left.slice(1);
  }
  return { answer: null, sentTo: [], changed };
}

import { emptyCharacterization, readCharacterization, type Characterization } from '@/lib/academy/characterization';

/**
 * The intake answers are saved whole, so a form that was opened before somebody else's save would write the old
 * answers back. The server refuses that save (409, with the answers that stand) and this puts the two together.
 */

/** What a save came back with: stored, or refused because these answers stand now. */
export type SaveAnswer = { saved: Characterization } | { changed: Characterization | null };

/** The answer of PUT /api/academy/characterization. false = not known to be saved: refused, or a 200 that was cut or has no row in it. */
export function saveAnswer(status: number, body: unknown): SaveAnswer | false {
  const answers = (body as { characterization?: Characterization | null } | null)?.characterization;
  if (typeof answers !== 'object' || Array.isArray(answers)) return false;
  if (status === 409) return { changed: answers };
  return answers && Array.isArray(answers.availableDays) ? { saved: answers } : false;
}

/** Answers that mean something only together: half of one race and half of another is nobody's answer. */
const ANSWERS = [
  ['goalType'], ['targetRace', 'targetRaceDate'], ['weeklyKm'], ['yearsRunning'], ['availableDays'], ['limitations'],
  ['watch'], ['prDistanceM', 'prTimeSec'], ['fit'],
] as const satisfies readonly (readonly (keyof Characterization)[])[];
export type AnswerKey = (typeof ANSWERS)[number][0];

const plain = (v: unknown) => JSON.stringify((typeof v === 'string' ? v.trim() : v) || (v === 0 ? 0 : null));
const equal = (keys: readonly (keyof Characterization)[], a: Characterization, b: Characterization) => keys.every((k) => plain(a[k]) === plain(b[k]));

/** The stored answers are the ones this form sent: its own save, whose answer never arrived. */
export function isOwnSave(sent: Characterization, stored: Characterization): boolean {
  const asStored = readCharacterization(sent as unknown as Record<string, unknown>);
  return ANSWERS.every((keys) => equal(keys, asStored, stored));
}

/**
 * The stored answers, with what this person changed since `base` put back on them. An answer both changed stays as
 * stored, and is named in `both` for the form to show what was typed.
 */
export function rebase(base: Characterization | null, mine: Characterization, stored: Characterization | null): { answers: Characterization; both: AnswerKey[]; mineLeft: boolean } {
  const from = base ?? emptyCharacterization(mine.candidateId);
  const now = stored ?? emptyCharacterization(mine.candidateId);
  const answers = { ...now };
  const both: AnswerKey[] = [];
  let mineLeft = false;
  for (const keys of ANSWERS) {
    if (equal(keys, mine, from)) continue;
    const agreed = equal(keys, mine, now);
    if (!agreed && !equal(keys, now, from)) { both.push(keys[0]); continue; }
    Object.assign(answers, Object.fromEntries(keys.map((k) => [k, mine[k]])));
    if (!agreed) mineLeft = true;
  }
  return { answers, both, mineLeft };
}

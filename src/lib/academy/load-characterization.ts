import { AUTH_TIMEOUT_MS, REQUEST_TIMEOUT_MS, apiHeaders } from '@/lib/api';
import type { Characterization } from '@/lib/academy/characterization';
import { saveAnswer, type SaveAnswer } from '@/lib/academy/characterization-rebase';
import { withTimeout } from '@/lib/with-timeout';

const headers = (json: boolean) => withTimeout(apiHeaders(json), AUTH_TIMEOUT_MS, 'auth');

/** One person's saves from this page, whichever screen made them: how many began, how many are on their way, whether one ended with
 *  nobody knowing if it was stored, and the end of all of them. */
interface Saves { begun: number; open: number; unknown: boolean; done: Promise<unknown> }
const saves = new Map<string, Saves>();
/** Tests only. */
export const forgetSaves = () => saves.clear();

/** Is a save of this person on its way? What is on the screen may then be older than what will be stored. */
export const savePending = (candidateId: string) => !!saves.get(candidateId)?.open;
/** The same, or a save that ended without an answer and nothing was read since: it may have been stored, or not. */
export const saveUnknown = (candidateId: string) => savePending(candidateId) || !!saves.get(candidateId)?.unknown;

/**
 * Save the whole form. `echo`: the row as stored, null when it is not in the answer, which is then not saved; `answer`: what the form is told,
 * also that somebody else's answers stand and nothing was stored. Throws when no answer came in
 * time; it may have been stored all the same.
 */
export async function saveCharacterization(candidateId: string, next: Characterization): Promise<{ ok: boolean; echo: Characterization | null; answer: false | SaveAnswer }> {
  const mine: Saves = saves.get(candidateId) ?? { begun: 0, open: 0, unknown: false, done: Promise.resolve() };
  saves.set(candidateId, mine);
  const sent = (async () => {
    const res = await fetch('/api/academy/characterization', {
      method: 'PUT', headers: await headers(true), body: JSON.stringify({ ...next, candidateId }), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok && res.status !== 409) return { ok: false, echo: null, answer: false as const };
    const body = (await res.json().catch(() => null)) as { characterization?: Characterization } | null;
    const answer = saveAnswer(res.status, body);
    mine.unknown = !answer;
    return { ok: !!answer, echo: body?.characterization ?? null, answer };
  })();
  mine.begun += 1; mine.open += 1;
  mine.done = Promise.all([mine.done, sent.catch(() => { mine.unknown = true; }).then(() => { mine.open -= 1; })]);
  return sent;
}

/**
 * The answers of one candidate, or null when nobody has filled them. Throws on everything else: a refusal, no connection,
 * a 200 whose body is not the answer, a table that was not found.
 *
 * The form saves itself, and the save is the WHOLE form, so an empty form opened over answers that were only not read
 * erases them. null is the one answer that may open an empty form.
 *
 * This person's saves on their way are waited for. The form sends its saves one after another, so the next one can begin
 * just as this read does: then it is read again, or the next edit would write the older answers back.
 */
export async function loadCharacterization(candidateId: string): Promise<Characterization | null> {
  const begun = () => saves.get(candidateId)?.begun ?? 0;
  for (;;) {
    while (savePending(candidateId)) await saves.get(candidateId)!.done;
    const before = begun();
    const answers = await read(candidateId);
    if (begun() !== before) continue;
    const mine = saves.get(candidateId);
    if (mine) mine.unknown = false;
    return answers;
  }
}

async function read(candidateId: string): Promise<Characterization | null> {
  const res = await fetch(`/api/academy/characterization?candidateId=${encodeURIComponent(candidateId)}`, { headers: await headers(false), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`characterization not read: ${res.status}`);
  const body = (await res.json()) as { characterization?: unknown; tableMissing?: unknown } | null;
  const answers = body?.characterization;
  if (!body || body.tableMissing || typeof answers !== 'object' || Array.isArray(answers)) throw new Error('characterization not read');
  return answers as Characterization | null;
}

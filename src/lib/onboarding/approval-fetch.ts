/**
 * One way to send an approval, for every web screen that has the button. The server answers 409 `waits_for_academy` when the
 * same person also waits for the academy (lib/academy/also-academy); then the one sheet in the shell (components/admin/WherePlace)
 * asks where they belong, and the approval is sent again with the answer. The screens only see the last answer.
 */
export type Place = 'club' | 'academy';
export interface AlsoAcademy { name: string; since: string | null; from: 'form' | 'file'; sure: boolean }
type Ask = (who: AlsoAcademy) => Promise<Place | null>;

let ask: Ask | null = null;
let movedText = '';
/** The sheet registers itself while it is on the screen. `moved`: what a screen says after the academy was chosen. */
export function onWherePlace(fn: Ask, moved: string): () => void {
  ask = fn;
  movedText = moved;
  return () => { if (ask === fn) ask = null; };
}

/** The answer carries a sentence of its own about the academy: nobody was let in to the club. */
export function answerIsPlace(answer: unknown): boolean {
  const code = (answer as { code?: unknown } | null | undefined)?.code;
  return code === 'waits_for_academy' || code === 'placed_academy';
}

export async function approvalFetch(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status !== 409 || !ask || typeof init.body !== 'string') return res;
  const answer = (await res.clone().json().catch(() => null)) as { code?: string; academy?: AlsoAcademy } | null;
  if (answer?.code !== 'waits_for_academy' || !answer.academy) return res;
  const place = await ask(answer.academy);
  if (!place) return res;
  const again = await fetch(url, { ...init, body: JSON.stringify({ ...JSON.parse(init.body), place }) });
  if (!again.ok || place !== 'academy') return again;
  // Done, but not an approval: the screens must not say "approved".
  return new Response(JSON.stringify({ error: 'placed_academy', code: 'placed_academy', message: movedText }), { status: 409, headers: { 'content-type': 'application/json' } });
}

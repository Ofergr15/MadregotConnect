/**
 * Who hid the pace on a run's card: with this key in the payload it was "hide my result from the pack" (./run-pace), without it the runner
 * themselves, or nobody knows. Showing the result again takes the pace back only where the key is. No database here: the feed reads it too.
 */
export type Payload = Record<string, unknown> | null;
export const BY_PACK = 'paceByPack';

/**
 * A stored 'pace' in the card's hiddenFields, read raw. Since 31.12.2026 nobody can hide pace on the feed, so the feed projection ignores it
 * (`readHiddenFields`); the pack's "hide my result" still keeps its mark in that list, and the pack view and the records read it here.
 */
export const hasStoredPace = (p: Payload): boolean => Array.isArray(p?.hiddenFields) && (p.hiddenFields as unknown[]).includes('pace');

export const isByPack = (p: Payload): boolean => p?.[BY_PACK] === true;

/** The payload without the key. One that does not have it comes back as it is. */
export function withoutOwner<P extends Payload>(p: P): P {
  if (!p || !(BY_PACK in p)) return p;
  const { [BY_PACK]: _gone, ...rest } = p;
  return rest as P;
}

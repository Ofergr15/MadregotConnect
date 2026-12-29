/**
 * Who hid the pace on a run's card: with this key in the payload it was "hide my result from the pack" (./run-pace), without it the runner
 * themselves, or nobody knows. Showing the result again takes the pace back only where the key is. No database here: the feed reads it too.
 */
export type Payload = Record<string, unknown> | null;
export const BY_PACK = 'paceByPack';

export const isByPack = (p: Payload): boolean => p?.[BY_PACK] === true;

/** The payload without the key. One that does not have it comes back as it is. */
export function withoutOwner<P extends Payload>(p: P): P {
  if (!p || !(BY_PACK in p)) return p;
  const { [BY_PACK]: _gone, ...rest } = p;
  return rest as P;
}

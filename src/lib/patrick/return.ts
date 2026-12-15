// Signing in from Patrick goes through the club's normal /welcome flow, which lands on
// /feed. Patrick sets this key before leaving; the (app) shell sends the owner back to
// /patrick once, if the key is fresh (10 min) — so a stale key can't hijack a later visit.
export const PATRICK_RETURN_KEY = 'mc_patrick_return';
export const PATRICK_RETURN_TTL_MS = 10 * 60_000;

export function takePatrickReturn(now = Date.now(), store: Pick<Storage, 'getItem' | 'removeItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): boolean {
  if (!store) return false;
  const v = Number(store.getItem(PATRICK_RETURN_KEY));
  if (!v) return false;
  store.removeItem(PATRICK_RETURN_KEY);
  return now - v >= 0 && now - v < PATRICK_RETURN_TTL_MS;
}

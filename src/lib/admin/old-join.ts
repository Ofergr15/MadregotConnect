/** A join request that has waited longer than this is marked for a clean-up (owner, 23.12). Marked only: nothing closes it. */
export const OLD_JOIN_DAYS = 60;

export function isOldJoin(askedAt: string | null | undefined, now: number = Date.now()): boolean {
  const t = askedAt ? new Date(askedAt).getTime() : NaN;
  return Number.isFinite(t) && now - t > OLD_JOIN_DAYS * 86_400_000;
}

/** Whether the analysis that stands is another one than the screen read. The database and the server write one moment in two ways. */
export function changedSince(seen: string | null, now: string | null | undefined): boolean {
  if (!seen || !now) return !!seen !== !!now;
  return seen !== now && Date.parse(seen) !== Date.parse(now);
}

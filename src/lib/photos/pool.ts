/**
 * `fn` over `items`, at most `n` at a time; results in the items' order. Every item is
 * tried even after one rejects (the others' workers keep going), and the first rejection
 * is what the pool rejects with, as `Promise.all` over every item did.
 *
 * `rampMs` (Sentry MADREGOT-WEB-A, issue #255): the workers start that far apart instead of
 * all in the same millisecond. Same calls and the same concurrency once running, about
 * n × rampMs later in total. What it avoids is the opening burst of n identical requests
 * (the cron's Drive listing walk: 12 `files.list` at once, every run), which Drive's
 * per-user rate limit and Sentry's N+1 API calls detector (10 or more parallel calls to
 * one endpoint) both see as one fan-out.
 */
export async function pool<T, R>(items: readonly T[], n: number, fn: (item: T, index: number) => Promise<R>, rampMs = 0): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let failure: { error: unknown } | null = null;
  const workers = Math.max(1, Math.min(n, items.length));
  await Promise.all(Array.from({ length: items.length ? workers : 0 }, async (_, w) => {
    if (rampMs > 0 && w > 0) await new Promise((r) => setTimeout(r, w * rampMs));
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (error) { failure ??= { error }; }
    }
  }));
  if (failure) throw (failure as { error: unknown }).error;
  return out;
}

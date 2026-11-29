// Viewer polish for race day (round 9, task 242). Pure helpers the web viewer uses to say, in
// either locale, how fresh each row is and whether the page itself is cut off:
//
//   rowUpdatedAt   newest of the runner's GPS position and their latest stored split — every row
//                  that is still out on the course gets "updated X ago", not only the stale ones
//   ageParts       a seconds age as { unit, n } so the copy lives in messages/ (he + en)
//   connection     'online' | 'offline' (the browser says so) | 'failing' (online, but the last
//                  board fetch failed and we are showing an older answer)
//
// The stale rules themselves stay in viewer.ts / viewerStale.ts.

export interface FreshnessInput {
  state: 'not_started' | 'running' | 'finished';
  position: { at: string } | null;
  lastSplitAt?: string | null;
}

/** ms of the newest thing we heard about this runner, or null (finished / nothing yet). */
export function rowUpdatedAt(r: FreshnessInput): number | null {
  if (r.state === 'finished') return null;
  const times = [r.position?.at, r.lastSplitAt].map((v) => (v ? Date.parse(v) : NaN)).filter(Number.isFinite);
  return times.length ? Math.max(...times) : null;
}

export type AgeUnit = 'sec' | 'min' | 'hour';
export function ageParts(ageSec: number): { unit: AgeUnit; n: number } {
  const s = Math.max(0, Math.floor(ageSec));
  if (s < 60) return { unit: 'sec', n: s };
  if (s < 3600) return { unit: 'min', n: Math.floor(s / 60) };
  return { unit: 'hour', n: Math.floor(s / 3600) };
}

export type Connection = 'online' | 'offline' | 'failing';
export function connection(p: { browserOnline: boolean; fetchFailed: boolean; hasData: boolean }): Connection {
  if (!p.browserOnline) return 'offline';
  if (p.fetchFailed && p.hasData) return 'failing';
  return 'online';
}

/** Point label key: start / half / finish have words; the rest print as "25K". */
export function pointKey(p: string): { word: 'start' | 'half' | 'finish' } | { code: string } {
  return p === 'start' || p === 'half' || p === 'finish' ? { word: p } : { code: p.toUpperCase() };
}

import { errorCode } from '@/lib/errors/swallowed';
import { LAYER_URL, MIN_SHELTERS, parseLayer, type ShelterList } from './city';
import snapshot from './snapshot.json';

const KEEP_MS = 10 * 60_000, RETRY_MS = 60_000, WAIT_MS = 6000;
let kept: { list: ShelterList; until: number } | null = null;
let asking: Promise<ShelterList> | null = null;

/** The city's list, asked at most every ten minutes. When it does not answer: the last good one, else the copy in the code. */
export function currentShelters(now = Date.now()): Promise<ShelterList> {
  if (kept && now < kept.until) return Promise.resolve(kept.list);
  asking ??= ask(now).finally(() => { asking = null; });
  return asking;
}

async function ask(now: number): Promise<ShelterList> {
  try {
    const res = await fetch(LAYER_URL, { cache: 'no-store', signal: AbortSignal.timeout(WAIT_MS) });
    if (!res.ok) throw new Error(`city layer ${res.status}`);
    const shelters = parseLayer(await res.json());
    if (shelters.length < MIN_SHELTERS) throw new Error(`city layer: ${shelters.length} shelters`);
    kept = { list: { at: new Date(now).toISOString(), source: 'city', shelters }, until: now + KEEP_MS };
  } catch (err: unknown) {
    console.warn('shelters: the city list was not read', err instanceof Error ? err.message : errorCode(err));
    kept = { list: kept?.list ?? { ...(snapshot as Omit<ShelterList, 'source'>), source: 'saved' }, until: now + RETRY_MS };
  }
  return kept.list;
}

/** Test hook. */
export const forgetShelters = () => { kept = null; asking = null; };

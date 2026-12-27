'use client';

import { useCallback, useEffect, useRef } from 'react';
import { prefetchApi } from '@/lib/api';
import { shareHiddenSet, type ShareHidden } from '@/lib/share/mask';

type Line = Array<{ lat: number; lng: number }>;
type Answer = {
  hidden?: unknown; routeCut?: unknown; route?: unknown;
  story?: { shareHidden?: unknown; stats?: { moment?: { routeCut?: unknown; route?: Line } | null } } | null;
} | null;
/** `line`: the story's line as the server cuts it now for a picture (switch route_area_cut); null = none; absent = not cut there. */
export interface FreshHidden { hidden: ShareHidden; failed: boolean; line?: Line | null }

function freshLine(r: Answer): Pick<FreshHidden, 'line'> {
  // The week's own ask, then the year's (its fresh answer is the whole story).
  if (r?.routeCut) return { line: Array.isArray(r.route) ? (r.route as Array<[number, number]>).map(([lat, lng]) => ({ lat, lng })) : null };
  const moment = r?.story?.stats?.moment;
  return moment?.routeCut ? { line: moment.route?.length ? moment.route : null } : {};
}

/**
 * What the person hides, asked now and never taken from a saved answer (useApi shows that one first).
 * `failed`: the read did not succeed or carried no list, and then everything is hidden.
 */
export async function readFreshHidden(url: string): Promise<FreshHidden> {
  try {
    const r = await prefetchApi<Answer>(url);
    const list = r?.hidden ?? r?.story?.shareHidden;
    return { hidden: shareHiddenSet(list), failed: !Array.isArray(list), ...freshLine(r) };
  } catch {
    return { hidden: shareHiddenSet(null), failed: true };
  }
}

/**
 * For a story, which may play from the saved copy: the list is asked as it opens, and whatever sends
 * a picture of it waits for this. After a read that failed, the next send asks again.
 */
export function useFreshHidden(url: string | null): () => Promise<FreshHidden> {
  const asked = useRef<{ url: string; answer: Promise<FreshHidden> } | null>(null);
  const ask = useCallback((): Promise<FreshHidden> => {
    if (!url) return Promise.resolve({ hidden: shareHiddenSet(null), failed: true });
    if (asked.current?.url === url) return asked.current.answer;
    const mine = {
      url,
      answer: readFreshHidden(url).then((now) => {
        if (now.failed && asked.current === mine) asked.current = null;
        return now;
      }),
    };
    asked.current = mine;
    return mine.answer;
  }, [url]);
  useEffect(() => { if (url) void ask(); }, [url, ask]);
  return ask;
}

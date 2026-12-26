'use client';

import { useCallback, useEffect, useRef } from 'react';
import { prefetchApi } from '@/lib/api';
import { shareHiddenSet, type ShareHidden } from '@/lib/share/mask';

type Answer = { hidden?: unknown; story?: { shareHidden?: unknown } | null } | null;

/**
 * What the person hides, asked now and never taken from a saved answer (useApi shows that one first).
 * `failed`: the read did not succeed or carried no list, and then everything is hidden.
 */
export async function readFreshHidden(url: string): Promise<{ hidden: ShareHidden; failed: boolean }> {
  try {
    const r = await prefetchApi<Answer>(url);
    const list = r?.hidden ?? r?.story?.shareHidden;
    return { hidden: shareHiddenSet(list), failed: !Array.isArray(list) };
  } catch {
    return { hidden: shareHiddenSet(null), failed: true };
  }
}

/**
 * For a story, which may play from the saved copy: the list is asked as it opens, and whatever sends
 * a picture of it waits for this. After a read that failed, the next send asks again.
 */
export function useFreshHidden(url: string | null): () => Promise<ShareHidden> {
  const asked = useRef<{ url: string; answer: Promise<ShareHidden> } | null>(null);
  const ask = useCallback((): Promise<ShareHidden> => {
    if (!url) return Promise.resolve(shareHiddenSet(null));
    if (asked.current?.url === url) return asked.current.answer;
    const mine = {
      url,
      answer: readFreshHidden(url).then(({ hidden, failed }) => {
        if (failed && asked.current === mine) asked.current = null;
        return hidden;
      }),
    };
    asked.current = mine;
    return mine.answer;
  }, [url]);
  useEffect(() => { if (url) void ask(); }, [url, ask]);
  return ask;
}

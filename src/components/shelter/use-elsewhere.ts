'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ASK_AGAIN_M, askGoogle, nearestPlaces, type GooglePlace } from '@/lib/shelters/google';
import { metres, type Near, type Spot } from '@/lib/shelters/nearest';

/** The nearest outside Tel Aviv, asked of Google once per place where somebody stands. `null` while it looks, `[]` when there is no answer. */
export function useElsewhere(at: Spot | null, key: string | undefined, language: string): Near[] | null {
  const [found, setFound] = useState<{ from: Spot; places: GooglePlace[] } | null>(null);
  const asked = useRef<Spot | null>(null);
  useEffect(() => {
    if (!at || !key || (asked.current && metres(asked.current, at) < ASK_AGAIN_M)) return;
    const from = at;
    asked.current = from;
    askGoogle(key, from, language)
      .catch(() => [] as GooglePlace[])
      .then((places) => { if (asked.current === from) setFound({ from, places }); });
  }, [at, key, language]);
  return useMemo(() => {
    if (!at || !key) return [];
    if (!found) return null;
    // On the way to one it stays in view while Google is asked again.
    const far = metres(found.from, at);
    return far < ASK_AGAIN_M || (found.places.length > 0 && far < 2000) ? nearestPlaces(at, found.places) : null;
  }, [at, key, found]);
}

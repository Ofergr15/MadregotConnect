'use client';

import { useEffect, useState } from 'react';
import { loadFeatures } from '@/lib/features/use-feature';

/** The app's own switch (item 157, owner 25.12: shoes out completely). On by default = no shoes on the website either. */
export const SHOES_HIDDEN_KEY = 'native_shoes_hidden';

/**
 * Whether the website shows shoes. Only a real "off" from the server brings them back: still loading, a failed read
 * and a server that does not know the key yet all read as hidden. Shoe SIZE is club kit and is not part of this.
 * Interface only: the pairs, their km and the shoe on each run stay stored, and new runs still get the active pair.
 */
export function useShoesShown(): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadFeatures().then((f) => { if (alive) setShown(f[SHOES_HIDDEN_KEY] === false); });
    return () => { alive = false; };
  }, []);
  return shown;
}

/** The notification list without old "replace your shoes" rows. The page and the bell both use it, so their numbers agree. */
export function withoutShoeAlerts<T extends { kind: string }>(items: T[], shoesShown: boolean): T[] {
  return shoesShown ? items : items.filter((it) => it.kind !== 'shoe_limit');
}

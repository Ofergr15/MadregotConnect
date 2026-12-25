import { useCallback, useEffect, useRef, useState } from 'react';
import { bearerHeaders } from '@/lib/auth/bearer-headers';

/** 'reading' until the first answer. Once 'read' it stays so: a later read that fails keeps the list there is. */
export type ClubListState = 'reading' | 'read' | 'failed';

/** A read that hangs must end as "not read", or the publish that waits for it never opens. */
const READ_TIMEOUT_MS = 20_000;

async function rowsOf<T>(url: string, key: string): Promise<T[]> {
  const res = await fetch(url, { headers: await bearerHeaders(false) });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const rows = ((await res.json()) as Record<string, unknown> | null)?.[key];
  if (!Array.isArray(rows)) throw new Error(`${url}: no ${key}`);
  return rows as T[];
}

/**
 * The club's runners and packs, for the planner's sends to the watches: both or neither. With the runners and
 * no packs, everybody counts as pack 2 (lib/plans/pace-group), so a club with no packs is "not read" as well.
 *
 * Read when there is a week to send (`needed`), and again each time a sheet that sends opens (`fresh`).
 */
export function useClubList<A, G>(coachId: string, needed: boolean, fresh: boolean) {
  const [list, setList] = useState<{ athletes: A[]; groups: G[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const have = useRef(false);
  const onItsWay = useRef(false);

  const read = useCallback(async () => {
    if (onItsWay.current) return;
    onItsWay.current = true;
    setLoading(true);
    setFailed(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const [athletes, groups] = await Promise.race([
        Promise.all([rowsOf<A>(`/api/athletes?coach_id=${coachId}`, 'athletes'), rowsOf<G>(`/api/groups?coach_id=${coachId}`, 'groups')]),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), READ_TIMEOUT_MS); }),
      ]);
      if (!groups.length) throw new Error('no packs');
      have.current = true;
      setList({ athletes, groups });
    } catch {
      setFailed(true); // said on the screen, with "try again"
    } finally {
      clearTimeout(timer);
      onItsWay.current = false;
      setLoading(false);
    }
  }, [coachId]);

  useEffect(() => {
    if (needed && (fresh || !have.current)) void read();
  }, [needed, fresh, read]);

  const state: ClubListState = list ? 'read' : failed ? 'failed' : 'reading';
  return { list, state, loading, read };
}

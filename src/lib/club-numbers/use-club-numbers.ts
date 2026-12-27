'use client';

import { useEffect } from 'react';
import { useSWRConfig } from 'swr';
import { useApi } from '@/lib/api';
import { useFeatureState } from '@/lib/features/use-feature';

export const NUMBERS_KEY = '/api/admin/club-numbers';
/** The server answers by its own switch; the other address only keeps the two shapes apart in the browser's saved answers. */
export const GROUPED_NUMBERS_KEY = `${NUMBERS_KEY}?ages=groups`;

/** GET /api/admin/club-numbers. With `club_numbers_age_groups` on, a saved answer that has the list of ages is dropped. */
export function useClubNumbers<T>() {
  const grouped = useFeatureState('club_numbers_age_groups') === true;
  const { mutate } = useSWRConfig();
  useEffect(() => { if (grouped) void mutate(NUMBERS_KEY, undefined, { revalidate: false }); }, [grouped, mutate]);
  return useApi<T>(grouped ? GROUPED_NUMBERS_KEY : NUMBERS_KEY);
}

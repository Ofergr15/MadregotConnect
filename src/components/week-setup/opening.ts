'use client';

import { useApi } from '@/lib/api';
import { weekAhead, weekOfAction } from '@/lib/week-setup/log';
import { normalizeWeekData } from '@/lib/week-setup/normalize';
import { israelToday } from '@/lib/utils';

/**
 * The week the setup opens on. On a Friday the coming week, once it has a plan: that is the one
 * left to send, and the week that is ending was sent long ago. null = the coming week is still
 * being read; when it can't be read, the week we are in. `on` false = already decided, read nothing.
 */
export function useOpeningWeek(on = true): string | null {
  const today = israelToday();
  const ahead = on ? weekAhead(today) : null;
  const { data, error } = useApi<unknown>(ahead ? `/api/week-setup?week=${ahead}` : null, { keepPreviousData: false });
  if (!ahead) return weekOfAction(today);
  if (data) return normalizeWeekData(data, ahead).plan.status !== 'none' ? ahead : weekOfAction(today);
  return error ? weekOfAction(today) : null;
}

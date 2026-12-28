import { activityLocalDateStr } from '@/lib/utils';
import { daysBetween } from './manage';

/**
 * A trainee with no run this week, said the same way in every place the website lists them (item 101/121, switch
 * `web_quiet_line`): since when, and beside it what the week's plan got. The app says it in Features/NeedsYou/QuietFacts.swift.
 */
export interface QuietLineMember {
  daysSinceActivity: number | null;
  lastActivityAt?: string | null;
  totalRuns?: number;
  /** The runs of all time were not read: "never" is then not known. */
  totalsUnknown?: boolean;
  hasWatch?: boolean;
  plannedCount: number;
  completedCount: number;
  /** Injured or on a break. */
  availability?: string | null;
}

export interface QuietLine {
  last:
    | { kind: 'days'; days: number; date: string | null }
    | { kind: 'yesterday' }
    | { kind: 'today' }
    | { kind: 'never' }
    /** No run in what was read, and not known what came before. */
    | { kind: 'week' };
  /** Garmin and Strava are both missing: a run may have been run and not be here. */
  notConnected: boolean;
  /** The week's plan. null: no plan, not read, a break, or nothing connected, where 0 done says nothing about them. */
  plan: { done: number; planned: number } | null;
}

/** Calendar days in Israel, so that the number and the date beside it always agree. */
export function quietLine(m: QuietLineMember, today: string): QuietLine {
  const notConnected = m.hasWatch === false;
  const away = !!m.availability && m.availability !== 'active';
  return {
    last: lastOf(m, today),
    notConnected,
    plan: m.plannedCount > 0 && !notConnected && !away ? { done: m.completedCount, planned: m.plannedCount } : null,
  };
}

function lastOf(m: QuietLineMember, today: string): QuietLine['last'] {
  const date = m.lastActivityAt ? activityLocalDateStr(m.lastActivityAt) : null;
  const days = date ? daysBetween(date, today) : m.daysSinceActivity;
  if (days === null) return m.totalRuns === 0 && !m.totalsUnknown ? { kind: 'never' } : { kind: 'week' };
  if (days === 0) return { kind: 'today' };
  if (days === 1) return { kind: 'yesterday' };
  return { kind: 'days', days, date };
}

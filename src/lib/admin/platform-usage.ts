import type { SupabaseClient } from '@supabase/supabase-js';
import { TEST_ACCOUNT_IDS } from '@/lib/auth/test-accounts';
import { CLIENT_PLATFORMS, type ClientPlatform } from '@/lib/client-platform';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';

/**
 * GET /api/admin/platform-usage (Q-197, T-68): per platform, over the last 1 / 7 / 30 days,
 *   - activeAthletes: distinct athletes with any client_events row OR a filed report from that platform;
 *   - serverErrors5xx: 5xx answers the client saw (client_events kind `api_error`). Only the web reporter
 *     (ClientEventReporter) posts client_events, so for `ios-app` this is null: no server-side 5xx count is
 *     stored by platform anywhere (they go to Sentry, now tagged `platform`);
 *   - bugReports: feedback rows filed by a person (not a detector finding) with category `bug_report`.
 * Aggregate only: counts, never an id or a name. Rows from before migration 454 (platform NULL) are counted
 * under `untagged` so the totals still add up. Test accounts are left out, as on the bug board.
 */

export const WINDOWS = [1, 7, 30] as const;
export type WindowDays = (typeof WINDOWS)[number];

export type UsageBucket = 'ios-app' | 'pwa' | 'web' | 'unknown' | 'untagged';
export const BUCKETS: readonly UsageBucket[] = [...CLIENT_PLATFORMS, 'untagged'];

export interface UsageCounts {
  activeAthletes: number;
  serverErrors5xx: number | null;
  bugReports: number;
}

export interface EventRow { athlete_id: string | null; kind: string; platform?: string | null; created_at: string }
export interface ReportRow {
  athlete_id: string | null;
  category: string | null;
  platform?: string | null;
  source?: string | null;
  created_at: string;
}

export interface PlatformUsage {
  generatedAt: string;
  windows: readonly WindowDays[];
  platforms: Record<UsageBucket, Record<`${WindowDays}d`, UsageCounts>>;
  /** Whether migration 454 is applied on each table; false = everything is under `untagged`. */
  platformColumn: { clientEvents: boolean; feedback: boolean };
  notes: string[];
}

const DAY_MS = 86_400_000;

function bucketOf(platform: string | null | undefined): UsageBucket {
  if (platform == null || platform === '') return 'untagged';
  return (CLIENT_PLATFORMS as readonly string[]).includes(platform) ? (platform as ClientPlatform) : 'unknown';
}

/** Pure: the counts, from rows already read. */
export function summarisePlatformUsage(events: EventRow[], reports: ReportRow[], now: number): PlatformUsage['platforms'] {
  const out = {} as PlatformUsage['platforms'];
  for (const b of BUCKETS) {
    out[b] = {} as Record<`${WindowDays}d`, UsageCounts>;
    for (const w of WINDOWS) {
      out[b][`${w}d`] = { activeAthletes: 0, serverErrors5xx: b === 'ios-app' ? null : 0, bugReports: 0 };
    }
  }
  for (const w of WINDOWS) {
    const since = now - w * DAY_MS;
    const active = new Map<UsageBucket, Set<string>>(BUCKETS.map((b) => [b, new Set<string>()]));
    for (const e of events) {
      if (e.athlete_id && TEST_ACCOUNT_IDS.has(e.athlete_id)) continue;
      const t = Date.parse(e.created_at);
      if (!(t >= since && t <= now)) continue;
      const b = bucketOf(e.platform);
      if (e.athlete_id) active.get(b)!.add(e.athlete_id);
      const cell = out[b][`${w}d`];
      if (e.kind === 'api_error' && cell.serverErrors5xx !== null) cell.serverErrors5xx += 1;
    }
    for (const r of reports) {
      if (r.athlete_id && TEST_ACCOUNT_IDS.has(r.athlete_id)) continue;
      if (r.source === 'detector') continue;
      const t = Date.parse(r.created_at);
      if (!(t >= since && t <= now)) continue;
      const b = bucketOf(r.platform);
      if (r.athlete_id) active.get(b)!.add(r.athlete_id);
      if (r.category === 'bug_report') out[b][`${w}d`].bugReports += 1;
    }
    for (const b of BUCKETS) out[b][`${w}d`].activeAthletes = active.get(b)!.size;
  }
  return out;
}

type Db = SupabaseClient;

/**
 * Read the last 30 days of one table, asking for `platform` first and dropping it (and then `optional`) when
 * the column is missing. A missing TABLE reads as no rows.
 */
async function readWindow<T>(
  db: Db, table: string, base: string, optional: string[], since: string,
): Promise<{ rows: T[]; platform: boolean }> {
  const read = (cols: string) => fetchAllRows<T>((from, to) => db
    .from(table)
    .select(cols)
    .gte('created_at', since)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .range(from, to) as unknown as PromiseLike<{ data: T[] | null; error: unknown }>);
  const attempts: Array<{ cols: string; platform: boolean }> = [
    { cols: [base, ...optional, 'platform'].join(', '), platform: true },
    { cols: [base, ...optional].join(', '), platform: false },
    { cols: base, platform: false },
  ];
  let last: unknown = null;
  for (const a of attempts) {
    try {
      return { rows: await read(a.cols), platform: a.platform };
    } catch (error) {
      if (isMissingTable(error)) return { rows: [], platform: false };
      if (!isMissingColumn(error)) throw error;
      last = error;
    }
  }
  throw last;
}

export async function loadPlatformUsage(db: Db, now = Date.now()): Promise<PlatformUsage> {
  const since = new Date(now - 30 * DAY_MS).toISOString();
  const [events, reports] = await Promise.all([
    readWindow<EventRow>(db, 'client_events', 'athlete_id, kind, created_at', [], since),
    readWindow<ReportRow>(db, 'feedback', 'athlete_id, category, created_at', ['source'], since),
  ]);
  const notes = [
    'serverErrors5xx = 5xx answers the web client saw (client_events kind api_error). No server-side 5xx count is stored by platform; ios-app is null because the native app does not post client_events (Sentry has the platform tag).',
    'activeAthletes = distinct athletes with a client_events row or a filed report on that platform in the window. The native app only appears here through its bug reports until it posts client_events.',
    'untagged = rows from before migration 454, or written while it was unapplied.',
  ];
  if (!events.platform || !reports.platform) notes.push('Migration 454 is not applied on every table: those rows are all under untagged.');
  return {
    generatedAt: new Date(now).toISOString(),
    windows: WINDOWS,
    platforms: summarisePlatformUsage(events.rows, reports.rows, now),
    platformColumn: { clientEvents: events.platform, feedback: reports.platform },
    notes,
  };
}

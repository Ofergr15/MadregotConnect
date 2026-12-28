import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID, isStaffRole } from '@/lib/constants';
import { enablementRows } from '@/lib/features/server';
import { resolveFeature } from '@/lib/features/flags';
import { loadWeekSummary } from '@/lib/week-story/server';
import type { SummaryWindow } from '@/lib/week-story/summary';
import type { NotificationLocale } from '@/lib/notifications/locale';
import {
  decideRecipient, summaryPushCopy, WEEK_SUMMARY_PUSH_FLAG, WEEK_SUMMARY_PUSH_URL, type SkipReason,
} from './summary-push';

type Db = SupabaseClient;

interface AthleteRow {
  id: string;
  role: string | null;
  status: string | null;
  group_id: string | null;
  extra_roles?: string[] | null;
  is_academy: boolean | null;
  notification_prefs: Record<string, unknown> | null;
}

export interface WouldSend {
  athleteId: string;
  locale: NotificationLocale;
  title: string;
  body: string;
  url: string;
  km: number;
  runs: number;
}

export interface SummaryPushDryRun {
  dryRun: true;
  window: SummaryWindow;
  members: number;
  skipped: Record<SkipReason, number>;
  wouldSend: WouldSend[];
  /** Members whose summary could not be read (logged, not sent). */
  failed: number;
}

const COLS = 'id, role, status, group_id, extra_roles, is_academy, notification_prefs';
const BATCH = 8;

async function activeMembers(db: Db): Promise<AthleteRow[]> {
  const q = (cols: string) => db.from('athletes').select(cols).eq('coach_id', COACH_ID).eq('status', 'active');
  const { data, error } = await q(COLS);
  if (!error) return (data || []) as unknown as AthleteRow[];
  // Pre-127 databases have no extra_roles.
  const r = await q(COLS.replace('extra_roles, ', ''));
  if (r.error) throw new Error(r.error.message);
  return (r.data || []) as unknown as AthleteRow[];
}

/**
 * Who would get the Sunday weekly summary push for `window`, and what it would say.
 * READS ONLY: no push is sent and nothing is written (no ledger row, no inbox row).
 *
 * Order of the gates per member: the `week_summary_push` flag (default off, so with no
 * enablement row nobody is a recipient and no summary is even read), the 'achievements'
 * preference and quiet hours (decideRecipient), then the week itself — a week with no
 * qualifying run gets nothing, as the card shows nothing.
 */
export async function dryRunWeekSummaryPush(db: Db, window: SummaryWindow, now: Date): Promise<SummaryPushDryRun> {
  const skipped: Record<SkipReason, number> = { not_active: 0, flag_off: 0, club_account: 0, muted: 0, quiet_hours: 0, no_runs: 0 };
  const members = await activeMembers(db);
  // A missing feature_enablements table (pre-191) is "no rows": the default, off.
  const rows = (await enablementRows(WEEK_SUMMARY_PUSH_FLAG, db)) ?? [];

  const eligible: Array<{ id: string; locale: NotificationLocale }> = [];
  for (const a of members) {
    const flagOn = resolveFeature(WEEK_SUMMARY_PUSH_FLAG, rows, {
      id: String(a.id), groupId: a.group_id ? String(a.group_id) : null, role: a.role,
      extraRoles: a.extra_roles ?? [], isAcademy: !!a.is_academy,
    }).enabled;
    const d = decideRecipient({
      athleteId: a.id, role: a.role, status: a.status, isStaff: isStaffRole(a.role),
      prefs: a.notification_prefs, flagOn,
    }, now.getTime());
    if (d.send) eligible.push({ id: a.id, locale: d.locale });
    else skipped[d.reason] += 1;
  }

  const wouldSend: WouldSend[] = [];
  let failed = 0;
  for (let i = 0; i < eligible.length; i += BATCH) {
    const chunk = eligible.slice(i, i + BATCH);
    const results = await Promise.all(chunk.map((e) => loadWeekSummary(db, e.id, window).catch((err) => {
      console.error('week-summary-push: summary read failed', e.id, errorCode(err));
      failed += 1;
      return undefined;
    })));
    chunk.forEach((e, j) => {
      const s = results[j];
      if (s === undefined) return;
      if (!s) { skipped.no_runs += 1; return; }
      const copy = summaryPushCopy(e.locale, s);
      wouldSend.push({ athleteId: e.id, locale: e.locale, ...copy, url: WEEK_SUMMARY_PUSH_URL, km: s.numbers.km, runs: s.numbers.runs });
    });
  }

  return { dryRun: true, window, members: members.length, skipped, wouldSend, failed };
}

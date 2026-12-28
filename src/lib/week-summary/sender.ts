import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { enablementRows } from '@/lib/features/server';
import { resolveFeature } from '@/lib/features/flags';
import { notifyAthlete, localesForAthletes } from '@/lib/push';
import { tickLedger } from '@/lib/cron/tick-ledger';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { israelNow, israelToday } from '@/lib/utils';
import { readClubDefault, loadMeSummary } from './server';
import {
  cleanStored, dueWindow, editorUrl, effectiveSettings, FEATURE_KEY, ledgerTag, PUSH_KIND, PUSH_LIVE_KEY, pushCopy,
  sendWeekday, WEEK_RANGES,
} from './model';

/**
 * T94b — the weekly summary push, one per runner per week, on THEIR range's last day at THEIR
 * time (model.ts dueWindow). Called by cron/tick every five minutes.
 *
 * Two switches, both default off:
 *  - the `native_week_summary` flag, per runner — nobody outside it is even read;
 *  - app_settings `week_summary_push` = 'on' turns it LIVE. Anything else is a DRY RUN: the same
 *    runners, the same windows and texts are computed and reported in the tick's JSON, and
 *    nothing is sent and no ledger row is written. Read a dry run before turning it on:
 *      INSERT INTO app_settings (key, value) VALUES ('week_summary_push', 'on');
 *
 * No push for a week without a run (there is nothing to share).
 */

type Db = SupabaseClient;

export interface WeekSummaryOutcome {
  athleteId: string;
  weekEnd: string;
  range: string;
  result: 'sent' | 'dry' | 'already' | 'no_runs' | 'unreachable' | 'failed';
  body?: string;
}

export interface WeekSummaryRun {
  mode: 'live' | 'dry' | 'idle';
  due: number;
  sent: number;
  outcomes: WeekSummaryOutcome[];
}

interface AthleteRow {
  id: string;
  group_id: string | null;
  role: string | null;
  extra_roles?: string[] | null;
  is_academy: boolean | null;
  notification_prefs: Record<string, unknown> | null;
}

const LEDGER_KIND = 'training_before';
const ledgerUrl = (tag: string) => `#ledger:${tag}`;

/** True on a day some range sends on (Saturday or Sunday); the tick skips every other day for free. */
export const isSendDay = (weekday: number) => WEEK_RANGES.some((r) => sendWeekday(r) === weekday);

export async function runWeekSummaryPushes(db: Db, now: Date = new Date()): Promise<WeekSummaryRun> {
  const { weekday, hour, minute } = israelNow(now);
  if (!isSendDay(weekday)) return { mode: 'idle', due: 0, sent: 0, outcomes: [] };

  const rows = await enablementRows(FEATURE_KEY, db);
  if (!rows || !rows.some((r) => r.enabled)) return { mode: 'idle', due: 0, sent: 0, outcomes: [] };

  const { data: setting } = await db.from('app_settings').select('value').eq('key', PUSH_LIVE_KEY).maybeSingle();
  const live = String(setting?.value ?? '').trim().toLowerCase() === 'on';

  const athletes = await fetchAllRows<AthleteRow>((a, b) => db.from('athletes')
    .select('id, group_id, role, extra_roles, is_academy, notification_prefs')
    .eq('coach_id', COACH_ID).eq('status', 'active')
    .order('id').range(a, b));
  const club = await readClubDefault(db);
  const today = israelToday(now);
  const minuteOfDay = hour * 60 + minute;

  const due = athletes.flatMap((a) => {
    const on = resolveFeature(FEATURE_KEY, rows, {
      id: a.id, groupId: a.group_id, role: a.role, extraRoles: a.extra_roles ?? [], isAcademy: !!a.is_academy,
    }).enabled;
    if (!on) return [];
    const settings = effectiveSettings(club, cleanStored(a.notification_prefs?.weekSummary));
    const w = dueWindow(settings, today, minuteOfDay);
    return w ? [{ athleteId: a.id, w }] : [];
  });
  if (!due.length) return { mode: live ? 'live' : 'dry', due: 0, sent: 0, outcomes: [] };

  // One read for the whole batch: which of these already went out.
  const tags = due.map((d) => ledgerUrl(ledgerTag(d.athleteId, d.w)));
  const { data: ledger, error: ledgerError } = await db.from('scheduled_notifications').select('url')
    .eq('kind', LEDGER_KIND).eq('status', 'sent').in('url', tags);
  // Not read is not "nobody got it": everybody due would be told again. The next tick asks again, to the end of the day.
  if (ledgerError) throw ledgerError;
  const done = new Set((ledger || []).map((r) => String((r as { url: string }).url)));
  const locales = await localesForAthletes(due.map((d) => d.athleteId)).catch(() => new Map());

  const once = tickLedger(db as never, (step, err) => console.error(`[week-summary] ${step}`, errorCode(err)));
  const outcomes: WeekSummaryOutcome[] = [];
  let sent = 0;
  for (const { athleteId, w } of due) {
    const tag = ledgerTag(athleteId, w);
    const base = { athleteId, weekEnd: w.weekEnd, range: w.range };
    if (done.has(ledgerUrl(tag))) { outcomes.push({ ...base, result: 'already' }); continue; }
    try {
      const summary = await loadMeSummary(db, athleteId, w);
      if (!summary) { outcomes.push({ ...base, result: 'no_runs' }); continue; }
      const locale = locales.get(athleteId) === 'en' ? 'en' : 'he';
      const copy = pushCopy(locale, summary);
      if (!live) { outcomes.push({ ...base, result: 'dry', body: copy.body }); continue; }
      // The ledger is written BEFORE the send, so of two ticks at once one sends, and one cut while it sends is not followed by
      // a second push. Not written = not sent now: the next tick tries again, to the end of the day. It stays whether or not a
      // device took it: the inbox row exists either way, and a runner with no subscription should not be retried all day.
      const claimed = await once.claim(tag);
      if (claimed !== 'mine') { outcomes.push({ ...base, result: claimed === 'taken' ? 'already' : 'failed' }); continue; }
      const res = await once.sendClaimed(tag, (started) => notifyAthlete({
        onStart: started,
        athleteId, kind: PUSH_KIND, category: 'week_summary', url: editorUrl(w.weekStart), tag: `week-summary-${w.weekEnd}`,
        copy: (l) => pushCopy(l === 'en' ? 'en' : 'he', summary),
      }), (r) => r.delivered ?? 0);
      if (res.subscriptions === 0) outcomes.push({ ...base, result: 'unreachable' });
      else { outcomes.push({ ...base, result: 'sent' }); sent++; }
    } catch (err) {
      console.error('[week-summary] push failed', athleteId, errorCode(err));
      outcomes.push({ ...base, result: 'failed' });
    }
  }
  return { mode: live ? 'live' : 'dry', due: due.length, sent, outcomes };
}

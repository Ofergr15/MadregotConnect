import type { SupabaseClient } from '@supabase/supabase-js';
import { israelNow, israelToday } from '@/lib/utils';
import { notifyAthlete } from '@/lib/push';
import { neutralReportCopy, painFollowupCopy, painNoCheckinCopy } from '@/lib/notifications/copy';
import { isFeatureEnabled } from '@/lib/features/server';
import { followupDue, pickOneFollowupPerRunner, type Trend } from './pain';
import { neutralPainWords } from './pain-relations';
import { painRecipientIds } from './pain-server';
import { errorCode, swallowAs } from '@/lib/errors/swallowed';
import { nameOr } from '@/lib/notifications/catalog';
import { neutralNoCheckinCopy } from '@/lib/notifications/neutral-push';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

/**
 * The 09:00 Israel pass over open pain reports (cron/tick). Asks the runner
 * (`pain_followup`, deep link to the check-in screen) on the cadence in
 * lib/feedback/pain.ts, one question per runner per day; after 14 days it stops
 * asking the runner and tells their coaches once (`pain_no_checkin`). An athlete
 * whose feature was switched off since is skipped — no questions about a screen
 * they can no longer open. Returns how many were asked / escalated.
 */
export async function runPainFollowups(db: Db, now: Date = new Date()): Promise<{ asked: number; escalated: number }> {
  const hour = israelNow(now).hour;
  const today = israelToday(now);
  const { data, error } = await db.from('pain_reports')
    .select('id, athlete_id, area, status, created_at, last_followup_on, escalated_at').eq('status', 'open').limit(500);
  if (error || !data?.length) return { asked: 0, escalated: 0 };
  const rows = data as Array<{ id: string; athlete_id: string; area: string; status: 'open'; created_at: string; last_followup_on: string | null; escalated_at: string | null }>;
  const { data: cks, error: cksError } = await db.from('pain_checkins').select('report_id, trend, created_at').in('report_id', rows.map((r) => r.id)).order('created_at');
  // Who already answered is not known: ask nobody and tell no coach. The next pass of the hour tries again.
  if (cksError) {
    console.error('[pain follow-ups] check-ins not read, round skipped:', errorCode(cksError));
    return { asked: 0, escalated: 0 };
  }
  const lastTrend = new Map<string, Trend>();
  for (const c of (cks || []) as Array<{ report_id: string; trend: Trend }>) lastTrend.set(c.report_id, c.trend);

  const ask: Array<{ id: string; athleteId: string; createdAt: string; area: string }> = [];
  const escalate: typeof ask = [];
  for (const r of rows) {
    const action = followupDue({
      status: r.status, createdOn: israelToday(new Date(r.created_at)), lastAskedOn: r.last_followup_on,
      lastTrend: lastTrend.get(r.id) ?? null, escalated: !!r.escalated_at,
    }, today, hour);
    const item = { id: r.id, athleteId: r.athlete_id, createdAt: r.created_at, area: r.area };
    if (action === 'ask') ask.push(item);
    else if (action === 'escalate') escalate.push(item);
  }

  let asked = 0;
  for (const r of pickOneFollowupPerRunner(ask)) {
    if (!(await isFeatureEnabled('feedback_pain', r.athleteId, db))) continue;
    await notifyAthlete({
      athleteId: r.athleteId, kind: 'pain_followup', url: `/me/pain/${r.id}/checkin`, tag: `pain-followup-${r.id}`,
      category: 'workouts', copy: painFollowupCopy,
    }).catch(swallowAs('feedback.followups', null));
    // Every due report of this runner is marked asked today, so a second one doesn't ask tomorrow instead.
    await db.from('pain_reports').update({ last_followup_on: today }).in('id', ask.filter((a) => a.athleteId === r.athleteId).map((a) => a.id));
    asked++;
  }

  let escalated = 0;
  for (const r of escalate) {
    // The feature gate comes first, as for the runner's question above: switched off for this
    // athlete → no recipient lookup, no coach notification, no escalated_at write (2026-11-22).
    // The report stays unescalated, so switching the feature back on still escalates it once.
    if (!(await isFeatureEnabled('feedback_pain', r.athleteId, db))) continue;
    const [{ ids, coverTo }, { data: a }] = await Promise.all([
      painRecipientIds(db, r.athleteId, { at: r.createdAt }),
      db.from('athletes').select('name').eq('id', r.athleteId).maybeSingle(),
    ]);
    const neutral = await neutralPainWords(db, ids, r.athleteId);
    await Promise.all(ids.map((id) => notifyAthlete({
      athleteId: id, kind: 'pain_no_checkin', url: `/coach/pain/${r.id}`, tag: `pain-nocheckin-${r.id}`,
      category: 'management', actorAthleteId: r.athleteId, ...(coverTo?.has(id) ? { coverTo: coverTo.get(id) } : {}), ...(neutral.has(id) ? { hideActor: true } : {}),
      copy: (locale) => neutral.has(id) ? neutralReportCopy(locale) : painNoCheckinCopy(locale, { athleteName: nameOr(locale, a?.name, 'fallback.clubMember') }),
      pushCopy: neutral.has(id) ? undefined : (locale) => neutralNoCheckinCopy(locale, { name: nameOr(locale, a?.name, 'fallback.clubMember') }),
    }).catch(swallowAs('feedback.followups', null))));
    await db.from('pain_reports').update({ escalated_at: now.toISOString() }).eq('id', r.id);
    escalated++;
  }
  return { asked, escalated };
}

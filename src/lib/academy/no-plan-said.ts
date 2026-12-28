import type { createServerClient } from '@/lib/supabase/server';
import type { ActualActivity } from '@/lib/academy/adherence';
import type { AcademyWeek, AcademyWeekReport } from '@/lib/academy/report';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { errorCode } from '@/lib/errors/swallowed';
import { withWeekDraft } from './week-draft';

/**
 * Switch `academy_no_plan_said`: an academy trainee with no club group today, and no week their coach wrote (a race that staff
 * wrote is not one), has no plan that week. The report grades them by the club's week; the staff's pages do not show it as theirs.
 * The condition is the week board's (api/academy/week-board, `ownWeek`), and that nothing is written and waiting (week-draft.ts): with a
 * draft, or drafts that were not read, the week stays as it was. Used by the answers of pages alone: the reports, the
 * summaries and the alerts read lib/academy/report and stay as they are.
 */
type Db = ReturnType<typeof createServerClient>;

export const noPlanSaidOn = (db: Db): Promise<boolean> => clubSwitchOn('academy_no_plan_said', db);

/** Of these trainees, the ones with no plan in the week. */
async function withNoPlan(db: Db, ids: string[], weekStart: string): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const alone = await db.from('athletes').select('id').in('id', ids).is('group_id', null);
  if (alone.error) throw alone.error;
  const some = ((alone.data || []) as Array<{ id: string }>).map((r) => r.id);
  if (!some.length) return new Set();
  const plans = await db.from('weekly_plans').select('athlete_id, manual:parsed_workouts->manual').in('athlete_id', some).eq('week_start_date', weekStart);
  if (plans.error) throw plans.error;
  const own = new Set(((plans.data || []) as Array<{ athlete_id: string; manual?: unknown }>).filter((r) => r.manual !== true).map((r) => r.athlete_id));
  const rest = some.filter((id) => !own.has(id));
  const drafts = await withWeekDraft(db, rest, weekStart);
  return new Set(rest.filter((id) => drafts?.has(id) === false));
}

/** The week as it is with no plan: nothing planned, and every run of it among `unmatched`, each once, by day. */
export function weekWithNoPlan(week: AcademyWeek): AcademyWeek {
  const { sameDay, all: _all, ...rest } = week;
  const taken = [...week.workouts, ...(sameDay ?? [])].flatMap((w) => (w.actual ? [w.actual] : []));
  const runs = new Map<string, ActualActivity>([...taken, ...(week.unmatched ?? [])].map((r) => [String(r.id), r]));
  return {
    ...rest,
    plannedCount: 0, completedCount: 0, completionRate: 0, avgScore: 0,
    ...('avgAccuracy' in week ? { avgAccuracy: null } : {}),
    ...('gradedCount' in week ? { gradedCount: 0 } : {}),
    workouts: [],
    unmatched: [...runs.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/** The report for a page of `readerId`, whose own week stays as it is: it would tell them of a draft. Switch off, or anything here not read = the report as it is. */
export async function reportSayingNoPlan(open: () => Db, report: AcademyWeekReport, readerId?: string | null): Promise<AcademyWeekReport> {
  try {
    const db = open();
    if (!(await noPlanSaidOn(db))) return report;
    const none = await withNoPlan(db, report.athletes.map((a) => a.athleteId).filter((id) => id !== readerId), report.weekStart);
    if (!none.size) return report;
    return { ...report, athletes: report.athletes.map((a) => (none.has(a.athleteId) ? { ...a, week: weekWithNoPlan(a.week), noPlan: true as const } : a)) };
  } catch (err) {
    console.error('academy: who has no plan was not read (the week is shown as graded):', errorCode(err));
    return report;
  }
}

import type { createServerClient } from '@/lib/supabase/server';
import { allAcademyTraineeIds } from '@/lib/academy/book-server';
import { coverersByTrainee, coverOn, type CoverTo } from '@/lib/academy/coach-cover-server';
import { coachIdsByTrainee } from '@/lib/academy/trainee-coaches';
import { outOn } from '@/lib/athletes/away-server';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { heldRoles, STAFF_HOLDING_ROLES } from '@/lib/auth/roles';
import { COACH_ID } from '@/lib/constants';
import type { TickLedger } from '@/lib/cron/tick-ledger';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { planDeadlineCopy } from '@/lib/notifications/catalog';
import { isFixtureEmail } from '@/lib/notifications/feedback-recipients';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { notifyAthlete } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { israelNow } from '@/lib/utils';
import { monitorOnlyOf } from '@/lib/watch/monitor-only';
import { loadOverrides, loadOwners } from '@/lib/week-setup/server';
import { DEADLINE_FEATURE, OFF_SLOT, REMIND_HOUR, deadlineWindow, entryOf, isEntered, whoOwes, type Facts, type VersionLine } from './deadline';

type Db = ReturnType<typeof createServerClient>;
interface PersonRow { id: string; name: string | null; email: string | null; status: string | null; approved: boolean | null; role: string | null; extra_roles?: unknown }

/** "No plan this week" was said about it. */
export const weekOff = async (db: Db, week: string): Promise<boolean> => (await loadOverrides(db))[week]?.[OFF_SLOT]?.off === true;

/** The same for the Saturday 20:00 "what is missing" (cron/tick). Switch off, or not read = no: it is sent as before. */
export async function noPlanSaid(db: Db, week: string): Promise<boolean> {
  try { return await clubSwitchOn(DEADLINE_FEATURE, db) && await weekOff(db, week); } catch { return false; }
}

/**
 * Who has a plan for that week and who does not. THROWS when any part was not read: what is not known is never "missing", so
 * there is then no card and no push. Not asked for: a trainee whose plan is kept outside, and who is injured or on a break
 * on the Sunday the week begins.
 */
export async function loadDeadlineFacts(db: Db, week: string, now: Date): Promise<Facts> {
  const [off, owners, academy, tests, people, versions, plans] = await Promise.all([
    weekOff(db, week), loadOwners(db), allAcademyTraineeIds(db), testAccountIds(db, { orThrow: true }),
    fetchAllRows<PersonRow>((a, b) => db.from('athletes').select('id, name, email, status, approved, role, extra_roles').eq('coach_id', COACH_ID).order('id').range(a, b)),
    fetchAllRows<VersionLine & { athlete_id: string | null }>((a, b) => db.from('weekly_plan_versions').select('id, athlete_id, state, publish_at, source').eq('week_start', week).order('id').range(a, b)),
    fetchAllRows<{ athlete_id: string | null; coach_id: string | null; status: string | null; manual: unknown }>((a, b) => db.from('weekly_plans')
      .select('id, athlete_id, coach_id, status, manual:parsed_workouts->manual').eq('week_start_date', week).order('id').range(a, b)),
  ]);
  const living = people.filter((p) => (p.status ?? 'active') === 'active' && p.approved !== false && !isFixtureEmail(p.email) && !tests.has(p.id));
  const names = new Map(living.map((p) => [p.id, (p.name ?? '').trim()]));
  const staff = new Map(living.map((p) => [p.id, heldRoles(p.role, p.extra_roles)] as const).filter(([, r]) => r.some((x) => STAFF_HOLDING_ROLES.includes(x))));

  const all = academy.filter((id) => names.has(id));
  const [outside, away, coaches] = await Promise.all([monitorOnlyOf(db, all), outOn(db, all, week), coachIdsByTrainee(db, all, undefined, { orThrow: true })]);
  if (!away) throw new Error('who is out was not read');
  const ids = all.filter((id) => !outside.has(id) && !away.has(id));

  const entry = (who: string | null) => entryOf(
    versions.filter((v) => (v.athlete_id ?? null) === who),
    plans.filter((p) => (p.athlete_id ?? null) === who && p.manual !== true && (who !== null || p.coach_id === COACH_ID)).map((p) => p.status),
    PLAN_STATUSES, now,
  );
  const wanted = owners.workouts === 'both' ? ['coach', 'admin'] : [owners.workouts];
  return {
    week, off, club: entry(null),
    clubOwners: [...staff].filter(([, roles]) => roles.some((r) => wanted.includes(r))).map(([id]) => id),
    trainees: ids.map((id) => ({ id, name: names.get(id) ?? '', coachIds: (coaches.get(id) ?? []).filter((c) => staff.has(c)), entry: entry(id) })),
    coachNames: new Map([...staff.keys()].map((id) => [id, names.get(id) ?? ''])),
  };
}

/**
 * Switch `coach_cover`: while a coach is away, whoever covers hears of their trainees and they do not. Nobody covers a trainee under
 * 21, nor the packs' week: those stay with the coach. Not read = nobody covers, as everywhere (coach-cover-server.ts).
 */
async function toWhoCovers(db: Db, f: Facts): Promise<Facts> {
  if (f.off || !(await coverOn(db))) return f;
  const missing = f.trainees.filter((t) => !isEntered(t.entry));
  const swaps = new Map<string, Map<string, CoverTo>>();
  for (const coach of new Set(missing.flatMap((t) => t.coachIds))) {
    swaps.set(coach, await coverersByTrainee(db, new Map(missing.filter((t) => t.coachIds.includes(coach)).map((t) => [t.id, [coach]]))));
  }
  return { ...f, trainees: f.trainees.map((t) => {
    const own = t.coachIds.filter((c) => !swaps.get(c)?.get(t.id)?.size);
    const by = new Map<string, string | null>();
    // For two coaches of one trainee: the later last day, and no last day wins.
    for (const c of t.coachIds) for (const [id, to] of swaps.get(c)?.get(t.id) ?? []) {
      const had = by.get(id);
      if (!own.includes(id)) by.set(id, had === null || to === null ? null : had && had > to ? had : to);
    }
    return own.length === t.coachIds.length ? t : { ...t, coachIds: [...own, ...by.keys()], byCover: by };
  }) };
}

type Ledger = Pick<TickLedger, 'already' | 'sendOnce' | 'markFired'>;

/**
 * cron/tick, Friday 12:00-12:59: one push to each coach who still owes the packs' week or a trainee's. No names in it, and no hour
 * at which it goes out to the runners: not every app can set one. Off = the switch is read and nothing else.
 * Something not read, or a send that failed: the next run of the hour tries again, for those who heard nothing yet.
 */
export async function runPlanDeadlinePush(db: Db, now: Date, ledger: Ledger, onFail: (what: string, err: unknown) => void): Promise<string[]> {
  const w = deadlineWindow(now);
  const { weekday, hour } = israelNow(now);
  if (!w || weekday !== 5 || hour !== REMIND_HOUR) return [];
  if (!(await clubSwitchOn(DEADLINE_FEATURE, db))) return [];
  const all = `plan-deadline:${w.week}`;
  if ((await ledger.already(all)) !== false) return [];
  let sent = 0;
  let again = false;
  for (const o of whoOwes(await toWhoCovers(db, await loadDeadlineFacts(db, w.week, now)))) {
    const tag = `${all}:${o.coachId}`;
    try {
      const told = await ledger.already(tag);
      if (told === null) again = true;
      if (told !== false) continue;
      const n = await ledger.sendOnce(tag, async () => {
        const r = await notifyAthlete({
          athleteId: o.coachId, kind: 'plan_deadline', category: 'management', actorAthleteId: null, tag: all, ...(o.coverTo ? { coverTo: o.coverTo } : {}),
          url: o.club ? `/dashboard/week?week=${w.week}` : '/dashboard/academy',
          copy: (locale) => planDeadlineCopy(locale, { week: w.week, club: o.club, trainees: o.trainees, covers: o.covers }),
        });
        // No device took it and no inbox row was written: given back. One that may have arrived is not sent again.
        if (r.lost && r.delivered === 0 && !r.unsure) throw new Error('the reminder reached nobody');
        return r.delivered ?? 0;
      });
      if (n !== null) sent += 1;
    } catch (err) {
      again = true;
      onFail('plan deadline: one coach', err);
    }
  }
  if (!again) await ledger.markFired(all, sent);
  return sent ? [`planDeadline ${w.week} → ${sent}`] : [];
}

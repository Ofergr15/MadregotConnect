import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import type { ParsedWorkout } from '@/lib/ai/types';
import { classifyWorkout, type WorkoutType } from '@/lib/plans/session-summary';
import { trainingDayBeforeCopy, trainingEveningBeforeCopy, type PushCopy } from '@/lib/notifications/copy';
import { loadApprovals, qualityOf } from '@/lib/notifications/approval-server';
import { gateState } from '@/lib/notifications/approval';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { daysByMark } from '@/lib/quality-session/marked-days';
import { planWorkoutLists } from '@/lib/quality-session/server';
import { PLAN_DAYS_KEY, parsePlanDays } from '@/lib/quality-session/plan-days';
import { folderName, readFolderLedger, type FolderEntry } from '@/lib/quality-session/photos-server';
import { readFolderAccess } from '@/lib/quality-session/folder-close';
import {
  OVERRIDES_KEY, OWNERS_KEY, addDays, normalizeOwners, readiness, weekTimeline,
  type OverrideStore, type Owners, type PlanStatus, type Readiness, type TimelineRow,
} from './model';
import { pollsOfWeek, type WeekPoll } from '@/lib/surveys';
import { LOG_KEY, skipped, withEntry, type LogAction, type LogEntry, type LogStore, type Step } from './log';
import { planDelivered } from '@/lib/watch/delivered';
import { WATCH_RESULTS_KEY, summarize, type WatchResultsStore } from './watch-results';
import { PLANNED_POLLS_KEY, pendingOf, type PlannedPoll, type PlannedPollStore } from './planned-polls';
import { swallowAs } from '@/lib/errors/swallowed';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';

type Db = ReturnType<typeof createServerClient>;

/**
 * The week as the "תחילת שבוע" screen shows it, read from what already exists: the
 * plan rows, the one-day sessions, the program PDFs, the reminder settings and the
 * tick's own ledger, the approvals, the quality-day pick and the photo folders. Only
 * the owners and this week's notification changes are new (lib/week-setup/model.ts).
 */

/**
 * One app_settings row; `fallback` when there is none. A read that FAILED throws: every store here is changed by reading
 * it whole and writing it whole back, so "could not read" taken for "empty" would erase everybody else's part of it.
 */
export async function readSetting<T>(supabase: Db, key: string, fallback: T): Promise<T> {
  const { data, error } = await supabase.from('app_settings').select('value').eq('key', key).maybeSingle();
  if (error) throw error;
  if (!data?.value) return fallback;
  try { return (typeof data.value === 'string' ? JSON.parse(data.value) : data.value) as T; } catch { return fallback; }
}

export async function writeSetting(supabase: Db, key: string, value: unknown): Promise<void> {
  const { error } = await supabase.from('app_settings')
    .upsert({ key, value: JSON.stringify(value), updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw error;
}

export const loadOverrides = (supabase: Db) => readSetting<OverrideStore>(supabase, OVERRIDES_KEY, {});

/**
 * One change to the week's overrides. They all live in one settings row, so it is written only while it
 * is still the row that was read; when somebody saved in between, the change is made again on theirs.
 */
export async function changeOverrides(supabase: Db, change: (store: OverrideStore) => OverrideStore): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const { data: row, error } = await supabase.from('app_settings').select('updated_at').eq('key', OVERRIDES_KEY).maybeSingle();
    if (error) throw error;
    // The version first, the value after it: a save in between only makes the write below miss.
    const value = JSON.stringify(change(await loadOverrides(supabase)));
    // Never the stamp that was read, even within one millisecond: it is what tells the two saves apart.
    const updated_at = new Date(Math.max(Date.now(), (Date.parse(row?.updated_at ?? '') || 0) + 1)).toISOString();
    if (!row) {
      const { error: insertError } = await supabase.from('app_settings').insert({ key: OVERRIDES_KEY, value, updated_at });
      if (!insertError) return;
      if (insertError.code !== '23505') throw insertError;
      continue;
    }
    const { data: won, error: writeError } = await supabase.from('app_settings').update({ value, updated_at })
      .eq('key', OVERRIDES_KEY).eq('updated_at', row.updated_at).select('key');
    if (writeError) throw writeError;
    if (won?.length) return;
  }
  throw new Error('week overrides busy');
}

export const loadOwners = async (supabase: Db): Promise<Owners> => normalizeOwners(await readSetting(supabase, OWNERS_KEY, null));

interface ReminderConfig { teamDays: number[]; dayBefore: { enabled: boolean; hour: number }; eveningBefore: { enabled: boolean; hour: number }; workoutHour: number }
const REMINDER_DEFAULT: ReminderConfig = { teamDays: [2, 5], dayBefore: { enabled: true, hour: 8 }, eveningBefore: { enabled: true, hour: 18 }, workoutHour: 5 };

export interface WeekDay {
  dayOfWeek: number;
  date: string;
  /** The day's sessions in the default lane (pack 2), the way the club reads its week. */
  sessions: Array<{ name: string; km: number; optional: boolean; type: WorkoutType }>;
  daySession: { title: string; startTime: string | null; quality: boolean; nutrition: Array<{ when: string; text: string }> } | null;
  team: boolean;
  quality: boolean;
  /** What the evening-before automation would call this day's photo folder. */
  folderName: string;
}


export interface WeekSnapshot {
  weekStart: string;
  /** `newestStatus`: the newest row's, the one a send to the watches takes (watch-batches). It differs from `status` when
   *  a newer draft stands beside a week that was sent: the send would publish that draft. */
  /** `delivered`: something of a published plan reached a watch; null = not read (lib/watch/delivered). */
  plan: { status: PlanStatus; createdAt: string | null; newestStatus: PlanStatus; delivered: boolean | null };
  pdf: { training: string | null; nutrition: string | null };
  /** program_weeks.week_number for this week (or the next after the last one), for the PDF upload. */
  weekNumber: number;
  days: WeekDay[];
  teamDays: number[];
  workoutHour: number;
  qualityDays: number[];
  /** The pick for this week was made by hand (else it is the plan's own guess). */
  qualityPicked: boolean;
  /** The days are this week's "אימון חשוב" marks: changed in the plan, not here. False for a week without marks. */
  qualityByMarks: boolean;
  /** `closed`: its link is for viewing only by now (`photo_folder_closes`); an editor can open it again. */
  folders: Record<string, FolderEntry & { closed?: true }>;
  timeline: TimelineRow[];
  approvalMode: string;
  /** This week's staff polls (the fixed weekly pack poll is gone, 2026-10-20). */
  polls: WeekPoll[];
  owners: Owners;
  staff: Array<{ id: string; name: string; role: string }>;
  readiness: Readiness;
  /** Who did what this week, oldest first (lib/week-setup/log). */
  log: LogEntry[];
  /** Who has the week on their watch, from the last sends (lib/week-setup/watch-results); null before any. */
  watches: { ok: number; total: number; failed: Array<{ id: string; name: string; error?: string; waiting?: true }>; at: string; by: string } | null;
  /** Polls written for this week on the screen, sent or still waiting (lib/week-setup/planned-polls). */
  plannedPolls: PlannedPoll[];
  /** The pace groups, for a poll's or a notification's "למי". */
  groups: Array<{ id: string; name: string }>;
}

const LANE = 'group2';

function typeOf(w: unknown): WorkoutType {
  try { return classifyWorkout({ steps: [], ...(w as object) } as unknown as ParsedWorkout); } catch { return 'easy'; }
}

export async function loadWeek(supabase: Db, weekStart: string): Promise<WeekSnapshot> {
  const weekEnd = addDays(weekStart, 6);
  const [plans, sessions, program, lastProgram, reminderRaw, fired, approvals, planDaysRaw, folders, overrides, owners, templates, custom, staff, log, watchStore, plannedStore, groupRows] = await Promise.all([
    supabase.from('weekly_plans').select('id, status, created_at, parsed_workouts').eq('coach_id', COACH_ID).is('athlete_id', null).eq('week_start_date', weekStart),
    supabase.from('day_sessions').select('session_date, title, start_time, quality, nutrition').gte('session_date', weekStart).lte('session_date', weekEnd),
    supabase.from('program_weeks').select('week_number, training_pdf_url, nutrition_pdf_url').eq('week_start_date', weekStart).maybeSingle(),
    supabase.from('program_weeks').select('week_number, week_start_date').lt('week_start_date', weekStart).order('week_start_date', { ascending: false }).limit(1).maybeSingle(),
    readSetting<Partial<ReminderConfig>>(supabase, 'reminder_config', {}),
    supabase.from('scheduled_notifications').select('url').eq('status', 'sent').like('url', '#ledger:%')
      .gte('last_sent_at', `${addDays(weekStart, -2)}T00:00:00Z`).lte('last_sent_at', `${addDays(weekEnd, 1)}T23:59:59Z`).limit(500),
    loadApprovals(supabase).catch(() => null),
    supabase.from('app_settings').select('value').eq('key', PLAN_DAYS_KEY).maybeSingle(),
    readFolderLedger(supabase).catch(() => ({} as Record<string, FolderEntry>)),
    loadOverrides(supabase),
    loadOwners(supabase),
    pollsOfWeek(supabase, weekStart, weekEnd).catch(() => [] as WeekPoll[]),
    supabase.from('scheduled_notifications').select('id, title_he, body_he, scheduled_at, next_run_at, last_sent_at, status, audience_type, audience_id, schedule_type')
      .eq('kind', 'custom').in('status', ['scheduled', 'sent'])
      .gte('next_run_at', `${addDays(weekStart, -1)}T21:00:00Z`).lte('next_run_at', `${weekEnd}T21:00:00Z`).limit(50),
    supabase.from('athletes').select('id, name, role, extra_roles, is_super_user').or('role.in.(admin,coach),is_super_user.eq.true'),
    loadWeekLog(supabase, weekStart),
    readSetting<WatchResultsStore>(supabase, WATCH_RESULTS_KEY, {}),
    readSetting<PlannedPollStore>(supabase, PLANNED_POLLS_KEY, {}),
    supabase.from('groups').select('id, name').eq('coach_id', COACH_ID).order('created_at', { ascending: true }),
  ]);

  // What decides whether a step is done: not read is an error, never "missing". (A table this database does not have yet
  // is truly empty.)
  const unread = [plans, sessions, program, lastProgram, fired, planDaysRaw].find((r) => r.error && !isSchemaMissing(r.error));
  if (unread?.error) throw unread.error;

  const cfg: ReminderConfig = { ...REMINDER_DEFAULT, ...reminderRaw, dayBefore: { ...REMINDER_DEFAULT.dayBefore, ...reminderRaw.dayBefore }, eveningBefore: { ...REMINDER_DEFAULT.eveningBefore, ...reminderRaw.eveningBefore } };
  const rows = (plans.data ?? []) as Array<{ id: string; status: string; created_at: string; parsed_workouts: Record<string, { workouts?: Array<{ dayOfWeek: number; name: string; expectedDistanceM?: number; optional?: boolean }> }> }>;
  const plan = rows.find((r) => r.status === 'pushed') ?? rows.find((r) => r.status === 'partial') ?? rows[0] ?? null;
  const lane = plan?.parsed_workouts?.[LANE]?.workouts ?? plan?.parsed_workouts?.group1?.workouts ?? [];
  // Whether it reached the watches depends on the plan row alone: read beside the days, not after them.
  const status = (plan?.status ?? 'none') as PlanStatus;
  const deliveredRead = plan && (status === 'pushed' || status === 'partial') ? planDelivered(supabase, plan.id) : Promise.resolve(false);
  void Promise.allSettled([deliveredRead]);
  const byMarks = await daysByMark(supabase as never, planWorkoutLists(plan?.parsed_workouts ?? null));
  const picked = byMarks ?? parsePlanDays((planDaysRaw.data?.value as string | null) ?? null)[weekStart];
  const sessionsByDate = new Map((sessions.data ?? []).map((s: { session_date: string; title: string | null; start_time: string | null; quality: boolean | null; nutrition: unknown }) => [s.session_date, s]));

  const days: WeekDay[] = Array.from({ length: 7 }, (_, d) => {
    const date = addDays(weekStart, d);
    const ds = sessionsByDate.get(date);
    return {
      dayOfWeek: d,
      date,
      sessions: lane.filter((w) => w.dayOfWeek === d).map((w) => ({ name: w.name, km: Math.round((w.expectedDistanceM ?? 0) / 100) / 10, optional: !!w.optional, type: typeOf(w) })),
      daySession: ds ? {
        title: ds.title || '', startTime: ds.start_time ? ds.start_time.slice(0, 5) : null, quality: !!ds.quality,
        nutrition: Array.isArray(ds.nutrition) ? (ds.nutrition as Array<{ when: string; text: string }>) : [],
      } : null,
      team: cfg.teamDays.includes(d),
      quality: picked ? picked.includes(d) : !!ds?.quality,
      folderName: folderName(date),
    };
  });

  const firedTags = new Set((fired.data ?? []).map((r: { url: string }) => r.url.replace(/^#ledger:/, '')));
  // The approval rule the tick applies (lib/notifications/approval), per team date — with the
  // tick's own "is it a quality day" (qualityOf), not this screen's pick, so the two agree.
  const teamDates = cfg.teamDays.map((d) => addDays(weekStart, d));
  const qualityDates = new Set<string>();
  if (approvals?.mode === 'quality') {
    const q = await Promise.all(teamDates.map((d) => qualityOf(supabase, d).catch(() => null)));
    teamDates.forEach((d, i) => { if (q[i]) qualityDates.add(d); });
  }
  const approvalFor = (teamDate: string) => (approvals && approvals.mode !== 'off'
    ? gateState(approvals, teamDate, approvals.mode === 'team' || qualityDates.has(teamDate))
    : 'not_needed');

  const timeline = weekTimeline({
    weekStart,
    teamDays: cfg.teamDays,
    dayBefore: cfg.dayBefore,
    eveningBefore: cfg.eveningBefore,
    fired: firedTags,
    overrides,
    approval: approvalFor,
    copy: (stage, teamDay) => (stage === 'dayBefore'
      ? trainingDayBeforeCopy('he', { day: teamDay, askPack: false })
      : trainingEveningBeforeCopy('he', { day: teamDay, goingCount: 0, askPack: false })),
    custom: (custom.data ?? []).map((c: { id: string; title_he: string; body_he: string; next_run_at: string | null; scheduled_at: string | null; last_sent_at: string | null; status: string; audience_type: string; audience_id: string | null; schedule_type: string }) => ({
      id: c.id, title: c.title_he, body: c.body_he,
      // A repeating one that is still running stands at its next send, not at its last one.
      at: (c.schedule_type === 'recurring' && c.status === 'scheduled' ? c.next_run_at : null) || c.last_sent_at || c.next_run_at || c.scheduled_at || `${weekStart}T09:00:00Z`,
      audience: c.audience_type, group: c.audience_type === 'group' ? c.audience_id : null, scheduleType: c.schedule_type, sent: c.status === 'sent',
    })),
  });

  const staffRows = (staff.data ?? []) as Array<{ id: string; name: string; role: string; extra_roles: string[] | null; is_super_user: boolean | null }>;
  const planStatus = (s: string | undefined): PlanStatus => (s === 'draft' || s === 'partial' || s === 'pushed' ? s : 'none');
  const delivered = await deliveredRead;
  const newest = [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  const folderMap: WeekSnapshot['folders'] = {};
  for (const d of days) if (folders[d.date]) folderMap[d.date] = folders[d.date];
  if (Object.values(folderMap).some((f) => f.folderId)) {
    // Not read: the week opens without the "open again" button.
    const access = await readFolderAccess(supabase).catch((err: unknown) => { console.error('[week-setup] folder access not read:', err); return {} as Awaited<ReturnType<typeof readFolderAccess>>; });
    for (const [date, f] of Object.entries(folderMap)) if (access[date]?.closedAt && access[date].folderId === f.folderId) folderMap[date] = { ...f, closed: true };
  }

  return {
    weekStart,
    plan: { status: planStatus(plan?.status), createdAt: plan?.created_at ?? null, newestStatus: planStatus(newest?.status), delivered },
    pdf: { training: program.data?.training_pdf_url ?? null, nutrition: program.data?.nutrition_pdf_url ?? null },
    weekNumber: program.data?.week_number
      ?? (lastProgram.data ? lastProgram.data.week_number + Math.round((Date.parse(weekStart) - Date.parse(lastProgram.data.week_start_date)) / (7 * 86_400_000)) : 1),
    days,
    teamDays: cfg.teamDays,
    workoutHour: cfg.workoutHour,
    qualityDays: days.filter((d) => d.quality).map((d) => d.dayOfWeek),
    qualityPicked: !!picked,
    qualityByMarks: !!byMarks,
    folders: folderMap,
    timeline,
    approvalMode: approvals?.mode ?? 'off',
    polls: templates,
    owners,
    staff: staffRows.filter((s) => !/^test /i.test(s.name)).map((s) => ({ id: s.id, name: s.name, role: s.is_super_user ? 'admin' : s.role })),
    readiness: readiness({
      planStatus: plan ? (status as 'draft' | 'partial' | 'pushed') : 'none',
      delivered,
      nutrition: !!program.data?.nutrition_pdf_url || skipped(log, 'nutrition'),
      qualityPicked: !!picked,
      toApprove: timeline.filter((r) => r.state === 'approve').length,
      polls: templates.length > 0 || pendingOf(plannedStore[weekStart]).length > 0 || skipped(log, 'polls'),
      message: log.some((e) => e.step === 'message' && e.action === 'message_sent') || skipped(log, 'message'),
    }),
    log,
    // Only days were sent so far: nobody was sent the week, so there is no "how many of how many" to show.
    watches: Object.keys(watchStore[weekStart]?.runners ?? {}).length ? { ...summarize(watchStore[weekStart]), at: watchStore[weekStart].at, by: watchStore[weekStart].by } : null,
    // The publisher's address is the server's business only.
    plannedPolls: (plannedStore[weekStart] ?? []).map((p) => ({ ...p, email: '' })),
    groups: ((groupRows.data ?? []) as Array<{ id: string; name: string }>).map((g) => ({ id: g.id, name: g.name })),
  };
}

/** The Sunday of the week `date` is in, and of the next one. */
export function weekStartOf(date: string = israelToday()): string {
  return planWeekStartOf(date.slice(0, 10));
}
export { qualityOf };

// ── who did what (lib/week-setup/log) ────────────────────────────────────────────────

/**
 * Record one action of the week, by the person in the session. Best-effort: a failed write
 * never fails the action it describes (the plan is saved; the line about it is a bonus).
 * False: it was not kept, for the one action that is nothing but its line (week-setup/skip).
 */
export async function logWeek(supabase: Db, weekStart: string, who: { athleteId: string | null; name: string } | null,
  step: Step, action: LogAction, detail?: string, more: Pick<LogEntry, 'nothingNew'> = {}): Promise<boolean> {
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return false;
    const store = await readSetting<LogStore>(supabase, LOG_KEY, {});
    const e: LogEntry = { at: new Date().toISOString(), by: who?.athleteId ?? null, name: who?.name?.trim() || 'מדרגות', step, action, ...(detail ? { detail: detail.slice(0, 120) } : {}), ...(more.nothingNew ? { nothingNew: more.nothingNew } : {}) };
    await writeSetting(supabase, LOG_KEY, withEntry(store, weekStart, e, israelToday()));
    return true;
  } catch (err) {
    console.warn('[week-setup] log failed', step, action, err);
    return false;
  }
}

export const loadWeekLog = async (supabase: Db, weekStart: string): Promise<LogEntry[]> =>
  ((await readSetting<LogStore>(supabase, LOG_KEY, {}))[weekStart] ?? []);

/**
 * "Your turn" — a push and an inbox row to every admin / super user but the one who acted
 * (Ofer, 10-24: "then I know I can go on to the polls"). The Saturday screen's handoffs:
 * the coach's plan uploaded, a part marked done.
 */
/** `copy` is fixed text, or a builder that gets each admin's own notification language. */
export async function tellWeekAdmins(supabase: Db, weekStart: string, actorId: string | null, copy: PushCopy | ((locale: NotificationLocale) => PushCopy)): Promise<number> {
  const { notifyAthlete } = await import('@/lib/push');
  const { data: admins } = await supabase.from('athletes').select('id').or('role.eq.admin,is_super_user.eq.true');
  let sent = 0;
  for (const a of (admins ?? []).filter((x: { id: string }) => x.id !== actorId)) {
    const r = await notifyAthlete({
      athleteId: a.id, kind: 'week_setup_done', actorAthleteId: actorId, url: `/dashboard/week?week=${weekStart}`, category: 'management',
      copy: typeof copy === 'function' ? copy : () => copy,
    }).catch(swallowAs('week-setup', null));
    sent += r?.delivered ?? 0;
  }
  return sent;
}

/** A verified caller (no name on it) as the log's "who". */
export async function whoOf(supabase: Db, athleteId: string | null): Promise<{ athleteId: string | null; name: string }> {
  if (!athleteId) return { athleteId: null, name: 'מדרגות' };
  const { data } = await supabase.from('athletes').select('name').eq('id', athleteId).maybeSingle();
  return { athleteId, name: (data?.name as string | undefined) || 'מדרגות' };
}

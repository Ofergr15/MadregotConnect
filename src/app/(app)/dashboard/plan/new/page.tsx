'use client';

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { isPdf, storeWeekTrainingPdf } from '@/lib/plans/week-pdf';
import { PLAN_FILE_TYPES, PlanFileError, askPlanReader, planFileBody, planFileProblem, planFileType, reportPlanFile } from '@/lib/plans/plan-file';
import { useLeaveWarning } from '@/lib/plans/leave-warning';
import { useClubList } from '@/lib/plans/club-list';
import { useSearchParams, useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { WatchNotes } from '@/components/WatchNotes';
import {
  Upload,
  FileText,
  Loader2,
  Send,
  Edit3,
  Calendar,
  X,
  Search,
  Users,
  UserCheck,
  Layers,
  CheckCircle,
  XCircle,
  RotateCcw,
  Save,
  Clock,
  CheckCircle2,
  AlertCircle,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Plus,
  Watch,
  RefreshCw,
  ClipboardList,
  Sparkles,
  Image as ImageIcon,
  Check,
} from 'lucide-react';
import { WeekView } from '@/components/WeekView';
import { QualityDayChip, QualityDaysCard, useQualityDays } from './QualityDays';
import { ImportantWorkouts, keepMark } from './ImportantWorkouts';
import { withPresetMarks } from '@/lib/plans/preset-marks';
import { placeInDay } from '@/lib/plans/session-label';
import { loadFeatures, useFeatureState } from '@/lib/features/use-feature';
import { PlanVerifyCard } from './PlanVerifyCard';
import { PlanNamesCard } from './PlanNamesCard';
import { useApi } from '@/lib/api';
import type { MessageApproval } from '@/lib/plan-builder/message-approval';
import { reportClientFetchError } from '@/lib/sentry/report-client-fetch';
import { slotKey, watchSentCopy, workoutLine } from '@/lib/notifications/watch-push-copy';
import { WorkoutEditorPanel } from '@/components/WorkoutEditor';
import { WatchPreview } from '@/components/WatchPreview';
import { NOBODY, RecipientPicker, recipientIds, recipientsLabel, sendQuestion, type Recipients, type RosterPerson } from '@/components/day-session/WatchSend';
import { PlanWatchNotRead, PlanWatchTrack, usePlanWatch } from '@/components/plans/PlanWatchTrack';
import { DayByDayReview } from '@/components/DayByDayReview';
import { ParsedWorkout, ParsedWeeklyPlan, GroupedWeeklyPlans, WorkoutStep } from '@/lib/ai/types';
import { splitIntoGroups, mergeGroupsToUnified, applyUnifiedEditsToGroups, openStoredWeek, packSession, putWorkout, type EditedSession } from '@/lib/ai/splitGroups';
import { PackStepsDiffer } from '@/lib/plans/carry-steps';
import type { StepOrigin } from '@/lib/plans/step-tree';
import { undoAutoFixes } from '@/lib/plans/auto-fix';
import { weekSaves } from '@/lib/plans/week-saves';
import { weekSender, type Stopped, type SaveHow } from '@/lib/plans/week-sender';
import { clubPaceGroupOf } from '@/lib/plans/pace-group';
import {
  planDaysOf,
  selectedDayCountOf,
  selectedSessions,
  selectedWorkoutCount as countSelectedWorkouts,
  sessionSlot,
  remapForAthlete,
  dayMapChanges,
  type DayMap,
} from '@/lib/plans/push-selection';
import { cn, activityLocalDay, formatActivityTime, formatWeekRange, israelToday, planWeekStartOf, shiftWeekStart } from '@/lib/utils';
import { getSupabase } from '@/lib/supabase/client';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { weekBadge } from '@/lib/watch/delivered';
import { gotNoAnswer } from '@/lib/no-answer';
import { resendWarning, type SentDay } from '@/lib/plans/resend-warning';
import { israelClock } from '@/lib/watch/day-status';
import { useIsSuperUser } from '@/lib/impersonation';
import { Sheet, ConfirmSheet, SegmentedControl, Button, InsetSection, InsetRow, Switch } from '@/components/ui';
import { personMatches } from '@/lib/search/match';

const HARDCODED_COACH_ID = '30f056a7-c651-490e-8356-615ea9eff097';

type PushTab = 'all' | 'groups' | 'athletes';

interface SavedPlanSummary {
  id: string;
  week_start_date: string;
  status: 'draft' | 'pushed' | 'partial';
  created_at: string;
  parsed_workouts: GroupedWeeklyPlans | ParsedWeeklyPlan;
  /** Which save of the week this is, for the next save to send back. */
  weekVersion?: string;
  // No `original_input`: /api/plans stopped sending it (nothing here ever read
  // it), so declaring it would describe a field that is never present.
}

interface Athlete {
  id: string;
  name: string;
  email?: string;
  group_id?: string;
  status: string;
  hasGarmin?: boolean;
  hasStrava?: boolean;
}

interface Group {
  id: string;
  name: string;
  level?: string;
  marathonGoal?: string;
  paceOffsetSeconds?: number;
  athlete_count?: number;
  athleteCount?: number;
  /** The App Review demo group: not one of packs 1-3 (lib/plans/pace-group). */
  testOnly?: boolean;
}

interface PushResultItem {
  athleteId: string;
  athleteName: string;
  status: 'success' | 'failed';
  error?: string;
  oldStays?: unknown; code?: string; days?: string[]; takenOff?: { days?: string[] };
}

interface MatchReviewData {
  workouts: ParsedWorkout[];
  activities: Array<{
    id: string;
    athlete_id: string;
    start_time: string;
    activity_name: string | null;
    distance: number | null;
  }>;
  matches: Array<{
    activity_id: string;
    workout_key: string;
    // 'garmin_workout' = the activity carried the id of the workout we pushed,
    // so this pairing is the watch's own answer rather than a scored guess.
    match_method: 'auto' | 'manual' | 'garmin_workout';
    score: number | null;
  }>;
  athletes: Array<{ id: string; name: string }>;
  // False when activity_plan_matches (migration 054) isn't applied — the route
  // still returns the week's activities, but nothing can be matched or saved.
  matchesAvailable?: boolean;
}

/**
 * How far from its planned day a run may still be offered as a candidate for a
 * workout. Kept equal to MAX_DAY_DELTA in lib/plans/activity-matcher, so a coach
 * can hand-confirm exactly the pairings the automatic matcher considers — before,
 * a session moved by a day could be auto-matched but not manually re-pointed,
 * and its name rendered as a raw workout key.
 */
const MATCH_DAY_TOLERANCE = 1;

function matchCandidates(workouts: ParsedWorkout[], startTime: string): ParsedWorkout[] {
  const day = activityLocalDay(startTime);
  return workouts
    .filter((workout) => Math.abs(workout.dayOfWeek - day) <= MATCH_DAY_TOLERANCE)
    .sort((a, b) => Math.abs(a.dayOfWeek - day) - Math.abs(b.dayOfWeek - day));
}

// One shared definition rather than a local one (there were two identical copies
// of this and five more `sundayOf`s). Also pins the week to Israel's calendar day
// instead of the device's, so a phone left on another timezone can't put the coach
// and the athlete on different weeks.
function getCurrentWeekSunday(offset: number = 0): string {
  return shiftWeekStart(planWeekStartOf(), offset);
}

/** Sunday to Saturday, as `activities` names them. */
const DAY_KEYS = ['daySun', 'dayMon', 'dayTue', 'dayWed', 'dayThu', 'dayFri', 'daySat'] as const;

function isSaturday(): boolean {
  return new Date().getDay() === 6;
}

function getDefaultOffset(): number {
  return isSaturday() ? 1 : 0;
}

function ErrorBanner({ message, className }: { message: string; className?: string }) {
  return (
    <div className={cn('bg-accent-red/10 border border-accent-red/30 rounded-lg p-4 text-accent-red-ink text-sm', className)}>
      {message}
    </div>
  );
}

/** The runners and the packs were not read: nothing can go to the watches, and one tap reads them again. */
function RunnersNotRead({ text, again, onAgain }: { text: string; again: string; onAgain: () => void }) {
  return (
    <div role="alert" className="mt-2 rounded-lg border border-accent-red/30 bg-accent-red/10 p-3 text-sm text-accent-red-ink">
      <p>{text}</p>
      <button type="button" onClick={onAgain} className="min-h-[44px] font-bold underline">{again}</button>
    </div>
  );
}

export default function WeeklyPlannerPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const t = useTranslations('planner');
  const tFile = useTranslations('planner.file');
  const tShort = useTranslations('common');
  const tDoubt = useTranslations('publish'); // the one "no answer" sentence
  const tSend = useTranslations('watchSend'); // the question before a send, as in the one-day send
  const superUser = useIsSuperUser();
  // "אימון חשוב" per workout. While it is on, the quality days card and chips are not shown: the days follow the marks.
  const markOn = useFeatureState('important_workout_mark');
  const sentWords = useFeatureState('watch_sent_date') === true;
  const oldDays = superUser && markOn === false;
  const { data: reminders } = useApi<{ config?: { teamDays?: number[] } }>(markOn ? '/api/reminder-config' : null);
  const teamDays = reminders?.config?.teamDays ?? [];
  // For a file read that took minutes: the group days as they are known by then.
  const teamDaysNow = useRef<number[]>([]);
  useEffect(() => { teamDaysNow.current = reminders?.config?.teamDays ?? []; }, [reminders]);
  const tDays = useTranslations('activities');
  const locale = useLocale();
  const DAY_LABELS = [
    tDays('daySun'), tDays('dayMon'), tDays('dayTue'), tDays('dayWed'),
    tDays('dayThu'), tDays('dayFri'), tDays('daySat'),
  ];
  // Not from DAY_LABELS: a callback that hands on its entries makes the React compiler count the array as changeable
  // from here on, and every useCallback below fails react-hooks/preserve-manual-memoization.
  const namesOfDays = (days: number[]) => days.map((d) => tDays(DAY_KEYS[d])).join(', ');

  // --- Week navigation ---
  const [weekOffset, setWeekOffsetState] = useState(() => {
    const w = searchParams.get('week');
    return w ? parseInt(w, 10) : getDefaultOffset();
  });

  const setWeekOffset = (val: number | ((prev: number) => number)) => {
    setWeekOffsetState(prev => {
      const next = typeof val === 'function' ? val(prev) : val;
      const params = new URLSearchParams(window.location.search);
      if (next === getDefaultOffset()) params.delete('week');
      else params.set('week', String(next));
      const qs = params.toString();
      router.replace(`/dashboard/plan/new${qs ? `?${qs}` : ''}`, { scroll: false });
      return next;
    });
  };

  const weekStartDate = getCurrentWeekSunday(weekOffset);
  const weekLabel = formatWeekRange(weekStartDate, locale);

  // --- Plans data ---
  // The displayed week only, not the season: `parsed_workouts` is ~22 KB a week,
  // and this list's sole reader is the `.find` below. Fetching every week cost
  // 245 KB on mount and grew with the season, to render one of them.
  const [weekPlans, setWeekPlans] = useState<SavedPlanSummary[]>([]);
  const [loadingPlans, setLoadingPlans] = useState(true);

  // --- Current week plan ---
  const currentPlan = useMemo(
    () => weekPlans.find((p) => p.week_start_date === weekStartDate) || null,
    [weekPlans, weekStartDate]
  );

  // --- Create mode (only when no plan exists; auto-open on Saturday for next week) ---
  const [showCreate, setShowCreate] = useState(() => isSaturday());
  const [inputText, setInputText] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);

  // --- Review/Edit mode ---
  const [editMode, setEditMode] = useState(false);
  const [groupedPlans, setGroupedPlans] = useState<GroupedWeeklyPlans | null>(null);
  const [activeGroup, setActiveGroup] = useState<1 | 2 | 3>(1);
  const [parsedPlan, setParsedPlan] = useState<ParsedWeeklyPlan | null>(null);
  const [showClipboardReview, setShowClipboardReview] = useState(false);
  const [clipboardWorkoutIndex, setClipboardWorkoutIndex] = useState(0);
  const [refineNote, setRefineNote] = useState<string | null>(null);
  const [clipboardPreview, setClipboardPreview] = useState<string | null>(null);
  const [clipboardText, setClipboardText] = useState('');
  const [clipboardLoading, setClipboardLoading] = useState(false);
  // Distinct from `clipboardLoading`, which also covers rendering a preview and
  // refining: only a publish in flight makes the review screen's board dots pulse.
  const [clipboardPublishing, setClipboardPublishing] = useState(false);
  const [clipboardInstruction, setClipboardInstruction] = useState('');
  const [clipboardRefineScope, setClipboardRefineScope] = useState<'current' | 'all'>('all');
  const [clipboardEditing, setClipboardEditing] = useState(false);
  const [showMatchReview, setShowMatchReview] = useState(false);
  const [matchReview, setMatchReview] = useState<MatchReviewData | null>(null);
  const [matchReviewLoading, setMatchReviewLoading] = useState(false);
  // Sheet-based picker for the activity → workout match — replaces the raw <select>.
  const [matchPickerActivityId, setMatchPickerActivityId] = useState<string | null>(null);

  // --- Save state ---
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  // A new text read over a week its runners have: on this screen only (this plan's id) until it is saved or published by
  // hand. Unchecked, it must not reach them, and the week they have must not go. The ref is for what runs before the next draw.
  const [textOnly, setTextOnly] = useState<string | null>(null);
  const textOnlyRef = useRef<string | null>(null);
  /** The same for edits: the coach said not to save beside a timed week (this plan's id). Nothing is saved, or asked, until they press save or publish. */
  const [timedNo, setTimedNo] = useState<string | null>(null);
  const keepTextOnly = (planId: string | null, why?: 'timed') => { textOnlyRef.current = planId; setTextOnly(planId); setTimedNo(why ? planId : null); };
  const leaving = useLeaveWarning(!!textOnly, (href) => router.push(href));
  const [savedPlanId, setSavedPlanId] = useState<string | null>(null);
  // What the page shows NOW, for a file read that took minutes: meanwhile the coach may have moved to another week, or published this one.
  // The week's workouts as they are now: a file read takes minutes, and the coach may mark some meanwhile.
  const shownWeek = useRef<{ week: string; workouts: ParsedWorkout[] | null }>({ week: weekStartDate, workouts: null });
  const onScreen = useRef<{ week: string; plan: SavedPlanSummary | null; sending: boolean }>({ week: weekStartDate, plan: currentPlan, sending: false });
  // The week's quality days (super user): reloaded when the plan is replaced or re-saved.
  const qualityDays = useQualityDays(weekStartDate, oldDays && !!currentPlan, `${currentPlan?.id}:${lastSavedAt?.getTime()}`);

  // --- Delete ---
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // --- Sync-from-program overwrite confirmation ---
  const [confirmSyncFromProgram, setConfirmSyncFromProgram] = useState(false);
  /** A pasted text or a file, over a draft that somebody saved meanwhile: it waits for the coach's answer. */
  const [pasteWaits, setPasteWaits] = useState<{ go: () => void } | null>(null);

  // --- Push ---
  const [showPush, setShowPush] = useState(false);
  const [previewEditIdx, setPreviewEditIdx] = useState<number | null>(null);
  const [pushTab] = useState<PushTab>('all');
  // Who a send goes to: everyone / packs / people (components/day-session/WatchSend.tsx). Nobody until picked, on every opening.
  const [recipients, setRecipients] = useState<Recipients>(NOBODY);
  // Everyone, or a whole pack, is asked about before it goes.
  const [askingSend, setAskingSend] = useState(false);
  // The send sheet showing the tracking of the week's send (lib/plans/watch-status.ts).
  const [trackOpen, setTrackOpen] = useState(false);
  // Which days to send. null = whole week (default); an array = only those days.
  const [pushDays, setPushDays] = useState<number[] | null>(null);
  // Custom weeks: athlete id → which weekday each session lands on for THEM.
  // Only exceptions are stored, and only for this sheet — reopening the planner
  // starts from the plan's own week again, deliberately, because a remembered
  // shift nobody can see is how somebody quietly stops getting Tuesdays.
  const [dayMaps, setDayMaps] = useState<Record<string, DayMap>>({});
  /** Whose custom week is open in the editor. */
  const [customAthleteId, setCustomAthleteId] = useState<string | null>(null);
  /** Whether the "pick an athlete" row is showing. */
  const [customOpen, setCustomOpen] = useState(false);
  // Runners and packs, read as soon as there is a week: read only with the send sheet, a publish on a fresh page
  // skipped the watches without a word.
  const club = useClubList<Athlete, Group>(HARDCODED_COACH_ID, !!savedPlanId, showPush || showClipboardReview);
  const athletes = useMemo(() => club.list?.athletes ?? [], [club.list]);
  const groups = useMemo(() => club.list?.groups ?? [], [club.list]);
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  const [selectedAthleteIds, setSelectedAthleteIds] = useState<string[]>([]);
  const [athleteSearch, setAthleteSearch] = useState('');
  const [pushing, setPushing] = useState(false);
  onScreen.current = { week: weekStartDate, plan: currentPlan, sending: pushing || clipboardPublishing };
  shownWeek.current = { week: weekStartDate, workouts: parsedPlan?.workouts ?? null };
  // Off = the week goes to the watches without the athletes' "workouts ready" push.
  const [notifyAthletes, setNotifyAthletes] = useState(true);
  // Publish and send to the watches as one act (2026-10-20): only when it is ticked, for this publish.
  const [alsoWatches, setAlsoWatches] = useState(false);
  // The plan whose last publish, on this screen, went to the app and not to the watches.
  const [publishedOnly, setPublishedOnly] = useState<string | null>(null);
  // The coach's own line per session for that push, by slotKey (lib/notifications/watch-push-copy.ts).
  const [notifyLines, setNotifyLines] = useState<Record<string, string>>({});
  const [editingLine, setEditingLine] = useState<string | null>(null);
  const [pushResults, setPushResults] = useState<PushResultItem[] | null>(null);
  const [watchSaid, setWatchSaid] = useState<PushResultItem[]>([]); // what the last send says beside "sent"
  // Which group is expanded in the "All Athletes" tab to reveal its members.
  const [expandedAllGroup, setExpandedAllGroup] = useState<string | null>(null);

  // --- This week's uploaded program PDF (source material shown while planning) ---
  const [programPdfUrl, setProgramPdfUrl] = useState<string | null>(null);
  const [showProgramViewer, setShowProgramViewer] = useState(false);

  // --- Error ---
  const [error, setError] = useState<string | null>(null);

  // --- Derived ---
  const hasInput = inputText.trim().length > 0 || imageFile !== null;

  const activeAthletes = useMemo(
    () => athletes.filter((a) => a.status === 'active'),
    [athletes]
  );

  /** Whose week can be bent at all: a custom day is a scheduled Garmin date. */
  const garminAthletes = useMemo(
    () => activeAthletes.filter((a) => a.hasGarmin),
    [activeAthletes]
  );

  const filteredAthletes = useMemo(() => {
    if (!athleteSearch.trim()) return activeAthletes;
    const q = athleteSearch.toLowerCase();
    return activeAthletes.filter((a) => personMatches(a.name, q, a.email));
  }, [activeAthletes, athleteSearch]);

  // The club as the picker draws it: pack 1..3 fastest first, the same order as the labels.
  // Anyone not in pace group 1–3 is drawn as `outOfPack` — shown, unchecked, never sent
  // the club week (2026-12-01) — instead of being folded into pack 2.
  const roster = useMemo<RosterPerson[]>(() => {
    // While the groups are unclear (not exactly 3, or a goal that isn't a time) the resolver
    // answers the old mapping — group2 default included — so nobody is drawn out of pack.
    return activeAthletes.map((a) => {
      const key = clubPaceGroupOf(groups, a.group_id);
      const outOfPack = key === null;
      const pack = (key === 'group1' ? 0 : key === 'group3' ? 2 : 1) as 0 | 1 | 2;
      return { id: a.id, name: a.name, pack, hasWatch: !!a.hasGarmin, ...(outOfPack ? { outOfPack } : {}) };
    }).sort((x, y) => Number(!!x.outOfPack) - Number(!!y.outOfPack) || x.pack - y.pack || x.name.localeCompare(y.name));
  }, [activeAthletes, groups]);
  const pickedIds = useMemo(() => recipientIds(roster, recipients), [roster, recipients]);
  const pushTargetCount = pickedIds.length;
  const question = sendQuestion(recipients, pushTargetCount, tSend, 'week');
  const watch = usePlanWatch(savedPlanId, weekStartDate, pushing);
  // "לעדכן בשעונים" (mockup watch-update, 2): days edited since they went to the watches,
  // and who holds the previous version (lib/watch/changes.ts).
  const { data: watchChanges, mutate: recheckChanges } = useApi<{ days: Array<{ key: string; dayOfWeek: number; date: string; stale: string[] }>; staleAthletes: string[]; messageApproval?: MessageApproval }>(
    savedPlanId && !pushing ? `/api/watch/changes?planId=${savedPlanId}` : null,
  );
  /** One runner alone hears as before (api/garmin/push-workouts). */
  const messageHeld = pushTargetCount === 1 ? undefined : watchChanges?.messageApproval;
  const watchFull = (watch.data?.runners || []).filter((r) => r.state === 'ok' && r.total > 0 && r.ok === r.total).length;
  // Publishing to the app alone also makes the week 'pushed': "sent" is only what reached a watch, and not read is neither.
  const onWatch: 'yes' | 'no' | 'unknown' = watch.data?.delivered ? 'yes' : watch.error ? 'unknown' : 'no';
  // What goes with the week (ON DELETE CASCADE: the record of the sends, the runs matched to its workouts). A draft may be on watches too:
  // a week that was sent and is being rewritten.
  const removeQuestion = onWatch === 'yes' ? 'removeConfirmSent' : !watch.data ? 'removeConfirmUnknown'
    : currentPlan && currentPlan.status !== 'draft' ? 'removeConfirmPublished' : 'removeConfirm';
  const watchFailed = (watch.data?.runners || []).some((r) => r.state === 'failed');

  // --- Reset create mode when navigating weeks ---
  useEffect(() => {
    setShowCreate(isSaturday() && weekOffset === 1);
    setError(null);
  }, [weekOffset]);

  /** Edits not stored yet: nothing is sent to a watch while there are any (lib/plans/week-saves). */
  const [saves] = useState(() => weekSaves<GroupedWeeklyPlans>());
  /** The weeks whose timed publish was cancelled by a save from here. Said until the page is loaded again: nothing else says it. */
  const [timedCancelled, setTimedCancelled] = useState<string[]>([]);
  const cancelledTimed = (planId: string) => setTimedCancelled((ids) => (ids.includes(planId) ? ids : [...ids, planId]));
  /** Another week is timed in the plan builder and will take this draft's place: the save waits for the answer. */
  const [timedAsk, setTimedAsk] = useState<{ at: string; publish: boolean; answer: (save: boolean) => void; open: boolean } | null>(null);
  /** Every save of the whole week goes through here, with the version it was made on (lib/plans/week-sender). */
  const [sender] = useState(() => weekSender(cancelledTimed, (at, publish) => new Promise((answer) => setTimedAsk({ at, publish, answer, open: true }))));
  // Somebody else changed this plan since it was read here: nothing is saved until their week is loaded.
  const [changed, setChanged] = useState<{ planId: string; days: number[] } | null>(null);
  const changedText = changed && changed.planId === savedPlanId
    ? t('errors.weekChanged', { days: namesOfDays(changed.days) }) : null;
  /** Why a save was stopped, in the coach's language; a week that changed also gets the line with "load it". */
  const whyStopped = (stopped: Stopped): string => {
    if (stopped.why === 'busy') return t('errors.weekBusy');
    if (stopped.why === 'timed') return t('errors.weekTimed');
    setChanged(stopped);
    setShowClipboardReview(false); // the sheet would cover the words
    return t('errors.weekChanged', { days: namesOfDays(stopped.days) });
  };
  /** A save of the week. Throws, in the coach's language, when somebody else changed or is saving it. */
  const sendWeek = async (init: RequestInit & { body: string }, how?: SaveHow) => {
    const { res, stopped } = await sender.send(init, { how });
    const { plan_id } = JSON.parse(init.body) as { plan_id: string };
    // Not over a new text that waits here already, nor over another week.
    if (stopped?.why === 'timed' && onScreen.current.plan?.id === plan_id && textOnlyRef.current !== plan_id && saves.holds(plan_id)) keepTextOnly(plan_id, 'timed');
    if (stopped) throw new Error(stopped.why === 'timed' && how === 'publish' ? t('errors.weekTimedPublish') : whyStopped(stopped));
    if (res.ok) setChanged(null);
    return res;
  };

  // --- Fetch the displayed week's plan ---
  // Re-runs on week navigation rather than fetching once, which is the trade the
  // `week_start_date` narrowing buys: one ~22 KB request per week actually looked
  // at, instead of one 245 KB request for weeks nobody opens. `cancelled` guards
  // the races that per-week fetching introduces — arrowing through weeks quickly
  // could otherwise land an older response on top of a newer one.
  useEffect(() => {
    let cancelled = false;
    const fetchPlans = async () => {
      setLoadingPlans(true);
      try {
        const res = await fetch(
          `/api/plans?coach_id=${HARDCODED_COACH_ID}&week_start_date=${weekStartDate}`,
          { headers: await bearerHeaders(false) },
        );
        if (res.ok) {
          const data = await res.json();
          if (!cancelled) { sender.saw(data.plans); setWeekPlans(data.plans || []); }
        }
      } catch {
        // silent
      } finally {
        if (!cancelled) setLoadingPlans(false);
      }
    };
    fetchPlans();
    return () => { cancelled = true; };
  }, [weekStartDate, sender]);

  // --- Find this week's uploaded training program PDF (Sunday-keyed) ---
  useEffect(() => {
    let cancelled = false;
    setProgramPdfUrl(null);
    setShowProgramViewer(false);
    const fetchProgram = async () => {
      try {
        // Bearer sent ahead of the approved requireMember gate (owner 03.12), held until the native client sends one too.
        const res = await fetch('/api/program-weeks', { headers: await bearerHeaders(false) });
        if (!res.ok) return;
        const weeks = await res.json();
        const match = Array.isArray(weeks)
          ? weeks.find((w: any) => w.week_start_date === weekStartDate)
          : null;
        if (!cancelled) setProgramPdfUrl(match?.training_pdf_url || null);
      } catch {
        // silent — the program preview is a convenience, not required
      }
    };
    fetchProgram();
    return () => {
      cancelled = true;
    };
  }, [weekStartDate]);

  // --- Load plan into editor when current plan changes ---
  useEffect(() => {
    // Only the week's status changed: the new text that is not saved stays on the screen.
    if (currentPlan && textOnlyRef.current === currentPlan.id && saves.holds(currentPlan.id)) return;
    if (currentPlan) {
      // An earlier save of the plan on the screen came back: what was edited since stays on the screen.
      if (currentPlan.id === savedPlanId && saves.holds(currentPlan.id)) { setEditMode(false); return; }
      saves.loaded(currentPlan.id);
      setChanged(null);
      const { grouped, one } = openStoredWeek(currentPlan.parsed_workouts as ParsedWeeklyPlan | GroupedWeeklyPlans);
      setGroupedPlans(grouped);
      setParsedPlan(one);
      setSavedPlanId(currentPlan.id);
      setLastSavedAt(new Date(currentPlan.created_at));
      keepTextOnly(null);
      setShowCreate(false);
      setEditMode(false);
    } else {
      setGroupedPlans(null);
      setParsedPlan(null);
      setSavedPlanId(null);
      setLastSavedAt(null);
      keepTextOnly(null);
      setEditMode(false);
    }
    // savedPlanId is read, not followed: only a plan that arrives is loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPlan, saves]);

  /** The stored week in place of the one on the screen. `still`: asked again when it has arrived. */
  const readAgain = async (still: () => boolean, always = false): Promise<boolean> => {
    const seen = sender.marks();
    const res = await fetch(`/api/plans?coach_id=${HARDCODED_COACH_ID}&week_start_date=${weekStartDate}`, { headers: await bearerHeaders(false) }).catch(() => null);
    const plans = (res?.ok ? (await res.json().catch(() => null))?.plans : null) as SavedPlanSummary[] | null;
    if (!plans || !still() || sender.marks() !== seen) return false;
    if (!always && plans.length === weekPlans.length && plans.every((p) => sender.isSeen(p) && weekPlans.some((w) => w.id === p.id && w.status === p.status))) return true;
    sender.saw(plans);
    setWeekPlans(plans);
    return true;
  };

  /** "Load it": what was edited here goes, because the coach asked for it. */
  const loadTheirs = async () => {
    const planId = savedPlanId;
    if (!planId) return;
    await saves.idle();
    saves.drop(planId);
    setError(null);
    // An edit confirmed while it is on its way keeps the screen, and with it the version the screen was made on.
    if (await readAgain(() => shown.current.week === weekStartDate && !saves.holds(planId), true)) setChanged(null);
    else if (!saves.holds(planId)) { if (groupedPlans) saves.hold(planId, groupedPlans); setError(t('errors.weekNotRead')); }
  };

  // Back on this page after a while: the week is read again, unless something here is not stored yet or is being typed.
  const shown = useRef({ week: weekStartDate, quiet: (): boolean => false, readAgain });
  shown.current = {
    week: weekStartDate,
    readAgain,
    quiet: () => !loadingPlans && !editMode && !showCreate && !parsing && !saving && !clipboardLoading && !showClipboardReview && !clipboardEditing && !showPush && !pushing
      && !confirmDelete && !deleting && !(savedPlanId && saves.holds(savedPlanId))
      && !document.activeElement?.matches('input, textarea, [contenteditable="true"]'),
  };
  useEffect(() => {
    let asking = false;
    const back = async () => {
      const { week, quiet, readAgain: read } = shown.current;
      if (asking || document.visibilityState !== 'visible' || !quiet()) return;
      asking = true;
      await read(() => shown.current.week === week && shown.current.quiet()).catch(() => false);
      asking = false;
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => { document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); };
  }, []);

  // When each date of this plan was last confirmed on Garmin, for the re-send
  // warning (lib/plans/resend-warning). Read each time the sheet opens.
  const [sentDays, setSentDays] = useState<Record<string, SentDay>>({});
  useEffect(() => {
    if (!showPush || !savedPlanId) return;
    let live = true;
    (async () => {
      try {
        const res = await fetch(`/api/plans/${savedPlanId}/sent-days`, { headers: await bearerHeaders(false) });
        const d = res.ok ? await res.json() : null;
        if (live && d?.days) setSentDays(d.days);
      } catch { /* no warning is the quiet default */ }
    })();
    return () => { live = false; };
  }, [showPush, savedPlanId]);

  // --- Handlers ---

  // Shared by file-input, drag-drop, and clipboard paste — the three ways a
  // plan image/PDF can arrive.
  const acceptFile = useCallback((file: File) => {
    const wrong = planFileProblem(file);
    if (wrong) {
      reportPlanFile('planner', wrong, file);
      setError(tFile(wrong));
      return;
    }
    setError(null);
    setImageFile(file);
    if (planFileType(file) === 'application/pdf') {
      setImagePreview('pdf');
    } else {
      const reader = new FileReader();
      reader.onload = () => setImagePreview(reader.result as string);
      reader.readAsDataURL(file);
    }
  }, [tFile]);

  const handleImageUpload = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = ''; // the same file can be chosen again
      if (!file) return;
      acceptFile(file);
    },
    [acceptFile]
  );

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) acceptFile(file);
  }, [acceptFile]);

  // The textarea's own placeholder says "Paste your plan" — a screenshot
  // pasted from the clipboard (the single most common way a coach's plan
  // photo reaches this screen) has no text representation, so without this
  // handler it silently does nothing: no text appears, imageFile stays null,
  // hasInput stays false, and the parse button just never enables. Runs only
  // when the clipboard actually contains an image/PDF file — a normal text
  // paste still falls through to the textarea's default behavior.
  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/') || item.type === 'application/pdf') {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          acceptFile(file);
        }
        return;
      }
    }
  }, [acceptFile]);

  const removeFile = useCallback(() => {
    setImageFile(null);
    setImagePreview(null);
    const input = document.getElementById('file-upload-input') as HTMLInputElement | null;
    if (input) input.value = '';
  }, []);

  // Guards against the parse request hanging forever client-side (observed in
  // production: the Claude call stalled past Vercel's own function timeout and
  // the fetch() promise never settled, leaving the "parsing" screen up with no
  // way out short of reloading).
  //
  // Must sit INSIDE the server's own 300s ceiling (maxDuration on both parse
  // routes), not across it. At the old 150s a dense Hebrew plan that genuinely
  // needed ~160s was killed here and reported as a timeout while the function
  // ran to completion on the server — the club paid for the full Opus vision
  // call, the parsed week was thrown away, and retrying spent it a second time.
  // 280s leaves the server room to answer first, so a real timeout now means
  // the server actually gave up.
  const PARSE_TIMEOUT_MS = 280_000;
  const parseAbortRef = useRef<AbortController | null>(null);
  const manualCancelRef = useRef(false);
  // The last send's answer: the week was taken back while it ran.
  const takenBackRef = useRef(false);
  // Distinguishes the two network calls behind the "Parsing your plan..."
  // screen: the AI parse itself, then saving the result. Without this the
  // screen shows the same static text through both — a slow save (confirmed
  // in production logs: 56s from parse-workout 200 to plans 201) looks
  // identical to a hung request.
  const [savingAfterParse, setSavingAfterParse] = useState(false);

  // The parse is a 60–180s Opus vision run sitting behind a purely
  // indeterminate spinner. With no moving number on screen there is nothing to
  // distinguish a working parse from a wedged one, which is exactly how this
  // screen gets reported: "it just loads, I'm not sure it's reading anything."
  const [parseElapsed, setParseElapsed] = useState(0);
  useEffect(() => {
    if (!parsing) {
      setParseElapsed(0);
      return;
    }
    const startedAt = Date.now();
    const id = setInterval(() => setParseElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(id);
  }, [parsing]);

  const cancelParsing = useCallback(() => {
    manualCancelRef.current = true;
    parseAbortRef.current?.abort();
    setParsing(false);
    setSavingAfterParse(false);
    setError(null);
  }, []);

  /** The week is the club staff's to write (lib/plans/write-gate): the server's own sentence, or null for any other answer. */
  const notOurs = async (res: Response): Promise<string | null> => {
    const said = res.status === 403 ? await res.json().catch(() => null) as { code?: string; error?: string } | null : null;
    return said?.code === 'club_plan_role' ? said.error ?? null : null;
  };

  /** What the coach is told, always with a way on. An error of the code itself is in English: it is reported, not shown. */
  const whyNotRead = (err: unknown, file: File | null, read: boolean): string => {
    if (err instanceof Error && !(err instanceof PlanFileError) && err.name === 'Error') return err.message; // our own sentence
    if (read && !(err instanceof PlanFileError)) { // it broke on the way to the store
      reportClientFetchError('/api/plans', err instanceof DOMException && err.name === 'AbortError' ? 'timeout' : 0);
      return t('errors.failedToSaveDraft');
    }
    const why = err instanceof PlanFileError ? err.why : err instanceof DOMException && err.name === 'AbortError' ? 'slow' : 'failed';
    reportPlanFile('planner', why, file, err instanceof PlanFileError ? err.status : undefined);
    return why === 'noProgram' ? t('errors.noProgramFile', { week: weekLabel }) : tFile(why);
  };

  /** This page saw no plan, and somebody sent one meanwhile: nothing was saved. Show theirs and say so. */
  const stopIfSent = async (res: Response) => {
    if (res.status !== 409) return;
    const body = await res.json().catch(() => null);
    if (body?.code === 'week_timed') throw new Error(t('errors.weekTimed'));
    if (body?.code !== 'week_sent') return;
    if (onScreen.current.week !== weekStartDate) throw new Error(t('errors.weekMoved', { week: weekLabel }));
    sender.saw([body.plan]);
    setWeekPlans([body.plan]);
    throw new Error(t('errors.weekSentMeanwhile'));
  };

  /** A week read from a text or a file starts with the marks its workouts call for. Read again, a workout that is still there keeps the coach's. */
  const withMarks = async (plan: ParsedWeeklyPlan): Promise<ParsedWeeklyPlan> => {
    if (!Array.isArray(plan.workouts) || (await loadFeatures()).important_workout_mark !== true) return plan;
    const before = shownWeek.current.week === weekStartDate ? shownWeek.current.workouts : parsedPlan?.workouts;
    return { ...plan, workouts: withPresetMarks(plan.workouts, teamDaysNow.current, before) };
  };

  /** `yes`: the coach was asked about this draft and said to replace it; `read` = what was already read for it. */
  const parsePlan = async (yes?: { id: string; read?: ParsedWeeklyPlan }) => {
    setError(null);
    setParsing(true);
    setSavingAfterParse(false);

    const controller = new AbortController();
    parseAbortRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), PARSE_TIMEOUT_MS);
    let read = false;

    // Another week is on the screen by now: this one is saved, and not drawn there.
    const here = () => onScreen.current.week === weekStartDate;
    /** True = somebody's draft is there that the coach was not asked about: it is shown, and the question is open. */
    const mustAsk = (found: SavedPlanSummary | null, read?: ParsedWeeklyPlan) => {
      if (!found || found.id === yes?.id) return false;
      showTheirs(found);
      if (found.status !== 'draft') throw new Error(t('errors.weekSentMeanwhile'));
      setPasteWaits({ go: () => void parsePlan({ id: found.id, read }) });
      return true;
    };

    try {
      if (!yes) {
        const found = await planNow(controller.signal);
        if (!here()) return; // nothing was read yet: the text and the file are still in the form
        if (found === undefined) throw new Error(t('errors.importWeekNotRead'));
        if (mustAsk(found)) return;
      }
      const body: Record<string, string> = { week_start_date: weekStartDate };

      if (imageFile) Object.assign(body, await planFileBody(imageFile));

      if (inputText.trim()) {
        body.text = inputText;
      }

      const wasRead = yes?.read ?? await askPlanReader('/api/parse-workout', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const data: ParsedWeeklyPlan = await withMarks(wasRead);
      const grouped = splitIntoGroups(data);
      read = true;
      const found = await planNow(controller.signal);
      if (!here() && (found === undefined || (found && found.id !== yes?.id))) throw new Error(t('errors.weekMoved', { week: weekLabel }));
      if (found === undefined) throw new Error(t('errors.importWeekNotRead'));
      if (mustAsk(found, wasRead)) return;
      if (here()) { setParsedPlan(openStoredWeek(data).one); setGroupedPlans(grouped); }
      const heldId = yes?.id ?? savedPlanId;
      const stored = heldId ? saves.hold(heldId, grouped) : null;

      // Save immediately
      setSavingAfterParse(true);
      const saveRes = await sender.first({
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({
          coach_id: HARDCODED_COACH_ID,
          week_start_date: weekStartDate,
          original_input: inputText || (imageFile ? `[Image: ${imageFile.name}]` : ''),
          parsed_workouts: grouped,
          status: 'draft',
          ifWeekExists: 'refuseSent',
        }),
        signal: controller.signal,
      });
      await stopIfSent(saveRes);

      if (saveRes.ok) {
        const saveData = await saveRes.json();
        sender.saw([saveData.plan]);
        if (saveData.timedCancelled) cancelledTimed(saveData.plan.id);
        stored?.();
        if (here()) { setSavedPlanId(saveData.plan.id); setLastSavedAt(new Date()); }
        // Filter by id first, same as the import path below. POST /api/plans is
        // check-then-update, so re-saving a week returns the id already in `prev`
        // — and now that this list holds only the displayed week, a duplicate row
        // is one `currentPlan` could pick either way.
        if (here()) setWeekPlans((prev) => [saveData.plan, ...prev.filter((p) => p.id !== saveData.plan.id)]);
        // The uploaded PDF becomes the week's training PDF, so members can open it too
        // — unless the week already has one (lib/plans/week-pdf.ts).
        if (isPdf(imageFile) && !programPdfUrl) {
          const url = await storeWeekTrainingPdf(imageFile, weekStartDate);
          if (url && here()) setProgramPdfUrl(url);
        }
      } else throw new Error((await notOurs(saveRes)) ?? (here() ? t('errors.failedToSaveDraft') : t('errors.weekMoved', { week: weekLabel }))); // the form stays open, with the text and the file

      setShowCreate(false);
      setInputText('');
      setImageFile(null);
      setImagePreview(null);
    } catch (err: unknown) {
      const wasManualCancel = manualCancelRef.current;
      manualCancelRef.current = false;
      if (!wasManualCancel) {
        setError(whyNotRead(err, imageFile, read));
      }
    } finally {
      clearTimeout(timeoutId);
      setParsing(false);
      setSavingAfterParse(false);
    }
  };

  // Pull this week's uploaded training PDF from the Program page, parse it, and
  // save it as the planner's plan for the week. Confirms before overwriting an
  // existing plan so manual edits/pushes aren't silently lost.
  const syncFromProgram = (quiet = false) => {
    readWaits.current = null;
    if (currentPlan) {
      setConfirmSyncFromProgram(true);
      return;
    }
    void doSyncFromProgram(quiet);
  };

  /** What was read for a week that turned out to have a plan: it waits for the coach's answer, and is not read twice. */
  const readWaits = useRef<{ week: string; read: ParsedWeeklyPlan & { dateRange?: string | null } } | null>(null);

  /** The plan this week has right now, whatever the page shows: null = none, undefined = not read. Throws when the run was stopped. */
  const planNow = async (signal: AbortSignal): Promise<SavedPlanSummary | null | undefined> => {
    const res = await fetch(`/api/plans?coach_id=${HARDCODED_COACH_ID}&week_start_date=${weekStartDate}`, { headers: await bearerHeaders(false), signal }).catch(() => null);
    const plans = (res?.ok ? (await res.json().catch(() => null))?.plans : null) as SavedPlanSummary[] | null;
    signal.throwIfAborted();
    if (!Array.isArray(plans)) return undefined;
    return plans.find((p) => p.week_start_date === weekStartDate) ?? null;
  };

  /** Somebody's plan that this page did not know of. */
  const showTheirs = (found: SavedPlanSummary) => {
    sender.saw([found]);
    setWeekPlans([found]);
    setShowCreate(false);
  };

  /** It is shown, and the coach is asked before it is replaced. */
  const askOver = (found: SavedPlanSummary) => {
    showTheirs(found);
    setConfirmSyncFromProgram(true);
  };

  /** `quiet`: nobody is told that a plan was uploaded. */
  const doSyncFromProgram = async (quiet = false) => {
    setError(null);
    setParsing(true);

    // This path runs the same Opus vision parse as parsePlan and shows the same
    // spinner, so it needs the same abort plumbing. Without registering
    // parseAbortRef the Cancel button only *hid* the spinner: the request kept
    // running and still wrote the plan, and manualCancelRef was left true —
    // which then swallowed the error of the NEXT parse that failed, so the
    // screen simply returned to the form saying nothing at all.
    const controller = new AbortController();
    parseAbortRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), PARSE_TIMEOUT_MS);
    let read = false;

    try {
      const waits = readWaits.current?.week === weekStartDate ? readWaits.current.read : null;
      readWaits.current = null;
      if (!currentPlan && !waits) {
        const found = await planNow(controller.signal);
        if (onScreen.current.week !== weekStartDate) return;
        if (found === undefined) throw new Error(t('errors.importWeekNotRead'));
        if (found) { askOver(found); return; }
      }
      const wasRead: ParsedWeeklyPlan & { dateRange?: string | null } = waits ?? await askPlanReader('/api/plans/sync-from-program', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ week_start_date: weekStartDate }),
        signal: controller.signal,
      });

      const data: ParsedWeeklyPlan = await withMarks(wasRead);
      const grouped = splitIntoGroups(data);
      read = true;
      // Asked again after each wait: the read takes minutes, and the page works meanwhile.
      const here = () => onScreen.current.week === weekStartDate;
      if (currentPlan && !here()) throw new Error(t('errors.weekMoved', { week: weekLabel }));
      if (!currentPlan) {
        // The reading took minutes. A plan that was saved meanwhile is not replaced before the coach was asked.
        const found = await planNow(controller.signal);
        if (found !== null && !here()) throw new Error(t('errors.weekMoved', { week: weekLabel }));
        if (found === undefined) throw new Error(t('errors.importWeekNotRead'));
        if (found) {
          readWaits.current = { week: weekStartDate, read: wasRead };
          askOver(found);
          return;
        }
      }
      if (here()) { setParsedPlan(openStoredWeek(data).one); setGroupedPlans(grouped); }
      const plan = here() ? onScreen.current.plan : null;
      // Its runners have this week, or are getting it now: nothing is written until the coach saves or publishes.
      const sent = () => !!plan && onScreen.current.plan?.id === plan.id && (onScreen.current.plan.status !== 'draft' || onScreen.current.sending);
      const onlyHere = (planId: string) => { keepTextOnly(planId); saves.hold(planId, grouped); };

      // If a plan already exists, replace it in place; otherwise create a new one.
      if (plan && sent()) onlyHere(plan.id);
      else if (plan) {
        const planId = plan.id;
        const stored = saves.hold(planId, grouped);
        await saves.idle();
        if (sent()) { onlyHere(planId); return; }
        // The coach was asked, and said to replace the draft whatever it holds; published meanwhile is refused.
        const { res: putRes, stopped } = await sender.send({
          method: 'PUT',
          headers: await bearerHeaders(),
          body: JSON.stringify({ plan_id: planId, parsed_workouts: grouped, onlyWhileDraft: true }),
          signal: controller.signal,
        }, { replace: true });
        if (putRes.ok) {
          stored();
          setChanged(null);
          if (here()) setLastSavedAt(new Date());
          setWeekPlans((prev) =>
            prev.map((p) => (p.id === planId ? { ...p, parsed_workouts: grouped } : p))
          );
        } else if (stopped) {
          // Written by somebody else while this save waited: theirs stays, and the new text stays on the screen, not saved.
          if (!here()) throw new Error(t('errors.weekMoved', { week: weekLabel }));
          if (stopped.why === 'timed') { keepTextOnly(planId, 'timed'); saves.hold(planId, grouped); }
          setError(whyStopped(stopped));
        } else {
          const said = await putRes.json().catch(() => null);
          if (said?.code !== 'week_sent') setError(t('errors.failedToSaveDraft'));
          // Published meanwhile from somewhere else: the new text stays here only, over the week as it is now.
          else if (here()) { onlyHere(planId); sender.saw([said.plan]); setWeekPlans([said.plan]); }
          else throw new Error(t('errors.weekMoved', { week: weekLabel }));
        }
      } else {
        const saveRes = await sender.first({
          method: 'POST',
          headers: await bearerHeaders(),
          body: JSON.stringify({
            coach_id: HARDCODED_COACH_ID,
            week_start_date: weekStartDate,
            original_input: `Synced from program (${wasRead.dateRange || weekLabel})`,
            parsed_workouts: grouped,
            status: 'draft',
            ifWeekExists: 'refuseSent',
            ...(quiet ? { quiet: true } : {}),
          }),
          signal: controller.signal,
        });
        await stopIfSent(saveRes);
        if (saveRes.ok) {
          const saveData = await saveRes.json();
          sender.saw([saveData.plan]);
          if (saveData.timedCancelled) cancelledTimed(saveData.plan.id);
          if (here()) { setSavedPlanId(saveData.plan.id); setLastSavedAt(new Date()); }
          if (here()) setWeekPlans((prev) => [saveData.plan, ...prev.filter((p) => p.id !== saveData.plan.id)]);
        } else setError((await notOurs(saveRes)) ?? t('errors.failedToSaveDraft'));
      }

      setShowCreate(false);
    } catch (err: unknown) {
      // Same contract as parsePlan: a deliberate Cancel is not an error to
      // report, and the flag has to be cleared here too or it leaks into the
      // next run's error handling.
      const wasManualCancel = manualCancelRef.current;
      manualCancelRef.current = false;
      if (!wasManualCancel) {
        setError(whyNotRead(err, null, read));
      }
    } finally {
      clearTimeout(timeoutId);
      setParsing(false);
    }
  };

  // Main unified editor — one workout list where a step's own pace is Group
  // ❶ and (Group ❷)/((Group ❸)) only appear where they actually differ.
  // groupedPlans is re-derived from this immediately after every edit so
  // saving/pushing/Clipboard Studio (all still genuinely per-group) keep
  // working against correct, current data.
  // An edit confirmed in the workout editor is written to the plan right away.
  // It used to live only in this screen's state until "save draft" or publish, so
  // leaving the app after editing a session threw the edit away. Only the workouts
  // are sent — never a status — so a published week stays published. Saves run one
  // after another, so a slow earlier save can't land after (and undo) a later one.
  const persistPlan = (next: GroupedWeeklyPlans) => {
    if (!savedPlanId) return;
    const planId = savedPlanId;
    if (textOnlyRef.current === planId) { saves.hold(planId, next); return; }
    saves.run(planId, next, async () => {
      try {
        const res = await sendWeek({
          method: 'PUT',
          headers: await bearerHeaders(),
          body: JSON.stringify({ plan_id: planId, parsed_workouts: next }),
        }, 'auto');
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || t('errors.failedToSaveDraft'));
        }
        setLastSavedAt(new Date());
        // An edit made before the new text was read: stored, and the new text stays on the screen.
        if (textOnlyRef.current === planId) return true;
        setWeekPlans((prev) => prev.map((p) => (p.id === planId ? { ...p, parsed_workouts: next } : p)));
        return true;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : t('errors.failedToSaveDraft'));
        return false;
      }
    });
  };

  /** Returns why the edit was refused (nothing is saved, the editor stays open with it), or nothing. */
  const handleWorkoutsChange = (workouts: ParsedWorkout[], edited?: EditedSession): string | undefined => {
    if (!parsedPlan || !groupedPlans) return undefined;
    const updatedUnified = { ...parsedPlan, workouts };
    let nextGrouped: GroupedWeeklyPlans;
    try {
      nextGrouped = applyUnifiedEditsToGroups(groupedPlans, updatedUnified, parsedPlan, edited);
    } catch (err) {
      if (!(err instanceof PackStepsDiffer)) throw err;
      return t('errors.packStepsDiffer', { packs: err.packs.length === 1 ? String(err.packs[0]) : 'both' });
    }
    setError(null);
    setParsedPlan(updatedUnified);
    setGroupedPlans(nextGrouped);
    persistPlan(nextGrouped);
    return undefined;
  };

  const handleWorkoutChange = (index: number, workout: ParsedWorkout, origins?: StepOrigin[]): string | undefined => {
    if (!parsedPlan) return undefined;
    const next = markOn ? keepMark(parsedPlan.workouts, index, workout, teamDays) : workout;
    return handleWorkoutsChange(putWorkout(parsedPlan.workouts, index, next), { index, origins });
  };

  // Clipboard Studio edits ONE group's already-split, publish-ready steps
  // directly (cosmetic tweaks for that group's own image/text) — deliberately
  // NOT routed through the unified editor above, since a single-group tweak
  // here isn't "this group's pace differs from the others," it's "this
  // group's clipboard rendering needs a fix."
  const handleClipboardWorkoutChange = (workoutIndex: number, workout: ParsedWorkout) => {
    if (!groupedPlans) return;
    const groupKey = `group${activeGroup}` as keyof GroupedWeeklyPlans;
    const newWorkouts = [...groupedPlans[groupKey].workouts];
    const at = packSession(groupedPlans, activeGroup, workoutIndex);
    if (at < 0) return;
    newWorkouts[at] = workout;
    const nextGrouped = { ...groupedPlans, [groupKey]: { ...groupedPlans[groupKey], workouts: newWorkouts } };
    setGroupedPlans(nextGrouped);
    setParsedPlan(mergeGroupsToUnified(nextGrouped)); // the next edit starts from what is stored now
    persistPlan(nextGrouped);
  };

  /**
   * Undo the import's auto-fixes on one session, in all three groups at once.
   *
   * Applied to the client's plan rather than the server's: `publishClipboards`
   * PUTs this state before it renders anything, so the undo reaches the boards —
   * and `undoAutoFixes` leaves an empty `autoFixes` behind, which is what stops
   * normalization (it runs on read too) from putting the fix straight back.
   */
  const undoAutoFixesForSession = (workoutIndex: number) => {
    if (!groupedPlans) return;
    const next = { ...groupedPlans };
    for (const group of [1, 2, 3] as const) {
      const key = `group${group}` as keyof GroupedWeeklyPlans;
      const workouts = [...groupedPlans[key].workouts];
      const at = packSession(groupedPlans, group, workoutIndex);
      if (at < 0) continue;
      workouts[at] = undoAutoFixes(workouts[at]);
      next[key] = { ...groupedPlans[key], workouts };
    }
    setGroupedPlans(next);
    setParsedPlan(mergeGroupsToUnified(next));
    persistPlan(next);
  };

  const loadClipboardPreview = useCallback(async (workout: ParsedWorkout) => {
    if (!savedPlanId) return;
    setClipboardLoading(true);
    try {
      const res = await fetch(`/api/plans/${savedPlanId}/clipboards`, {
        method: 'POST',
        headers: await bearerHeaders(),
        // `group` only prices the board's derived distance off this group's own
        // week — the same band the publish path uses, so the preview promises
        // the number the athlete will get.
        body: JSON.stringify({ action: 'preview', workout, group: activeGroup }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || t('errors.failedToRenderClipboard'));
      setClipboardPreview(body.previewDataUrl || null);
      setClipboardText(body.clipboardText || '');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.failedToRenderClipboard'));
    } finally {
      setClipboardLoading(false);
    }
  }, [savedPlanId, activeGroup, t]);

  useEffect(() => {
    if (!showClipboardReview || !groupedPlans) return;
    const safeIndex = Math.min(clipboardWorkoutIndex, Math.max(0, groupedPlans.group1.workouts.length - 1));
    if (safeIndex !== clipboardWorkoutIndex) {
      setClipboardWorkoutIndex(safeIndex);
      return;
    }
    const workout = groupedPlans[`group${activeGroup}`].workouts[packSession(groupedPlans, activeGroup, safeIndex)];
    if (workout) { void loadClipboardPreview(workout); return; }
    setClipboardPreview(null); // this pack doesn't have the session: not another session's board
    setClipboardText('');
  }, [
    activeGroup,
    clipboardWorkoutIndex,
    groupedPlans,
    loadClipboardPreview,
    showClipboardReview,
  ]);

  const refineClipboard = async () => {
    if (!groupedPlans || !savedPlanId || !clipboardInstruction.trim()) return;
    setClipboardLoading(true);
    setError(null);
    try {
      const groupsToRefine = clipboardRefineScope === 'all'
        ? ([1, 2, 3] as const)
        : ([activeGroup] as const);
      const next = structuredClone(groupedPlans);
      const without: number[] = [];
      let activePreview: { previewDataUrl?: string; clipboardText?: string } | null = null;
      for (const group of groupsToRefine) {
        const at = packSession(groupedPlans, group, clipboardWorkoutIndex);
        if (at < 0) { without.push(group); continue; } // left alone, and named to the coach
        const workout = next[`group${group}`].workouts[at];
        const res = await fetch(`/api/plans/${savedPlanId}/clipboards`, {
          method: 'POST',
          headers: await bearerHeaders(),
          body: JSON.stringify({
            action: 'refine',
            workout,
            instruction: clipboardInstruction.trim(),
            group,
          }),
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || t('errors.couldNotRefineGroup', { group }));
        next[`group${group}`].workouts[at] = body.workout;
        if (group === activeGroup) activePreview = body;
      }
      saves.hold(savedPlanId, next);
      setGroupedPlans(next);
      setParsedPlan(mergeGroupsToUnified(next));
      if (without.length < groupsToRefine.length) setClipboardInstruction('');
      setRefineNote(without.length ? t('refineWithout', { packs: without.length > 1 ? 'both' : String(without[0]) }) : null);
      if (activePreview) {
        setClipboardPreview(activePreview.previewDataUrl || null);
        setClipboardText(activePreview.clipboardText || '');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.couldNotRefineClipboard'));
    } finally {
      setClipboardLoading(false);
    }
  };

  const openSend = () => { setError(null); setPublishedOnly(null); setShowClipboardReview(false); setRecipients(NOBODY); setAskingSend(false); setShowPush(true); };
  const openReview = () => { setPublishedOnly(null); setClipboardWorkoutIndex(0); setAlsoWatches(false); setShowClipboardReview(true); };

  const publishClipboards = async () => {
    if (!groupedPlans || !savedPlanId) return;
    setPublishedOnly(null);
    setClipboardLoading(true);
    setClipboardPublishing(true);
    setError(null);
    const textStored = textOnlyRef.current === savedPlanId ? saves.saving(savedPlanId) : null;
    try {
      await saves.idle();
      const stored = saves.saving(savedPlanId);
      const saveRes = await sendWeek({
        method: 'PUT',
        headers: await bearerHeaders(),
        body: JSON.stringify({
          plan_id: savedPlanId,
          parsed_workouts: groupedPlans,
          // No status: a publish that fails after this save must leave a published week published.
        }),
      }, 'publish');
      if (!saveRes.ok) {
        // Refused: the server says why, and what to do. A fault of its own has nothing to say to a coach.
        const said = saveRes.status < 500 ? await saveRes.json().catch(() => null) as { error?: string } | null : null;
        throw new Error(said?.error || t('errors.couldNotSaveReviewed'));
      }
      (textStored ?? stored)();
      // An edit made while it was being saved is not stored yet: it stays on the screen, and so does the line.
      if (textStored && textOnlyRef.current === savedPlanId && !saves.holds(savedPlanId)) keepTextOnly(null);

      const res = await fetch(`/api/plans/${savedPlanId}/clipboards`, {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ action: 'publish' }),
      });
      const body = await res.json();
      if (res.status === 409 && body.code === 'week_changed') throw new Error(t('errors.boardsWeekChanged'));
      if (res.status === 409 && body.code === 'week_busy') throw new Error(t('errors.weekBusy'));
      if (!res.ok) throw new Error(body.error || t('errors.clipboardPublishingFailed'));
      const published = body.plan.parsed_workouts as GroupedWeeklyPlans;
      // Not over a newer text on the screen, nor over another week.
      if (textOnlyRef.current !== savedPlanId && onScreen.current.week === weekStartDate) {
        setGroupedPlans(published);
        setParsedPlan(mergeGroupsToUnified(published));
      }
      setWeekPlans((prev) =>
        prev.map((plan) =>
          plan.id === savedPlanId
            ? { ...plan, parsed_workouts: published, status: 'pushed' }
            : plan,
        ),
      );
      setLastSavedAt(new Date());
      // The sheet used to close itself here, which meant the coach never saw the
      // result of what they had just pressed. It stays open: the board dots are
      // recomputed from the plan the server returned, so twenty-seven of them
      // turning green IS the confirmation.
      // "וגם לשעונים" (2026-10-20): straight on to every runner's Garmin, the whole
      // week, with the plan just published — through the same send as the push
      // sheet, whose tracking ("בשעונים 14/16") opens to show it happening.
      const withWatch = alsoWatches ? activeAthletes.filter((a) => a.hasGarmin) : [];
      if (withWatch.length) {
        setShowClipboardReview(false);
        setTrackOpen(true);
        setShowPush(true);
        void runPush(withWatch, true, published);
      } else {
        setPublishedOnly(savedPlanId);
        void watch.mutate();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.clipboardPublishingFailed'));
    } finally {
      setClipboardLoading(false);
      setClipboardPublishing(false);
    }
  };

  const loadMatchReview = useCallback(async () => {
    if (!savedPlanId) return;
    setMatchReviewLoading(true);
    try {
      const res = await fetch(`/api/plans/${savedPlanId}/matches`, {
        headers: await bearerHeaders(false),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || t('errors.couldNotLoadMatches'));
      setMatchReview(body as MatchReviewData);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.couldNotLoadMatches'));
    } finally {
      setMatchReviewLoading(false);
    }
  }, [savedPlanId, t]);

  useEffect(() => {
    if (showMatchReview) void loadMatchReview();
  }, [loadMatchReview, showMatchReview]);

  const setManualMatch = async (activityId: string, workoutKey: string | null) => {
    if (!savedPlanId) return;
    setMatchReviewLoading(true);
    try {
      const res = await fetch(`/api/plans/${savedPlanId}/matches`, {
        method: 'PUT',
        headers: await bearerHeaders(),
        body: JSON.stringify({ activityId, workoutKey }),
      });
      const body = await res.json();
      // 503 = activity_plan_matches (migration 054) isn't applied. Retrying can't
      // help, so say so once in the panel instead of raising a failure toast the
      // coach would keep hitting.
      if (res.status === 503) {
        setMatchReview(prev => (prev ? { ...prev, matchesAvailable: false } : prev));
        setMatchReviewLoading(false);
        return;
      }
      if (!res.ok) throw new Error(body.error || t('errors.couldNotUpdateMatch'));
      await loadMatchReview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.couldNotUpdateMatch'));
      setMatchReviewLoading(false);
    }
  };

  const saveDraft = async () => {
    if (!groupedPlans || !savedPlanId) return;
    setSaving(true);
    setError(null);
    const textStored = textOnlyRef.current === savedPlanId ? saves.saving(savedPlanId) : null;
    try {
      await saves.idle();
      const stored = saves.saving(savedPlanId);
      const res = await sendWeek({
        method: 'PUT',
        headers: await bearerHeaders(),
        body: JSON.stringify({
          plan_id: savedPlanId,
          parsed_workouts: groupedPlans,
          // No status, so the stored one stays: 'draft' here took a published week off every runner's phone.
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || t('errors.failedToSaveDraft'));
      }
      (textStored ?? stored)();
      // An edit made while it was being saved is not stored yet: it stays on the screen, and so does the line.
      if (textStored && textOnlyRef.current === savedPlanId && !saves.holds(savedPlanId)) keepTextOnly(null);
      setLastSavedAt(new Date());
      setWeekPlans((prev) =>
        prev.map((p) => (p.id === savedPlanId ? { ...p, parsed_workouts: groupedPlans } : p))
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.failedToSaveDraft'));
    } finally {
      setSaving(false);
    }
  };

  const deletePlan = async () => {
    if (!savedPlanId) return;
    setDeleting(true);
    try {
      const res = await fetch('/api/plans', {
        method: 'DELETE',
        headers: await bearerHeaders(),
        body: JSON.stringify({ plan_id: savedPlanId }),
      });
      if (!res.ok) {
        const { code, error: why } = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
        if (code === 'club_plan_role' && why) throw new Error(why);
        throw new Error(t(code === 'week-sent' ? 'errors.weekSent' : code === 'week-sent-unread' ? 'errors.weekSentUnread' : 'errors.failedToDeletePlan'));
      }
      setWeekPlans((prev) => prev.filter((p) => p.id !== savedPlanId));
      setSavedPlanId(null);
      setGroupedPlans(null);
      setParsedPlan(null);
      setConfirmDelete(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.failedToDeletePlan'));
    } finally {
      setDeleting(false);
    }
  };

  /**
   * Send the current selection to exactly these athletes.
   *
   * Batched by PACE GROUP, because the three group variants differ in paces and
   * an athlete must get their own. Anybody with a custom week (dayMaps) is peeled
   * out and sent on their own instead: the batch is one payload for many people,
   * and their payload is a different week.
   *
   * Shared with the retry, which used to build its own request from
   * `groupedPlans.group1` for every failed athlete regardless of their group — so
   * a group-3 athlete whose first delivery failed was retried with group-1 paces.
   */
  const pushToAthletes = async (athletes: Athlete[], daysOverride?: number[] | null, plansOverride?: GroupedWeeklyPlans, again = false): Promise<PushResultItem[]> => {
    if (!savedPlanId) return [];
    // Saved first: an edit still on its way is waited for, and one that was lost sends nothing.
    const stored = await saves.settled(savedPlanId);
    if (!stored.ok) throw new Error(t('errors.weekNotSaved'));
    // `plansOverride`: the plan the publish just returned — state set a moment ago is
    // not yet in this closure, and the watches must get what was published.
    const plans = plansOverride ?? stored.week ?? groupedPlans;
    if (!plans) return [];
    // Without the packs everybody would get pack 2's workouts and paces.
    if (club.state !== 'read') throw new Error(t('errors.runnersNotRead'));
    // "לעדכן בשעונים" sends only the changed days; every other send, the picker's.
    const days = daysOverride !== undefined ? daysOverride : pushDays;
    // ONLY pace groups 1–3 receive the club week (Ofer, 2026-12-01). No `group2` default
    // any more: an academy-only trainee or an unplaced member is left out here, and the
    // send route drops them too (api/garmin/push-workouts) — same resolver, one rule.
    const paceOf = (a: Athlete) => clubPaceGroupOf(groups, a.group_id);
    const inPack = athletes.filter((a) => paceOf(a) !== null);
    const planFor = (a: Athlete) => plans[paceOf(a) as keyof GroupedWeeklyPlans];

    const results: PushResultItem[] = [];
    const jobs: { workouts: ParsedWorkout[]; athleteIds: string[] }[] = [];
    const send = async (workouts: ParsedWorkout[], athleteIds: string[], removedKeys: string[] = []) => {
      if ((workouts.length === 0 && removedKeys.length === 0) || athleteIds.length === 0) return;
      jobs.push({ workouts, athleteIds, ...(removedKeys.length ? { removedKeys } : {}) });
    };
    const post = async (body: Record<string, unknown>) => {
      const res = await fetch('/api/garmin/push-workouts', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ planId: savedPlanId, weekStartDate, notifyAthletes, notifyLines, ...body }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
        if (gotNoAnswer(res, err)) throw new Error(tDoubt('noAnswer'));
        if (err?.code === 'draft_not_sent') throw new Error(t('errors.draftNotSent')); // the server says it in Hebrew only
        throw new Error(err?.error || t('errors.failedToPushWorkouts'));
      }
      const data = await res.json().catch(() => null);
      if (gotNoAnswer(res, data)) throw new Error(tDoubt('noAnswer'));
      results.push(...(data.results || []));
      const said: PushResultItem[] = data.results || [];
      setWatchSaid((was) => [...was.filter((x) => !said.some((r) => r.athleteId === x.athleteId)), ...said]);
      takenBackRef.current = data.takenBack === true;
    };

    // Their own week, their own request — one athlete each.
    for (const a of inPack.filter((x) => hasCustomWeek(x.id))) {
      const sessions = selectedSessions(planFor(a).workouts, days) as ParsedWorkout[];
      // Sessions skipped for them (mapped to null) go as removedKeys, so the copy an
      // earlier club-week push put on their watch is taken off it.
      const map = dayMaps[a.id] || {};
      const removedKeys = sessions
        .filter((w, i) => map[sessionSlot(w, i)] === null && w.workoutKey)
        .map((w) => w.workoutKey as string);
      await send(remapForAthlete(sessions, dayMaps[a.id]), [a.id], removedKeys);
    }

    // Everyone else, grouped so one request carries a whole pace group.
    const batches: Record<string, string[]> = { group1: [], group2: [], group3: [] };
    for (const a of inPack.filter((x) => !hasCustomWeek(x.id))) {
      batches[paceOf(a) as string].push(a.id);
    }
    for (const [paceGroup, ids] of Object.entries(batches)) {
      if (ids.length === 0) continue;
      const plan = plans[paceGroup as keyof GroupedWeeklyPlans];
      await send(selectedSessions(plan.workouts, days) as ParsedWorkout[], ids);
    }

    // The whole week as ONE request, which the server finishes even if this phone
    // goes to sleep, and which writes the plan's status itself (feedback bb7fdd49,
    // #88). Every sender since 2026-10-16; the super user only before.
    if (jobs.length === 0) return results;
    try {
      // Again, to some of them: the others' lines stay in the week's record. Not while the week is a draft: `resend` never
      // publishes one (the route's newer_draft), and after a first send nobody got, this is that send.
      const isUp = weekPlans.some((p) => p.id === savedPlanId && (p.status === 'pushed' || p.status === 'partial'));
      await post({ batches: jobs, wholeWeek: days === null, ...(again && isUp ? { resend: true } : {}) });
    } catch (err) {
      // A dropped connection, not a refusal: the server carries on without us.
      if (err instanceof TypeError) throw new Error(t('errors.pushContinuesOnServer'));
      throw err;
    }

    return results;
  };

  /**
   * Send to these athletes and write the plan's status from the result — the one
   * copy, shared by the push sheet and by "publish and send to the watches".
   * `wholeWeek` is the picker's "all days"; a partial pick stays "partial".
   */
  const runPush = async (targetAthletes: Athlete[], wholeWeek: boolean, plansOverride?: GroupedWeeklyPlans) => {
    // No plan, no send — and never a status: an empty result would read as "pushed".
    if (!savedPlanId || !(plansOverride ?? groupedPlans)) return;
    setPushing(true);
    setError(null);
    setPushResults(null); setWatchSaid([]);

    try {
      if (targetAthletes.length === 0) {
        throw new Error(t('errors.noGarminSelected'));
      }

      // The fastest-group-first rule lives in lib/plans/pace-group.ts, because the
      // athlete's own one-tap push (POST /api/my-watch) has to reach the same
      // answer — a second copy that disagreed by one index would put the wrong
      // paces on somebody's watch. pushToAthletes applies it.
      const allResults = await pushToAthletes(targetAthletes, wholeWeek ? null : undefined, plansOverride);

      setPushResults(allResults);

      const allSuccess = allResults.every((r) => r.status === 'success');
      const anySuccess = allResults.some((r) => r.status === 'success');
      // A push of some DAYS is a partial week even when every request succeeded
      // (feedback 55ce8f11). On 19.09 only Sunday was sent to the whole club, the plan
      // said "pushed" ✓, and Monday to Saturday never reached a single watch, because
      // nothing on screen said there was anything left to send. A whole-week send is
      // the only one that may say "pushed"; any explicit day selection stays
      // "partial" until the whole week is sent — a false "partial" costs one look,
      // a false "pushed" cost a week of sessions.
      const newStatus = allSuccess && wholeWeek ? 'pushed' : anySuccess ? 'partial' : 'draft';

      // Nobody got it (an empty list is not "all of them"), or the week was taken back while it was
      // being sent: the week's status is not this send's to change. 'draft' here took a published week off every runner's phone.
      if (!allResults.length || newStatus === 'draft' || takenBackRef.current) return;

      const statusRes = await fetch('/api/plans', {
        method: 'PUT',
        headers: await bearerHeaders(),
        body: JSON.stringify({ plan_id: savedPlanId, status: newStatus }),
      });
      // A week sent from here for the first time cancels a timed one too.
      const said = await statusRes.json().catch(() => null) as { timedCancelled?: boolean } | null;
      if (statusRes.ok && said?.timedCancelled) cancelledTimed(savedPlanId);

      setWeekPlans((prev) =>
        prev.map((p) => (p.id === savedPlanId ? { ...p, status: newStatus as 'pushed' | 'partial' } : p))
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.pushFailed'));
    } finally {
      setPushing(false);
    }
  };

  const executePush = async () => {
    if (!groupedPlans || !savedPlanId) return;
    // The picker's choice — only people with a watch are in it.
    await runPush(activeAthletes.filter((a) => pickedIds.includes(a.id) && a.hasGarmin), pushDays === null);
  };

  const updateWatches = async () => {
    if (!watchChanges?.days.length || !groupedPlans || !savedPlanId) return;
    if (club.state !== 'read') { setError(t('errors.runnersNotRead')); return; }
    const stale = new Set(watchChanges.staleAthletes);
    const people = activeAthletes.filter((a) => stale.has(a.id) && a.hasGarmin);
    if (!people.length) { setError(t('errors.nobodyToUpdate')); return; }
    setPushing(true); setError(null); setPushResults(null); setWatchSaid([]); setTrackOpen(true); setShowPush(true);
    try {
      // Each runner only the days they were named for: another day may have been left out for them on purpose.
      const byDays = new Map<string, Athlete[]>();
      for (const a of people) {
        const theirs = [...new Set(watchChanges.days.filter((d) => d.stale.includes(a.id)).map((d) => d.dayOfWeek))].sort().join(',');
        byDays.set(theirs, [...(byDays.get(theirs) ?? []), a]);
      }
      const results: PushResultItem[] = [];
      let refused: { err: unknown } | null = null;
      for (const [theirs, who] of byDays) {
        // One set that is refused (a race keeps their day, say) does not stop the others; what it answered is shown at the end.
        try { results.push(...await pushToAthletes(who, theirs.split(',').map(Number), undefined, true)); } catch (err) { refused ??= { err }; }
        setPushResults([...results]);
      }
      if (refused) throw refused.err;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.pushFailed'));
    } finally {
      setPushing(false);
      void recheckChanges();
    }
  };

  const retryFailed = async () => {
    if (!pushResults || !groupedPlans || !savedPlanId) return;
    const failedIds = pushResults
      .filter((r) => r.status === 'failed')
      .map((r) => r.athleteId);

    if (failedIds.length === 0) return;

    setPushing(true);
    setError(null);

    try {
      // Through the same batching as the first attempt, which is the point: a
      // retry has to reproduce the delivery, not approximate it.
      const retryResults = await pushToAthletes(
        activeAthletes.filter((a) => failedIds.includes(a.id)), undefined, undefined, true
      );

      const merged = pushResults.map((prev) => {
        if (prev.status === 'success') return prev;
        const retried = retryResults.find((r) => r.athleteId === prev.athleteId);
        return retried || prev;
      });

      setPushResults(merged);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.retryFailedErr'));
    } finally {
      setPushing(false);
    }
  };

  // Again, for exactly these people — the tracking's "שוב" and "לשלוח שוב רק למי שלא קיבל".
  // Through pushToAthletes, so a retry reproduces the delivery (their pack, their custom week).
  const retryIds = async (ids: string[]) => {
    if (!ids.length || !groupedPlans || !savedPlanId || pushing) return;
    setPushing(true);
    setError(null);
    try {
      const people = activeAthletes.filter((a) => ids.includes(a.id));
      const now = weekPlans.find((p) => p.id === savedPlanId)?.status;
      const up = now === 'pushed' || now === 'partial';
      const neverSent = new Set((watch.data?.notSent ?? []).map((p) => p.athleteId));
      const got = (rs: PushResultItem[]) => rs.some((r) => r.status === 'success');
      if (up && pushDays !== null && people.some((a) => neverSent.has(a.id))) {
        // Whoever the week was never sent to gets all of it (the route leaves out the days that passed), whatever the picker
        // says. Two requests: one that holds picked days is recorded as "some days", for everybody in it.
        const tell = async (who: Athlete[], days: null | undefined) => {
          if (!who.length) return null;
          try {
            const rs = await pushToAthletes(who, days, undefined, true);
            return { ok: got(rs), why: got(rs) ? null : t('errors.reachedNobody') };
          } catch (err) { return { ok: false, why: err instanceof Error ? err.message : t('errors.retryFailedErr') }; }
        };
        const whole = await tell(people.filter((a) => neverSent.has(a.id)), null);
        const picked = await tell(people.filter((a) => !neverSent.has(a.id)), undefined);
        if (whole?.ok && picked?.why) setError(t('errors.onlyWholeWeek', { reason: picked.why }));
        else if (picked?.ok && whole?.why) setError(t('errors.onlyPickedDays', { reason: whole.why }));
        else setError([...new Set([whole?.why, picked?.why].filter(Boolean))].join(' · ') || null);
        return;
      }
      const sentNow = await pushToAthletes(people, undefined, undefined, true);
      if (!sentNow.length) setError(t('errors.reachedNobody'));
      // The first send that reached somebody: from now the week is up, and the next "again" keeps the others' lines.
      if (!up && got(sentNow) && !takenBackRef.current) {
        const status = pushDays === null && sentNow.every((r) => r.status === 'success') ? 'pushed' as const : 'partial' as const;
        setWeekPlans((prev) => prev.map((p) => (p.id === savedPlanId ? { ...p, status } : p)));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('errors.retryFailedErr'));
    } finally {
      setPushing(false);
      void watch.mutate();
    }
  };

  // Sessions, not training days. Counting distinct days made a 9-session week
  // (Tuesday and Saturday are two-a-days) read as "7 workouts" — and it is also
  // the number Garmin will receive, which is per session.
  const workoutCount = parsedPlan ? parsedPlan.workouts.length : 0;

  // The one workout list every count on the push sheet is measured against. The
  // group plans win when they exist because that is what executePush actually
  // sends; they share the base plan's day structure, differing only in paces.
  const pushSource = useMemo(
    () => groupedPlans?.group1.workouts || parsedPlan?.workouts || [],
    [groupedPlans, parsedPlan]
  );

  /** Chips to offer — days that actually hold a session, Sunday→Saturday. */
  const planDays = useMemo(() => planDaysOf(pushSource), [pushSource]);

  // What ONE athlete's watch receives, which is the number allowed next to the
  // word "workouts". Not `workoutCount` above: that is the size of the parsed
  // plan, so a sheet with only Sunday picked announced "will receive 8 workouts"
  // while its own day-picker line nine lines up said "sending 1 workout per
  // athlete" — both on screen at once, labelled the same way (feedback 52320d01).
  const selectedWorkoutCount = useMemo(
    () => countSelectedWorkouts(pushSource, pushDays),
    [pushSource, pushDays]
  );

  // Days, for the button ("שלח 2 ימים") and the "pick at least one" guard — both
  // of which are about the chips, not about what lands on the watch.
  const selectedDayCount = useMemo(
    () => selectedDayCountOf(pushSource, pushDays),
    [pushSource, pushDays]
  );

  // WHICH sessions, not just how many — the sheet names them now.
  const sessionsToSend = useMemo(() => selectedSessions(pushSource, pushDays), [pushSource, pushDays]);

  // Re-sending a session runners already have, close to it: say what that does.
  const resend = useMemo(() => {
    if (!weekStartDate) return null;
    const dates = [...new Set((sessionsToSend as ParsedWorkout[]).map((w) => {
      const d = new Date(`${weekStartDate}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + w.dayOfWeek);
      return d.toISOString().slice(0, 10);
    }))];
    return resendWarning(dates, sentDays);
  }, [sessionsToSend, sentDays, weekStartDate]);
  // The update push is the runners' only way to learn they must sync again, so a
  // warned re-send turns it on (the coach can still switch it off).
  useEffect(() => { if (resend) setNotifyAthletes(true); }, [resend]);

  // The whole week, for the custom-week editor: moving Wednesday's session to
  // Monday is a reason to look at a day the chips have not selected.
  const allSessions = useMemo(() => selectedSessions(pushSource, null), [pushSource]);

  /** Somebody with at least one session moved or dropped for them alone. */
  const hasCustomWeek = useCallback(
    (athleteId: string) => Object.keys(dayMaps[athleteId] || {}).length > 0,
    [dayMaps]
  );
  const customAthleteIds = useMemo(
    () => Object.keys(dayMaps).filter((id) => Object.keys(dayMaps[id] || {}).length > 0),
    [dayMaps]
  );

  // ─────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────

  return (
    // dvh, and 9.25rem rather than 6rem. `100vh` on iOS is the viewport measured
    // with the URL bar hidden, so it overstates the height a phone actually has —
    // and the app shell is `min-h-[100dvh]`, so this was the one page still mixing
    // the two units. 9.25rem is the chrome this sits inside and has to leave room
    // for: the 56px header, the shell's own pt-5, and the 72px bottom tab bar.
    <div className="min-h-[calc(100dvh-9.25rem)] flex flex-col">
      {/* Week Navigation Header */}
      <div className="border-b border-page/50 bg-page/50 px-6 py-4">
        {/* `flex-wrap` + a narrower label below `sm`. On a 375px phone the title
            block and the week navigator together needed ~458px of the 327px this
            row actually has (px-6 either side), and because the page is RTL the
            overflow went off the START edge: the "previous week" arrow sat at
            x -57..-13, entirely outside the viewport and impossible to tap. The
            same navigator on /dashboard/activities already carries the
            `min-w-[140px] sm:min-w-[180px]` pair — this one just never got it. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-4">
            <Calendar className="h-5 w-5 text-brand-600" />
            <h1 className="text-xl sm:text-2xl font-bold text-ink-700">{t('title')}</h1>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <button
              onClick={() => leaving.guard(() => setWeekOffset((o) => o - 1))}
              // Icon-only, so without this the control is an unnamed button to a
              // screen reader. AcademyCompliance's identical navigator labels
              // both of its arrows; these two were missed.
              aria-label={t('lastWeek')}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
            >
              {/* Right for "previous", left for "next" below — the page is `dir="rtl"`,
                  so earlier is to the right. Both were the other way round, which is
                  the LTR convention leaking in: the button sitting on the right,
                  correctly, pointed left. Matches the two other navigators of this
                  exact shape, AcademyCompliance's week nav and the calendar's month
                  nav, which both already do it this way. */}
              <ChevronLeft className="h-5 w-5 rtl:rotate-180" />
            </button>

            <div className="text-center min-w-[140px] sm:min-w-[180px]">
              <p className="text-sm font-medium text-ink-700">{weekLabel}</p>
              <p className="text-xs text-ink-400">
                {weekOffset === 0 ? t('thisWeek') : weekOffset === 1 ? t('nextWeek') : weekOffset === -1 ? t('lastWeek') : ''}
              </p>
            </div>

            <button
              onClick={() => leaving.guard(() => setWeekOffset((o) => o + 1))}
              aria-label={t('nextWeek')}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
            >
              <ChevronRight className="h-5 w-5 rtl:rotate-180" />
            </button>

            {weekOffset !== getDefaultOffset() && (
              <button
                onClick={() => leaving.guard(() => setWeekOffset(getDefaultOffset()))}
                className="min-h-[44px] text-xs text-brand-600 hover:text-brand-700 ms-2"
              >
                {t('current')}
              </button>
            )}
          </div>

          <div className="w-[100px]" />
        </div>
      </div>

      {/* Loading state */}
      {loadingPlans && (
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="h-8 w-8 text-ink-400 animate-spin" />
        </div>
      )}

      {/* No plan for this week */}
      {!loadingPlans && !currentPlan && !showCreate && !parsing && (
        <div className="flex-1 flex items-center justify-center px-4">
          <div className="text-center space-y-6 max-w-sm">
            <div className="w-16 h-16 rounded-full bg-card border border-page flex items-center justify-center mx-auto">
              <Calendar className="h-7 w-7 text-ink-400" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-ink-700 mb-2">{t('noPlan')}</h2>
              <p className="text-sm text-ink-400">
                {programPdfUrl
                  ? t('uploadDescriptionProgram', { group: weekLabel })
                  : t('uploadDescription', { group: weekLabel })}
              </p>
            </div>
            {error && <ErrorBanner message={error} />}
            <div className="flex flex-col gap-3 items-center">
              {programPdfUrl && (
                <Button onClick={() => syncFromProgram()} size="lg">
                  <RefreshCw className="h-5 w-5" />
                  {t('syncFromProgram')}
                </Button>
              )}
              {programPdfUrl ? (
                <Button variant="ghost" size="md" onClick={() => setShowCreate(true)}>
                  <Plus className="h-4 w-4" />
                  {t('createManually')}
                </Button>
              ) : (
                <Button onClick={() => setShowCreate(true)} size="lg">
                  <Plus className="h-5 w-5" />
                  {t('createPlan')}
                </Button>
              )}
              {/* The week on the screen, from its own file. Not shown beside "sync", which is the same thing: here the week has no
                  file, or that was not read. It used to load five fixed weeks of June 2026, whatever week was open. */}
              {!programPdfUrl && (
                <Button variant="ghost" size="md" onClick={() => syncFromProgram(true)}>
                  {t('importFromProgram')}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create mode */}
      {!loadingPlans && !currentPlan && showCreate && !parsing && (
        // `items-start`, not `items-center`: this panel is taller than the space a
        // phone has, and a centred flex item that overflows its container gets
        // clipped at the top with no way to scroll to it.
        <div className="flex-1 flex items-start justify-center px-4 py-5">
          <div className="w-full max-w-2xl space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-brand-600/15 flex items-center justify-center shrink-0">
                  <Sparkles className="h-5 w-5 text-brand-600" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-ink-700 leading-tight">{t('createPlanFor', { group: weekLabel })}</h2>
                  <p className="text-xs text-ink-400">{t('aiParseHint')}</p>
                </div>
              </div>
              <button
                onClick={() => { setShowCreate(false); setError(null); }}
                aria-label={t('cancel')}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-ink-400 hover:text-ink-900 shrink-0"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* This week's uploaded program — the coach's source material */}
            {programPdfUrl && (
              <div className="rounded-xl border border-page bg-card/40 overflow-hidden">
                <div className="flex items-center justify-between px-4 py-2.5">
                  <div className="flex items-center gap-2 text-sm text-ink-500">
                    <FileText className="h-4 w-4 text-brand-600" />
                    {t('programFor', { group: weekLabel })}
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => setShowProgramViewer((v) => !v)}
                      className="min-h-[44px] flex items-center text-xs text-brand-600 hover:text-brand-700"
                    >
                      {showProgramViewer ? t('hide') : t('view')}
                    </button>
                    <a
                      href={programPdfUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[44px] flex items-center text-xs text-ink-400 hover:text-ink-900"
                    >
                      {t('openArrow')}
                    </a>
                  </div>
                </div>
                {showProgramViewer && (
                  <iframe
                    src={programPdfUrl}
                    className="w-full border-0 border-t border-page bg-white"
                    style={{ height: '60vh' }}
                    title={t('programFor', { group: weekLabel })}
                  />
                )}
                <div className="px-4 py-2 border-t border-page/60">
                  <button
                    onClick={() => syncFromProgram()}
                    className="text-sm text-brand-600 hover:text-brand-700 flex items-center gap-1.5"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('parseProgramAutomatically')}
                  </button>
                </div>
              </div>
            )}

            <div className="rounded-card bg-card/80 border border-page/50 p-4 space-y-4">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-md bg-page/60 flex items-center justify-center shrink-0">
                  <FileText className="h-3.5 w-3.5 text-ink-400" />
                </div>
                <span className="text-xs font-semibold text-ink-400 uppercase tracking-wide">{t('pasteTextLabel')}</span>
              </div>
              <textarea
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onPaste={handlePaste}
                placeholder={t('pasteYourPlan')}
                aria-label={t('pastePlanLabel')}
                rows={7}
                className="w-full resize-none text-base leading-relaxed bg-page/60 border border-page/50 rounded-xl px-4 py-3 text-ink-700 placeholder-ink-400 focus:outline-none focus:ring-2 focus:ring-brand-600/50"
              />

              <div className="flex items-center gap-3">
                <div className="flex-1 h-px bg-page/50" />
                <span className="text-2xs font-semibold text-ink-400 uppercase tracking-wide">{t('or')}</span>
                <div className="flex-1 h-px bg-page/50" />
              </div>

              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-md bg-page/60 flex items-center justify-center shrink-0">
                  <ImageIcon className="h-3.5 w-3.5 text-ink-400" />
                </div>
                <span className="text-xs font-semibold text-ink-400 uppercase tracking-wide">{t('uploadFileLabel')}</span>
              </div>
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleDrop}
                onClick={() => !imagePreview && document.getElementById('file-upload-input')?.click()}
                className={cn(
                  'relative border-2 border-dashed rounded-xl p-5 text-center transition-all',
                  imagePreview
                    ? 'border-brand-600 bg-brand-600/5'
                    : 'border-page hover:border-ink-300 hover:bg-page/50 cursor-pointer'
                )}
              >
                {imagePreview && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); removeFile(); }}
                    aria-label={t('removeFile')}
                    className="absolute top-2 end-2 w-8 h-8 rounded-full bg-black/60 hover:bg-black/80 flex items-center justify-center text-white transition-colors"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
                {imagePreview === 'pdf' ? (
                  <div className="flex items-center justify-center gap-3">
                    <div className="w-10 h-12 bg-accent-red/20 rounded flex items-center justify-center">
                      <span className="text-accent-red text-xs font-bold">PDF</span>
                    </div>
                    <div className="text-start">
                      <p className="text-sm text-ink-500">{imageFile?.name}</p>
                      <p className="text-xs text-ink-400">{t('readyToParse')}</p>
                    </div>
                  </div>
                ) : imagePreview ? (
                  <img src={imagePreview} alt={t('uploadedPlanAlt')} className="max-h-24 mx-auto rounded" />
                ) : (
                  <div className="flex flex-col items-center gap-2 py-2">
                    <Upload className="h-6 w-6 text-ink-400" />
                    <p className="text-sm text-ink-400">{t('dropImage')}</p>
                  </div>
                )}
                <input
                  id="file-upload-input"
                  type="file"
                  accept={PLAN_FILE_TYPES.join(',')}
                  onChange={handleImageUpload}
                  className="hidden"
                />
              </div>
            </div>

            {error && <ErrorBanner message={error} />}

            {/* Sticky, because this panel's content is ~837px at 390×844 while the
                header and tab bar leave it 696 — so the one button the whole screen
                exists for used to sit 37px below the fold, under the tab bar,
                reachable only by scrolling a page that gave no sign it scrolled.
                Same action-bar treatment the registrations queue uses. */}
            <div className="sticky bottom-[calc(72px+env(safe-area-inset-bottom))] md:bottom-0 z-20 -mx-4 px-4 pb-4 pt-3 rounded-t-card border-t border-page bg-card/95 backdrop-blur">
              <Button onClick={() => void parsePlan()} disabled={!hasInput} size="lg" className="w-full">
                <Sparkles className="h-5 w-5" />
                {t('parsePlan')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Parsing animation */}
      {parsing && (
        <div className="flex-1 flex items-center justify-center px-4 py-12">
          <div className="w-full max-w-sm text-center space-y-8">
            <div className="flex items-center justify-center">
              <svg width="140" height="120" viewBox="0 0 140 120" fill="none">
                <style>{`
                  .stair { opacity: 0.2; animation: stairLight 2.4s ease-in-out infinite; }
                  .stair-1 { animation-delay: 0s; }
                  .stair-2 { animation-delay: 0.4s; }
                  .stair-3 { animation-delay: 0.8s; }
                  .stair-4 { animation-delay: 1.2s; }
                  .stair-5 { animation-delay: 1.6s; }
                  @keyframes stairLight { 0%,100%{opacity:0.2} 30%{opacity:1} 60%{opacity:0.4} }
                  .runner-dot { animation: climbStairs 2.4s ease-in-out infinite; }
                  @keyframes climbStairs {
                    0% { transform: translate(15px, 92px); }
                    20% { transform: translate(38px, 74px); }
                    40% { transform: translate(61px, 56px); }
                    60% { transform: translate(84px, 38px); }
                    80% { transform: translate(107px, 20px); }
                    100% { transform: translate(15px, 92px); }
                  }
                `}</style>
                <rect className="stair stair-1" x="10" y="95" width="24" height="6" rx="2" fill="#1525FF" />
                <rect className="stair stair-2" x="33" y="77" width="24" height="6" rx="2" fill="#1525FF" />
                <rect className="stair stair-3" x="56" y="59" width="24" height="6" rx="2" fill="#1525FF" />
                <rect className="stair stair-4" x="79" y="41" width="24" height="6" rx="2" fill="#1525FF" />
                <rect className="stair stair-5" x="102" y="23" width="24" height="6" rx="2" fill="#1525FF" />
                <rect x="33" y="83" width="3" height="12" rx="1" fill="#1525FF" opacity="0.15" />
                <rect x="56" y="65" width="3" height="12" rx="1" fill="#1525FF" opacity="0.15" />
                <rect x="79" y="47" width="3" height="12" rx="1" fill="#1525FF" opacity="0.15" />
                <rect x="102" y="29" width="3" height="12" rx="1" fill="#1525FF" opacity="0.15" />
                <circle className="runner-dot" cx="0" cy="0" r="5" fill="#1525FF" />
              </svg>
            </div>
            <div className="space-y-2">
              <h2 className="text-xl font-semibold text-ink-700">{savingAfterParse ? t('savingPlan') : t('parsingPlan')}</h2>
              <p className="text-sm text-ink-400">{savingAfterParse ? t('finalizingWeek') : t('readingWorkouts')}</p>
              {/* Says out loud how long this legitimately takes, and keeps a
                  number moving so a working parse never looks like a dead one.
                  bdi + dir="ltr" because m:ss is a Latin-ordered token inside an
                  RTL paragraph — without it the digits swap around the colon. */}
              {!savingAfterParse && (
                <p className="text-xs text-ink-400">
                  {t('parsingTakesAWhile')}
                  {' · '}
                  <bdi dir="ltr">
                    {Math.floor(parseElapsed / 60)}:{String(parseElapsed % 60).padStart(2, '0')}
                  </bdi>
                </p>
              )}
            </div>
            <div className="w-48 mx-auto h-1.5 bg-card rounded-full overflow-hidden">
              {/* Brand blue -> band 2 -> brand blue: a same-family shimmer. (The
                  purple mid-stop was left over from the dark palette; it's the one
                  place a category hue leaked into plain decoration.) */}
              <div className="h-full bg-gradient-to-r from-brand-600 via-band-2 to-brand-600 rounded-full animate-progress-indeterminate" />
            </div>
            <button
              onClick={cancelParsing}
              className="min-h-[44px] px-4 text-sm text-ink-400 hover:text-ink-500 transition-colors"
            >
              {t('cancel')}
            </button>
          </div>
        </div>
      )}

      {/* Plan exists - show it */}
      {!loadingPlans && currentPlan && groupedPlans && parsedPlan && (
        <div className="flex-1 flex flex-col">
          {/* Status bar. The labels used to hide below `sm`, which on the phone
              this is actually used on left three unlabelled icons whose only
              name was a `title` — never shown on touch and never read out. They
              are always visible now and the row wraps instead. */}
          <div className="px-4 sm:px-6 py-3 border-b border-page/50 bg-card/30">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-sm text-ink-500 shrink-0">
                  {workoutCount} {t('workouts')}
                </span>
                {/* Until it is read whether the week was delivered, nothing is said of it. */}
                {(currentPlan.status === 'draft' || watch.data || watch.error) && <span className={cn(
                  'flex items-center gap-1 px-2 py-0.5 rounded-full text-3xs font-medium shrink-0',
                  currentPlan.status === 'pushed' && onWatch !== 'unknown' ? 'text-accent-900 bg-accent-600/10' :
                  currentPlan.status === 'partial' ? 'text-band-3-ink bg-band-3/10' :
                  'text-band-3-ink bg-band-3/10'
                )}>
                  {currentPlan.status === 'pushed' && onWatch !== 'unknown' ? <CheckCircle2 className="h-3 w-3" /> :
                   currentPlan.status !== 'draft' ? <AlertCircle className="h-3 w-3" /> :
                   <Clock className="h-3 w-3" />}
                  {t(weekBadge(currentPlan.status, onWatch === 'unknown' ? null : onWatch === 'yes'))}
                </span>}
                {/* "בשעונים ✓ 14/16" — the week's send, opens the tracking. */}
                {(watch.data?.runners.length ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => { setError(null); setTrackOpen(true); setShowPush(true); }}
                    className={cn('flex min-h-[32px] items-center gap-1 rounded-full px-2.5 text-xs font-bold', watchFailed ? 'bg-accent-red/10 text-accent-red' : 'bg-accent-600/10 text-accent-900')}
                  >
                    ⌚ {t(sentWords ? 'onWatchesSent' : 'onWatches')} {watchFailed ? '!' : '✓'} <bdi dir="ltr">{watchFull}/{watch.data!.runners.length + (watch.data!.notSent?.length ?? 0)}</bdi>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => syncFromProgram()}
                  title={t('syncFromProgram')}
                  aria-label={t('syncFromProgram')}
                  // size="sm" is 36; these three are the plan's whole toolbar and
                  // sit alone on their row, so they take the full 44.
                  className="min-h-[44px]"
                >
                  <RefreshCw className="h-4 w-4" />
                  {t('sync')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setEditMode(!editMode)}
                  title={editMode ? t('done') : t('edit')}
                  aria-label={editMode ? t('done') : t('edit')}
                  className={cn('min-h-[44px]', editMode && 'ring-1 ring-brand-600')}
                >
                  <Edit3 className="h-4 w-4" />
                  {editMode ? t('done') : t('edit')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setConfirmDelete(true)}
                  disabled={deleting}
                  title={t('remove')}
                  aria-label={t('remove')}
                  className="min-h-[44px] text-accent-red hover:text-accent-red active:text-accent-red"
                >
                  <Trash2 className="h-4 w-4" />
                  {t('remove')}
                </Button>
              </div>
            </div>
          </div>

          {/* ⌚ Edited since it went to the watches (lib/watch/changes.ts): only those days, only
              to whoever holds the previous version; the old copy comes off the watch first. */}
          {(watchChanges?.days.length ?? 0) > 0 && !pushing && (
            <div className="mx-4 mt-3 rounded-[18px] border-[1.5px] border-[#F5C04A] bg-[#FFF7E6] px-4 py-3 sm:mx-6" dir="rtl">
              <b className="block text-[15px] text-ink-900">
                {watchChanges!.days.length === 1 ? t('watchChangedOne') : t('watchChangedN', { n: new Set(watchChanges!.days.map((d) => d.dayOfWeek)).size })}
              </b>
              <p className="mt-1 text-13 leading-snug text-[#6B5A2E]">
                {t.rich(sentWords ? 'watchChangedSubSent' : 'watchChangedSub', { days: [...new Set(watchChanges!.days.map((d) => d.dayOfWeek))].map((d) => (tShort.raw('dayNamesShort') as string[])[d]).join(', '), n: watchChanges!.staleAthletes.length, b: (c) => <bdi dir="ltr">{c}</bdi> })}
              </p>
              {club.state === 'failed' && <RunnersNotRead text={t('errors.runnersNotRead')} again={t('readRunnersAgain')} onAgain={club.read} />}
              <button type="button" onClick={() => { void updateWatches(); }} disabled={club.loading || club.state !== 'read'}
                className="mt-2.5 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[14px] bg-brand-600 text-[15px] font-extrabold text-white disabled:opacity-50">
                {(club.loading || club.state === 'reading') && <Loader2 className="h-4 w-4 animate-spin" />}
                {t('watchUpdate')} · <bdi dir="ltr">{watchChanges!.staleAthletes.length}</bdi>
              </button>
            </div>
          )}

          {/* Week view — one unified plan; a step's own value is Group ❶ and
              (Group ❷)/((Group ❸)) show inline wherever they actually
              differ, instead of three separate tabs to switch between. */}
          <div className="flex-1 px-6 py-6 w-full">
            {error && error !== changedText && !(timedNo && error === t('errors.weekTimed')) && <ErrorBanner message={error} className="mb-4" />}

            {oldDays && <QualityDaysCard state={qualityDays} />}
            {markOn && (
              <ImportantWorkouts workouts={parsedPlan.workouts} teamDays={teamDays} onMark={(i, w) => setError(handleWorkoutChange(i, w) ?? null)} />
            )}

            <PlanVerifyCard week={weekStartDate} enabled={!!currentPlan} version={`${currentPlan?.id}:${lastSavedAt?.getTime()}`} />

            {savedPlanId && <PlanNamesCard workouts={parsedPlan.workouts} weekStartDate={weekStartDate} onChange={(i, w) => setError(handleWorkoutChange(i, w) ?? null)} onChangeAll={(ws) => setError(handleWorkoutsChange(ws) ?? null)} />}

            <WeekView
              workouts={parsedPlan.workouts}
              editable={editMode}
              onWorkoutChange={handleWorkoutChange}
              dayBadge={oldDays ? (dow) => <QualityDayChip state={qualityDays} dow={dow} /> : undefined}
            />
          </div>

          {/* Bottom action bar */}
          <div className="border-t border-page bg-page/80 backdrop-blur px-6 py-4 sticky bottom-0">
            {/* Here and not on top: an edit far down the week is refused where its coach is looking. */}
            {changedText && (
              <div role="alert" className="mb-3 rounded-lg border border-accent-red/30 bg-accent-red/10 p-3 text-sm text-accent-red-ink">
                <p>{changedText}</p>
                <button type="button" onClick={() => void loadTheirs()} className="min-h-[44px] font-bold underline">{t('loadChangedWeek')}</button>
              </div>
            )}
            {savedPlanId && timedCancelled.includes(savedPlanId) && (
              <p role="status" className="mb-3 text-sm font-bold text-band-3-ink">{t('timedCancelled')}</p>
            )}
            {/* On a phone the saved line goes on top and the two actions share a
                full-width row with short labels. Side by side with the saved
                time at 375px, "בדיקה ופרסום לאפליקציה" wrapped to three lines
                and "שלח לשעוני Garmin" to two. */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                {(editMode || textOnly || saving) && (
                  <Button variant="secondary" size="sm" onClick={saveDraft} disabled={saving}>
                    {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                    {t('saveChanges')}
                  </Button>
                )}
                {textOnly && <p role="status" className="text-sm font-bold text-band-3-ink">{t(timedNo === textOnly ? 'errors.weekTimed' : 'textNotSaved')}</p>}
                {lastSavedAt && !textOnly && (
                  <span className="text-xs text-ink-400 flex items-center gap-1">
                    <CheckCircle2 className="h-3 w-3 text-accent-600" />
                    {t('savedAt', { time: lastSavedAt.toLocaleTimeString(locale === 'he' ? 'he-IL' : 'en-US', { hour: '2-digit', minute: '2-digit' }) })}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  onClick={openSend}
                  className="flex-1 whitespace-nowrap sm:flex-none"
                >
                  <Watch className="h-4 w-4" />
                  <span className="sm:hidden">{t('pushToAthletesShort')}</span>
                  <span className="hidden sm:inline">{t('pushToAthletes')}</span>
                </Button>
                <Button
                  onClick={() => { setError(null); openReview(); }}
                  className="flex-1 whitespace-nowrap sm:flex-none sm:px-6"
                >
                  <ClipboardList className="h-4 w-4" />
                  <span className="sm:hidden">{t('reviewAndPublishShort')}</span>
                  <span className="hidden sm:inline">{t('reviewAndPublish')}</span>
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <Sheet
        open={!!(showClipboardReview && groupedPlans && savedPlanId)}
        onOpenChange={(o) => { if (!o) setShowClipboardReview(false); }}
        title={t('clipboardStudioTitle')}
        className="md:max-w-6xl md:mx-auto"
      >
        {/* No Sheet footer here on purpose: the whole point of the day-by-day
            flow is that publish exists on ONE screen — the week summary at the
            end of it — rather than sitting under the coach's thumb from the
            moment the sheet opens. It moved into the flow's own step bar. */}
        {groupedPlans && savedPlanId && (
          <DayByDayReview
            grouped={groupedPlans}
            weekStartDate={weekStartDate}
            index={clipboardWorkoutIndex}
            onIndex={(i) => { setClipboardWorkoutIndex(i); setRefineNote(null); }}
            group={activeGroup}
            onGroup={setActiveGroup}
            preview={clipboardPreview}
            previewText={clipboardText}
            loading={clipboardLoading}
            publishing={clipboardPublishing}
            afterPublish={publishedOnly === savedPlanId && (
              <div role="status" className="flex flex-wrap items-center gap-x-3 text-sm font-bold text-ink-900">
                {/* A week that was on the watches before: only this publish did not go to them. */}
                <span>{t(onWatch === 'no' && watch.data ? 'publishedNotSent' : 'publishedNotSentNow')}</span>
                <button type="button" onClick={openSend} className="min-h-[44px] text-brand-600 underline">{t('pushToAthletesShort')}</button>
              </div>
            )}
            onEditSteps={() => { if (packSession(groupedPlans, activeGroup, clipboardWorkoutIndex) >= 0) setClipboardEditing(true); }}
            programPdfUrl={programPdfUrl}
            onOpenPdf={() => {
              setShowClipboardReview(false);
              setShowProgramViewer(true);
            }}
            instruction={clipboardInstruction}
            onInstruction={setClipboardInstruction}
            refineScope={clipboardRefineScope}
            onRefineScope={setClipboardRefineScope}
            onRefine={refineClipboard}
            refineNote={refineNote}
            saving={saving}
            onSaveDraft={saveDraft}
            published={currentPlan?.status === 'pushed' || currentPlan?.status === 'partial'}
            onPublish={publishClipboards}
            messageApproval={watchChanges?.messageApproval}
            alsoWatches={alsoWatches}
            onAlsoWatches={setAlsoWatches}
            watchCount={activeAthletes.filter((a) => a.hasGarmin).length}
            runners={club.loading ? 'reading' : club.state}
            onReadRunners={club.read}
            onMatches={() => {
              setShowClipboardReview(false);
              setShowMatchReview(true);
            }}
            onUndoAutoFix={undoAutoFixesForSession}
          />
        )}
      </Sheet>

      {clipboardEditing && groupedPlans && packSession(groupedPlans, activeGroup, clipboardWorkoutIndex) >= 0 && (
        <WorkoutEditorPanel
          workout={groupedPlans[`group${activeGroup}`].workouts[packSession(groupedPlans, activeGroup, clipboardWorkoutIndex)]}
          dayName={DAY_LABELS[groupedPlans.group1.workouts[clipboardWorkoutIndex]?.dayOfWeek]}
          onChange={(workout) => handleClipboardWorkoutChange(clipboardWorkoutIndex, workout)}
          onClose={() => setClipboardEditing(false)}
        />
      )}

      <Sheet
        open={showMatchReview}
        onOpenChange={setShowMatchReview}
        title={t('matchReviewTitle')}
        footer={
          <div className="flex justify-between border-t border-page bg-card/30 p-4">
            <Button
              variant="secondary"
              onClick={() => {
                setShowMatchReview(false);
                setShowClipboardReview(true);
              }}
            >
              {t('backToClipboards')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => void loadMatchReview()}
              disabled={matchReviewLoading}
            >
              {matchReviewLoading
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : <RefreshCw className="h-4 w-4" />}
              {t('refreshMatches')}
            </Button>
          </div>
        }
      >
        <>
            <p className="mb-4 text-xs text-ink-400">
              {t('matchReviewDesc')}
            </p>
            {matchReview?.matchesAvailable === false && (
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-accent-red/30 bg-accent-red/10 p-3 text-xs text-ink-700">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-accent-red" />
                <span>{t('matchesUnavailable')}</span>
              </div>
            )}
            <div className="min-h-0">
              {matchReviewLoading && !matchReview ? (
                <div className="flex h-52 items-center justify-center">
                  <Loader2 className="h-7 w-7 animate-spin text-brand-600" />
                </div>
              ) : matchReview?.activities.length ? (
                <div className="space-y-2">
                  {matchReview.activities.map((activity) => {
                    const match = matchReview.matches.find(
                      (candidate) => candidate.activity_id === activity.id,
                    );
                    const athlete = matchReview.athletes.find(
                      (candidate) => candidate.id === activity.athlete_id,
                    );
                    const candidates = matchCandidates(matchReview.workouts, activity.start_time);
                    return (
                      <div
                        key={activity.id}
                        className="grid gap-3 rounded-xl border border-page bg-card/35 p-4 md:grid-cols-[1fr_1.3fr]"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-ink-700">
                              {athlete?.name || activity.athlete_id}
                            </span>
                            {/* Athlete-local, via the utils helpers: a raw
                                `new Date(start_time)` misreads Garmin's
                                space-separated startTimeLocal as viewer-local. */}
                            <span className="text-xs text-ink-400">
                              {DAY_LABELS[activityLocalDay(activity.start_time)]} · {formatActivityTime(activity.start_time)}
                            </span>
                            {match && (
                              <span className={cn(
                                'rounded-full px-2 py-0.5 text-3xs font-bold uppercase',
                                match.match_method === 'manual'
                                  ? 'bg-purple-500/15 text-purple-800'
                                  : match.match_method === 'garmin_workout'
                                    ? 'bg-emerald-500/15 text-emerald-800'
                                    : 'bg-accent-600/15 text-accent-900',
                              )}>
                                {match.match_method === 'manual'
                                  ? t('matchManual')
                                  : match.match_method === 'garmin_workout'
                                    ? t('matchGarmin')
                                    : t('matchAuto')}
                                {/* Only the scored guess shows its score. A
                                    garmin_workout match carries a flat 100 that
                                    would read as a confidence rating for
                                    something that was never estimated. */}
                                {match.match_method === 'auto' && match.score != null
                                  ? ` ${Math.round(match.score)}`
                                  : ''}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 truncate text-sm text-ink-500">
                            {activity.activity_name || t('runFallback')} ·{' '}
                            {activity.distance ? `${(activity.distance / 1000).toFixed(2)} km` : '—'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setMatchPickerActivityId(activity.id)}
                          disabled={matchReviewLoading || matchReview.matchesAvailable === false}
                          className="w-full min-h-[44px] flex items-center justify-between gap-2 rounded-lg border border-ink-300 bg-page px-3 py-2 text-sm text-ink-700 text-start disabled:opacity-50"
                        >
                          <span className="truncate">
                            {match
                              ? (() => {
                                  const matchedWorkout = candidates.find((workout) => workout.workoutKey === match.workout_key);
                                  if (!matchedWorkout) return match.workout_key;
                                  return `${DAY_LABELS[matchedWorkout.dayOfWeek]} · ${
                                    matchedWorkout.partCount && matchedWorkout.partCount > 1
                                      ? `${t('partLabel', { index: placeInDay(matchedWorkout, matchReview?.workouts), count: matchedWorkout.partCount })} · `
                                      : ''
                                  }${matchedWorkout.name}`;
                                })()
                              : t('noMatchedWorkout')}
                          </span>
                          <ChevronDown className="h-4 w-4 text-ink-400 shrink-0" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-16 text-center text-sm text-ink-400">
                  {t('noActivitiesStored')}
                </div>
              )}
            </div>
        </>
      </Sheet>

      {/* Activity → workout picker — Sheet-based replacement for the raw <select> */}
      <Sheet
        open={!!matchPickerActivityId}
        onOpenChange={(o) => { if (!o) setMatchPickerActivityId(null); }}
        title={t('selectWorkoutTitle')}
      >
        {matchPickerActivityId && matchReview && (() => {
          const activity = matchReview.activities.find((a) => a.id === matchPickerActivityId);
          if (!activity) return null;
          const candidates = matchCandidates(matchReview.workouts, activity.start_time);
          const match = matchReview.matches.find((candidate) => candidate.activity_id === activity.id);
          return (
            <InsetSection>
              <InsetRow
                label={t('noMatchedWorkout')}
                onClick={() => { setMatchPickerActivityId(null); void setManualMatch(activity.id, null); }}
                trailing={!match ? <Check className="h-4 w-4 text-brand-600" /> : <span className="w-4 h-4" />}
              />
              {candidates.map((workout) => (
                <InsetRow
                  key={workout.workoutKey}
                  label={`${DAY_LABELS[workout.dayOfWeek]}${
                    workout.partCount && workout.partCount > 1
                      ? ` · ${t('partLabel', { index: placeInDay(workout, matchReview?.workouts), count: workout.partCount })}`
                      : ''
                  } · ${workout.name}`}
                  onClick={() => { setMatchPickerActivityId(null); void setManualMatch(activity.id, workout.workoutKey ?? null); }}
                  trailing={match?.workout_key === workout.workoutKey ? <Check className="h-4 w-4 text-brand-600" /> : <span className="w-4 h-4" />}
                />
              ))}
            </InsetSection>
          );
        })()}
      </Sheet>

      {/* Delete confirmation */}
      <ConfirmSheet
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('removePlanTitle')}
        description={t(removeQuestion, { group: weekLabel })}
        confirmLabel={t('remove')}
        cancelLabel={t('cancel')}
        onConfirm={deletePlan}
      />

      {/* A new text that is on this screen only, and the coach is on the way out. */}
      <ConfirmSheet
        open={!!leaving.asking}
        onOpenChange={(open) => { if (!open) leaving.stay(); }}
        title={t('leaveTextTitle')}
        description={t('leaveText')}
        confirmLabel={t('leaveTextYes')}
        cancelLabel={t('leaveTextNo')}
        onConfirm={() => { const go = leaving.asking?.leave; leaving.stay(); if (textOnly) saves.drop(textOnly); keepTextOnly(null); go?.(); }}
      />

      <ConfirmSheet
        open={!!pasteWaits}
        onOpenChange={(open) => { if (!open) setPasteWaits(null); }}
        title={t('replaceDraftTitle')}
        description={t('replaceDraftAsk', { group: weekLabel })}
        confirmLabel={t('replaceDraftYes')}
        cancelLabel={t('cancel')}
        danger={false}
        onConfirm={() => pasteWaits?.go()}
      />

      <ConfirmSheet
        open={!!timedAsk?.open}
        // The sheet closes before it confirms: a yes is said in the same tap, and comes first.
        onOpenChange={(open) => { if (!open) { setTimedAsk((a) => a && { ...a, open: false }); queueMicrotask(() => timedAsk?.answer(false)); } }}
        title={t('timedAskTitle')}
        description={t(timedAsk?.publish ? 'timedAskPublish' : 'timedAsk', { when: timedAsk ? new Date(timedAsk.at).toLocaleString(locale === 'he' ? 'he-IL' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }) : '' })}
        confirmLabel={t(timedAsk?.publish ? 'timedAskPublishYes' : 'timedAskYes')}
        cancelLabel={t(timedAsk?.publish ? 'timedAskPublishNo' : 'timedAskNo')}
        danger={false}
        onConfirm={() => timedAsk?.answer(true)}
      />

      {/* Sync-from-program overwrite confirmation */}
      <ConfirmSheet
        open={confirmSyncFromProgram}
        onOpenChange={setConfirmSyncFromProgram}
        title={t('syncFromProgram')}
        description={t(currentPlan && currentPlan.status !== 'draft' ? 'replaceSentPlan' : 'errors.confirmReplacePlan', { group: weekLabel })}
        confirmLabel={t('sync')}
        cancelLabel={t('cancel')}
        danger={false}
        onConfirm={() => void doSyncFromProgram()}
      />

      {/* Opened from the send sheet's watch preview: the unified editor on that
          session, over the sheet, which is still there when it closes. */}
      {previewEditIdx !== null && parsedPlan?.workouts[previewEditIdx] && (
        <WorkoutEditorPanel
          workout={parsedPlan.workouts[previewEditIdx]}
          dayName={DAY_LABELS[parsedPlan.workouts[previewEditIdx].dayOfWeek]}
          onChange={(w, origins) => handleWorkoutChange(previewEditIdx, w, origins)}
          onClose={() => setPreviewEditIdx(null)}
        />
      )}

      {/* Push Modal */}
      <Sheet
        open={showPush}
        onOpenChange={(o) => { if (!o) { setShowPush(false); setPushResults(null); setWatchSaid([]); setTrackOpen(false); setError(null); } }}
        title={t('pushToAthletes')}
      >
            {(pushing || pushResults || trackOpen) && savedPlanId ? (
              // The week's send, runner by runner and day by day (lib/plans/watch-status.ts),
              // live while it runs and any time after from the week's "בשעונים" row.
              <div className="space-y-3 pt-2">
                {error && <ErrorBanner message={error} className="p-3" />}
                <WatchNotes results={watchSaid} />
                {watch.data ? (
                  <PlanWatchTrack data={watch.data} pushing={pushing} busy={pushing} onRetry={retryIds} />
                ) : watch.error ? (
                  <PlanWatchNotRead onRetry={() => watch.mutate()} />
                ) : (
                  <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-ink-400" /></div>
                )}
                <div className="flex items-center justify-between gap-3 border-t border-page pt-3">
                  <Button variant="ghost" onClick={() => { setPushResults(null); setWatchSaid([]); setTrackOpen(false); setRecipients(NOBODY); setAskingSend(false); }} disabled={pushing}>
                    ⌚ {t('watchSendMore')}
                  </Button>
                  <Button onClick={() => { setShowPush(false); setPushResults(null); setWatchSaid([]); setTrackOpen(false); }}>
                    {t('done')}
                  </Button>
                </div>
              </div>
            ) : (
              <>
                {/* A draft the runners don't see is not sent (api/garmin/push-workouts, draft_not_sent): said before anybody is picked. */}
                {currentPlan?.status === 'draft' && watch.data?.given === false && (
                  <div role="status" className="mt-4 rounded-xl bg-[#FFF3D6] px-3 py-2.5 text-[#8A5A00]">
                    <p className="text-13 leading-relaxed">{t('draftBeforeWatches')}</p>
                    <button type="button" className="min-h-[44px] text-sm font-bold underline"
                      onClick={() => { setShowPush(false); openReview(); }}>
                      {t('reviewAndPublish')}
                    </button>
                  </div>
                )}
                {/* Which days to send — whole week (default) or specific days */}
                {planDays.length > 0 && (
                  <div className="mt-4 pb-4 border-b border-page">
                    {/* The two quick picks were 16px-tall text; they are 44 now, with
                        the row's margin trimmed so the header does not grow by it all. */}
                    <div className="flex items-center justify-between -my-1.5 mb-0.5">
                      <span className="text-xs font-medium text-ink-400">{t('workoutsToSend')}</span>
                      <div className="-me-2 flex items-center">
                        {planDays.includes(new Date().getDay()) && (
                          <button
                            onClick={() => setPushDays([new Date().getDay()])}
                            className="inline-flex min-h-[44px] items-center px-2 text-2xs text-brand-600 hover:text-brand-700"
                          >
                            {t('todayOnly')}
                          </button>
                        )}
                        <button
                          onClick={() => setPushDays(null)}
                          className={cn(
                            'inline-flex min-h-[44px] items-center px-2 text-2xs',
                            pushDays === null ? 'text-brand-600 font-medium' : 'text-ink-400 hover:text-ink-500'
                          )}
                        >
                          {t('wholeWeek')}
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {planDays.map((d) => {
                        const selected = pushDays === null || pushDays.includes(d);
                        const isToday = d === new Date().getDay();
                        return (
                          <button
                            key={d}
                            onClick={() => {
                              setPushDays((prev) => {
                                // From "whole week", first click starts an explicit selection.
                                const base = prev === null ? [...planDays] : prev;
                                const next = base.includes(d) ? base.filter((x) => x !== d) : [...base, d];
                                // If every day ends up selected, collapse back to null (whole week).
                                if (next.length === planDays.length) return null;
                                return next;
                              });
                            }}
                            className={cn(
                              // 44 square at the least (were 28-36 × 24). Seven of
                              // them plus gaps are 344px, and the row wraps below that.
                              'inline-flex min-h-[44px] min-w-[44px] items-center justify-center px-2.5 rounded-md text-2xs font-medium border transition-colors',
                              selected
                                ? 'bg-brand-600/15 border-brand-600/50 text-brand-600'
                                : 'border-page text-ink-400 hover:border-ink-300',
                              isToday && 'ring-1 ring-brand-600/40'
                            )}
                            title={DAY_LABELS[d]}
                          >
                            {DAY_LABELS[d]}{isToday ? ' •' : ''}
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-2xs text-ink-400 mt-2">
                      {pushDays === null
                        ? t('sendingWholeWeek', { count: selectedWorkoutCount })
                        : t('sendingWorkouts', { count: selectedWorkoutCount })}
                      {pushDays !== null && selectedDayCount === 0 && t('selectAtLeastOneDay')}
                    </p>

                    {/* WHICH workouts, named. A count alone made the coach hold the
                        week in their head while writing to 16 people's watches. */}
                    {sessionsToSend.length > 0 && (
                      <ul className="mt-2 space-y-1">
                        {sessionsToSend.map((w, i) => (
                          <li key={sessionSlot(w, i)} className="flex items-start gap-1.5">
                            <span className="shrink-0 min-w-[24px] rounded bg-page px-1 py-0.5 text-center text-3xs font-bold text-ink-400">
                              {DAY_LABELS[w.dayOfWeek]}
                            </span>
                            <span className="min-w-0 flex-1 text-2xs text-ink-700 leading-5" dir="auto">
                              {w.name?.trim() || t('unnamedWorkout')}
                              {(w.partCount ?? 1) > 1 && (
                                <span className="text-ink-400"> · {placeInDay(w as ParsedWorkout, pushSource as ParsedWorkout[])}/{w.partCount}</span>
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}

                    {/* The workouts themselves, as the watch will show them — the last look
                        before they go out (components/WatchPreview.tsx). */}
                    <WatchPreview
                      sessions={sessionsToSend as ParsedWorkout[]}
                      grouped={groupedPlans}
                      dayLabel={(w) => `${DAY_LABELS[w.dayOfWeek]}${(w.partCount ?? 1) > 1 ? ` · ${placeInDay(w, pushSource as ParsedWorkout[])}/${w.partCount}` : ''}`}
                      onEdit={parsedPlan ? (w) => {
                        const idx = pushSource.indexOf(w);
                        if (idx >= 0 && parsedPlan.workouts[idx]) setPreviewEditIdx(idx);
                      } : undefined}
                    />

                    {/* CUSTOM WEEKS — one athlete's session on a different day.
                        Above the roster on purpose: it changes what is sent, not
                        who it is sent to. */}
                    <div className="mt-3 pt-1.5 border-t border-page">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-ink-400">{t('customWeekTitle')}</span>
                        <button
                          onClick={() => { setCustomOpen((o) => !o); setCustomAthleteId(null); }}
                          className="-me-2 inline-flex min-h-[44px] items-center px-2 text-2xs font-medium text-brand-600 hover:text-brand-700"
                        >
                          {customOpen ? t('done') : t('customWeekAdd')}
                        </button>
                      </div>

                      {customAthleteIds.length === 0 && !customOpen && (
                        <p className="text-3xs text-ink-400 mt-1 leading-relaxed">{t('customWeekHint')}</p>
                      )}

                      {/* Who is already on their own week, and what moved. */}
                      {customAthleteIds.map((id) => {
                        const a = athletes.find((x) => x.id === id);
                        const changes = dayMapChanges(pushSource, dayMaps[id]);
                        return (
                          <div key={id} className="mt-2 rounded-lg bg-brand-600/10 px-2.5 py-2">
                            <div className="flex items-center gap-2">
                              <span className="text-2xs font-bold text-brand-700 min-w-0 flex-1 truncate" dir="auto">
                                {a?.name || id}
                              </span>
                              <button
                                onClick={() => setCustomAthleteId(customAthleteId === id ? null : id)}
                                className="text-3xs font-medium text-brand-600 shrink-0"
                              >
                                {t('customWeekEdit')}
                              </button>
                              <button
                                onClick={() => setDayMaps((prev) => {
                                  const next = { ...prev };
                                  delete next[id];
                                  return next;
                                })}
                                className="text-3xs font-medium text-ink-400 shrink-0"
                              >
                                {t('customWeekClear')}
                              </button>
                            </div>
                            <div className="flex flex-wrap gap-1 mt-1.5">
                              {changes.map((c) => (
                                <span key={c.slot} className="rounded bg-card px-1.5 py-0.5 text-3xs font-semibold text-ink-700">
                                  <bdi dir="ltr">
                                    {DAY_LABELS[c.from]} → {c.to === null ? t('customWeekSkip') : DAY_LABELS[c.to]}
                                  </bdi>
                                </span>
                              ))}
                            </div>
                          </div>
                        );
                      })}

                      {/* Pick whose week to bend. Garmin-connected only — there is
                          nothing to schedule for anybody else. */}
                      {customOpen && (
                        garminAthletes.length === 0 ? (
                          <p className="text-3xs text-ink-400 mt-2">{t('customWeekNoGarmin')}</p>
                        ) : (
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {garminAthletes.map((a) => (
                              <button
                                key={a.id}
                                onClick={() => setCustomAthleteId(customAthleteId === a.id ? null : a.id)}
                                className={cn(
                                  'px-2 py-1 rounded-md text-2xs font-medium border transition-colors',
                                  customAthleteId === a.id || hasCustomWeek(a.id)
                                    ? 'bg-brand-600/15 border-brand-600/50 text-brand-600'
                                    : 'border-page text-ink-400 hover:border-ink-300'
                                )}
                                dir="auto"
                              >
                                {a.name}
                              </button>
                            ))}
                          </div>
                        )
                      )}

                      {/* The editor: every session in the plan, and the day it
                          lands on for this one person. */}
                      {customAthleteId && (
                        <div className="mt-2.5 rounded-xl bg-card p-2.5">
                          <p className="text-2xs font-bold text-ink-700 mb-2" dir="auto">
                            {t('customWeekFor', {
                              name: athletes.find((x) => x.id === customAthleteId)?.name || '',
                            })}
                          </p>
                          <div className="space-y-1.5">
                            {allSessions.map((w, i) => {
                              const slot = sessionSlot(w, i);
                              const mapped = dayMaps[customAthleteId]?.[slot];
                              const value = mapped === undefined ? w.dayOfWeek : mapped;
                              return (
                                <div key={slot} className="flex items-center gap-2">
                                  <span className="shrink-0 min-w-[24px] rounded bg-page px-1 py-0.5 text-center text-3xs font-bold text-ink-400">
                                    {DAY_LABELS[w.dayOfWeek]}
                                  </span>
                                  <span className="min-w-0 flex-1 truncate text-2xs text-ink-700" dir="auto">
                                    {w.name?.trim() || t('unnamedWorkout')}
                                  </span>
                                  <select
                                    value={value === null ? 'skip' : String(value)}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      setDayMaps((prev) => {
                                        const mine = { ...(prev[customAthleteId] || {}) };
                                        // Back to the plan's own day = no exception
                                        // to store, so the athlete drops out of the
                                        // custom list once nothing differs.
                                        if (raw === String(w.dayOfWeek)) delete mine[slot];
                                        else mine[slot] = raw === 'skip' ? null : Number(raw);
                                        const next = { ...prev };
                                        if (Object.keys(mine).length === 0) delete next[customAthleteId];
                                        else next[customAthleteId] = mine;
                                        return next;
                                      });
                                    }}
                                    className="shrink-0 rounded-md border border-page bg-page px-1.5 py-1 text-2xs font-semibold text-ink-700 min-h-[30px]"
                                  >
                                    {[0, 1, 2, 3, 4, 5, 6].map((d) => (
                                      <option key={d} value={String(d)}>{DAY_LABELS[d]}</option>
                                    ))}
                                    <option value="skip">{t('customWeekSkip')}</option>
                                  </select>
                                </div>
                              );
                            })}
                          </div>
                          <p className="text-3xs text-ink-400 mt-2 leading-relaxed">{t('customWeekEditorHint')}</p>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Who: everyone / packs / people — the one-day send's picker. */}
                <div className="mt-4 pb-2">
                  {club.state === 'failed' ? (
                    <RunnersNotRead text={t('errors.runnersNotRead')} again={t('readRunnersAgain')} onAgain={club.read} />
                  ) : club.loading || club.state === 'reading' ? (
                    <div className="flex items-center justify-center py-12">
                      <Loader2 className="h-6 w-6 animate-spin text-ink-400" />
                    </div>
                  ) : (
                    <>
                      <RecipientPicker roster={roster} paces={[null, null, null]} value={recipients} onChange={(next) => { setAskingSend(false); setRecipients(next); }} />
                      {/* What the choice comes to, counted from the selection — never the plan size. */}
                      {(() => {
                        const readyCount = pickedIds.length;
                        return <p className="mt-3 text-center text-sm text-ink-500">{t('garminWillReceive', { ready: readyCount, count: selectedWorkoutCount })}</p>;
                      })()}
                    </>
                  )}
                </div>

                {error && <ErrorBanner message={error} className="p-3" />}

                {resend && (
                  <div className="flex items-start gap-2.5 rounded-xl bg-[#FFF3D6] px-3 py-2.5 text-[#8A5A00]" role="status">
                    <span aria-hidden className="text-base leading-none">⚠️</span>
                    <p className="text-13 leading-relaxed">
                      {t('resendWarning', { athletes: resend.athletes, time: israelClock(resend.lastSentAt), hours: resend.hoursToSession })}
                    </p>
                  </div>
                )}

                <div className="rounded-xl bg-page px-3 py-2.5">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-ink-700">{t('notifyAthletesLabel')}</p>
                      <p className="text-2xs text-ink-400 leading-relaxed">
                        {/* While messages need an approval, a week to many runners has one message, and the switch says whether to ask for it. */}
                        {!notifyAthletes ? t('notifyAthletesOff') : !messageHeld ? t('notifyAthletesOn') : messageHeld === 'needed' ? t('notifyAthletesHeld') : null}
                      </p>
                    </div>
                    <Switch
                      checked={notifyAthletes}
                      onChange={setNotifyAthletes}
                      disabled={pushing}
                      ariaLabel={t('notifyAthletesLabel')}
                    />
                  </div>

                  {/* What the push will call each session — built from the plan
                      (type or the coach's name · km · duration), editable here.
                      A message that needs an approval is about the week: it has other words. */}
                  {notifyAthletes && !messageHeld && sessionsToSend.length > 0 && (() => {
                    const ctx = { qualityDows: qualityDays.q?.days ?? [], lines: notifyLines, weekStartDate, today: israelToday() };
                    const preview = watchSentCopy('he', sessionsToSend as ParsedWorkout[], ctx);
                    return (
                      <div className="mt-2.5 border-t border-card pt-2">
                        <p className="text-2xs font-bold text-ink-400">{t('notifyLinesTitle')}</p>
                        <ul className="mt-1">
                          {(sessionsToSend as ParsedWorkout[]).map((w) => {
                            const key = slotKey(w);
                            const auto = workoutLine(w, 'he', { qualityDows: ctx.qualityDows });
                            return (
                              <li key={key} className="flex min-h-[44px] items-center gap-2 border-b border-card last:border-0">
                                <span className="w-12 shrink-0 text-2xs font-bold text-ink-500">
                                  {DAY_LABELS[w.dayOfWeek]}{w.partKind === 'evening' ? ` ${t('notifyEvening')}` : ''}
                                </span>
                                {editingLine === key ? (
                                  <input
                                    autoFocus
                                    dir="auto"
                                    maxLength={80}
                                    defaultValue={notifyLines[key] ?? auto}
                                    onBlur={(e) => {
                                      const v = e.target.value.trim();
                                      setNotifyLines((prev) => {
                                        const next = { ...prev };
                                        if (!v || v === auto) delete next[key]; else next[key] = v;
                                        return next;
                                      });
                                      setEditingLine(null);
                                    }}
                                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                                    className="min-h-[36px] min-w-0 flex-1 rounded-lg border border-page bg-card px-2 text-13 text-ink-700"
                                  />
                                ) : (
                                  <span className="min-w-0 flex-1 truncate text-13 font-semibold text-ink-700" dir="auto">
                                    {notifyLines[key] ?? auto}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setEditingLine(editingLine === key ? null : key)}
                                  aria-label={t('notifyLineEdit')}
                                  className="grid h-11 w-11 shrink-0 place-items-center text-brand-600"
                                >
                                  <Edit3 className="h-4 w-4" />
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                        <div className="mt-2 rounded-lg bg-card px-2.5 py-2">
                          <p className="text-13 font-bold text-ink-700" dir="auto">{preview.title}</p>
                          <p className="text-2xs leading-relaxed text-ink-500" dir="auto">{preview.body}</p>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {askingSend && question && !pushing && (
                  <div role="alertdialog" aria-label={question} className="space-y-3 border-t border-page pt-4">
                    <p className="text-sm font-bold text-ink-900">{question}</p>
                    <div className="flex gap-2">
                      <Button className="flex-1" onClick={() => { setAskingSend(false); void executePush(); }}>{recipientsLabel(recipients, pushTargetCount, tSend)}</Button>
                      <Button className="flex-1" variant="secondary" onClick={() => setAskingSend(false)}>{t('cancel')}</Button>
                    </div>
                  </div>
                )}
                <div className={cn('flex items-center justify-between pt-4 border-t border-page', askingSend && question && !pushing && 'hidden')}>
                  <span className="text-sm text-ink-400">
                    {t('athletesSelected', { count: pushTargetCount })}
                    {customAthleteIds.length > 0 && (
                      <span className="block text-3xs text-brand-600 font-medium">
                        {t('customWeekFooter', { count: customAthleteIds.length })}
                      </span>
                    )}
                  </span>
                  <Button
                    onClick={() => (question ? setAskingSend(true) : void executePush())}
                    disabled={pushing || pushTargetCount === 0 || selectedDayCount === 0}
                  >
                    {pushing ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {t('pushingTo', { count: pushTargetCount })}
                      </>
                    ) : (
                      <>
                        <Send className="h-4 w-4" />
                        {pushDays === null
                          ? t('pushWorkouts')
                          : t('pushDaysBtn', { count: selectedDayCount })}
                      </>
                    )}
                  </Button>
                </div>
              </>
            )}
      </Sheet>
    </div>
  );
}

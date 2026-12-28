'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { EVENING_OPEN, TOUR_PARAM, TOUR_VALUE } from '@/lib/whats-new/evening';
import { Bell, Send, Trash2, Loader2, Clock, Repeat, CheckCircle, CheckCircle2, Users, Megaphone, Trophy, CalendarDays, GraduationCap, Activity, Plus, HelpCircle, X, BarChart3, Gift, Camera, ImagePlus } from 'lucide-react';
import { cn, getPlanWeekStart, israelToday } from '@/lib/utils';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { apiHeaders, useApi } from '@/lib/api';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { saveOrFind } from '@/lib/http/save-or-find';
import { findBroadcast, findSurvey } from '@/lib/publish/find-sent';
import { Sheet, Button, ConfirmSheet, SegmentedControl, SkeletonList, EmptyState, PartialNote, SaveFailed } from '@/components/ui';
import { InsetRow, InsetSection } from '@/components/ui/InsetList';
import { dateOffsetStr, minutesToHHMM, roundToStep, describeNotificationRow, isPastSchedule, SCHEDULE_STEP_MIN, type StatusIconKind } from '@/lib/notifications/scheduling';
import { BROADCAST_TEMPLATES, SURVEY_PREVIEW_BODY_HE, workoutReminder, type BroadcastTemplateKey } from '@/lib/notifications/broadcast-templates';
import { TrackChoice } from '@/components/academy/TrackChoice';
import { audienceOf, type TrackChoice as TrackChoiceValue } from '@/lib/academy/track-audience';
import { personMatches } from '@/lib/search/match';

interface Group { id: string; name: string; }
interface Athlete { id: string; name: string; email: string; isAcademy?: boolean; }

// Preset categories that pre-fill the compose form so the admin doesn't type
// everything each time. The he+en text they fill in is BROADCAST_TEMPLATES, so
// each athlete gets their language.
const TEMPLATES: { key: BroadcastTemplateKey; icon: typeof Activity }[] = [
  { key: 'workout', icon: Activity },
  { key: 'race', icon: Trophy },
  { key: 'event', icon: CalendarDays },
  { key: 'announce', icon: Megaphone },
  { key: 'academy', icon: GraduationCap },
  { key: 'perk', icon: Gift },
  { key: 'photos', icon: Camera },
];

function nowTimeStr(): string {
  const d = new Date();
  // Round UP, not to nearest — a default has to still be in the future.
  return minutesToHHMM(Math.ceil((d.getHours() * 60 + d.getMinutes() + 1) / SCHEDULE_STEP_MIN) * SCHEDULE_STEP_MIN);
}
// Days from today; each one's label is notificationCenter.quickDays.d{days}.
const QUICK_SCHEDULE_DAYS = [0, 1, 2, 3, 4, 7];

// `name` is '' when the plan gives the day none — the fallback word is picked
// where it is shown (UI language) or sent (workoutReminder).
interface UpcomingWorkout { dayOfWeek: number; name: string; type: string; }
interface SurveyRow {
  id: string;
  question_he: string;
  options_he: string[];
  counts: number[];
  totalResponses: number;
  created_at: string;
}
interface NotificationRow {
  id: string;
  title_he: string; body_he: string;
  title_en: string | null; body_en: string | null;
  audience_type: string; audience_id: string | null;
  schedule_type: string; scheduled_at: string | null;
  recur_interval: number | null; recur_unit: string | null;
  next_run_at: string | null; status: string;
  last_sent_at: string | null; sent_count: number; created_at: string;
}

// Tap the row → action sheet, exact composition as the Athletes page (the
// app-wide reference for this pattern, src/app/dashboard/athletes/page.tsx):
// a plain Sheet titled with the item, an InsetSection of action InsetRows,
// destructive one behind ConfirmSheet. Replaces two bare icon buttons that
// used to fire delete/cancel straight from the row with zero confirmation.
/** The inbox shows the sent rows themselves, so a deleted one leaves everybody's. */
const DELETE_ASK = { sent: 'deleteAskSent', recurring: 'deleteAskRecurring', scheduled: 'deleteAskScheduled', cancelled: 'deleteAskCancelled' } as const satisfies Record<StatusIconKind, string>;

function NotificationRowView({ n, onCancel, onRemove }: {
  n: NotificationRow;
  onCancel: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const t = useTranslations('notificationCenter');
  const [actionsOpen, setActionsOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const { statusText, audienceText, iconKind, iconBg } = describeNotificationRow(n);
  const ICON_BY_KIND: Record<StatusIconKind, typeof CheckCircle> = { sent: CheckCircle, cancelled: X, recurring: Repeat, scheduled: Clock };
  const Icon = ICON_BY_KIND[iconKind];

  return (
    <>
      <InsetRow
        icon={Icon}
        iconBg={iconBg}
        label={n.title_he}
        labelClamp
        sublabel={n.body_he}
        sublabelClamp
        // Under the text, not as the row's value: the value never shrinks, so
        // "every week · everyone" left a long title 119px on a 375 phone.
        meta={<span className="text-xs text-ink-500">{statusText} · {audienceText}</span>}
        onClick={() => setActionsOpen(true)}
      />

      <Sheet open={actionsOpen} onOpenChange={setActionsOpen} title={n.title_he}>
        <InsetSection>
          {n.status === 'scheduled' && (
            <InsetRow
              icon={Clock}
              iconBg="bg-band-3"
              label={t('cancelSchedule')}
              onClick={() => { setActionsOpen(false); onCancel(n.id); }}
            />
          )}
          <InsetRow
            icon={Trash2}
            iconBg="bg-accent-red"
            label={t('delete')}
            danger
            onClick={() => { setActionsOpen(false); setConfirmDeleteOpen(true); }}
          />
        </InsetSection>
      </Sheet>

      <ConfirmSheet
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title={t('deleteTitle')}
        description={t(DELETE_ASK[iconKind], { title: n.title_he })}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={() => onRemove(n.id)}
      />
    </>
  );
}

export function NotificationCenter() {
  const t = useTranslations('notificationCenter');
  const tCommon = useTranslations('common');
  const tTrack = useTranslations('trackChoice');
  const tDoubt = useTranslations('publish'); // the one "no answer" sentence
  /** What got no answer is looked for, now and before the next press: a second one reaches everybody again. */
  const sendingMessage = useRef(saveOrFind<true>());
  const sendingSurvey = useRef(saveOrFind<true>());
  const tWeek = useTranslations('weekSetup');
  // Group list for the "send to group" picker. Same SWR key the Header uses on
  // every screen, so opening this panel doesn't re-run the groups+athletes join.
  const { data: groupsData } = useApi<{ groups?: Group[] }>('/api/groups');
  const groups: Group[] = (groupsData?.groups || []).map(g => ({ id: g.id, name: g.name }));
  const [athletes, setAthletes] = useState<Athlete[]>([]);
  const [list, setList] = useState<NotificationRow[]>([]);
  const [surveys, setSurveys] = useState<SurveyRow[]>([]);
  /** The polls were read and who answered them was not: no numbers. */
  const [answersUnread, setAnswersUnread] = useState(false);
  const tLoad = useTranslations('loadError');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // After a send: the feed post is wider than who was picked (lib/publish/reach). Stays until the next message.
  const [sentNotice, setSentNotice] = useState<string | null>(null);
  const [listFailed, setListFailed] = useState(false);


  // compose sheet
  const [composeOpen, setComposeOpen] = useState(false);
  const [confirmSendOpen, setConfirmSendOpen] = useState(false);
  const [athletePickerOpen, setAthletePickerOpen] = useState(false);
  const [athleteSearch, setAthleteSearch] = useState('');
  // 'message' = the existing push-notification flow; 'survey' = a question
  // with options that athletes answer in-app, not just a one-way push.
  const [composeMode, setComposeMode] = useState<'message' | 'survey'>('message');
  const [surveyQuestionHe, setSurveyQuestionHe] = useState('');
  const [surveyQuestionEn, setSurveyQuestionEn] = useState('');
  const [surveyOptionsHe, setSurveyOptionsHe] = useState(['', '']);
  const [surveyOptionsEn, setSurveyOptionsEn] = useState(['', '']);

  // compose form
  const [titleHe, setTitleHe] = useState('');
  const [bodyHe, setBodyHe] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [bodyEn, setBodyEn] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const imageFileRef = useRef<HTMLInputElement>(null);
  const [audienceType, setAudienceType] = useState<'all' | 'academy' | 'group' | 'athlete'>('all');
  const [track, setTrack] = useState<TrackChoiceValue>('all');
  const [audienceId, setAudienceId] = useState('');
  const [scheduleType, setScheduleType] = useState<'now' | 'once_at' | 'recurring'>('now');
  // Where a tap lands. 'tour' is the release push: the feed opens the What's new
  // tour on any device (lib/whats-new/evening.ts TOUR_PARAM), so it is offered
  // only once the release is out.
  const [opens, setOpens] = useState<'app' | 'tour'>('app');
  const [scheduledAt, setScheduledAt] = useState('');
  const [recurInterval, setRecurInterval] = useState(1);
  const [recurUnit, setRecurUnit] = useState<'day' | 'week'>('week');
  const [upcoming, setUpcoming] = useState<UpcomingWorkout[]>([]);
  const [weekUnread, setWeekUnread] = useState(false);

  const applyTemplate = (key: BroadcastTemplateKey) => {
    const tpl = BROADCAST_TEMPLATES[key];
    setTitleHe(tpl.titleHe); setBodyHe(tpl.bodyHe);
    setTitleEn(tpl.titleEn); setBodyEn(tpl.bodyEn);
    setMsg(null);
  };

  // Pre-fill a reminder for a specific upcoming workout, scheduled to that day.
  const remindWorkout = (w: UpcomingWorkout) => {
    const tpl = workoutReminder(w.dayOfWeek, w.name);
    setTitleHe(tpl.titleHe);
    setBodyHe(tpl.bodyHe);
    setTitleEn(tpl.titleEn);
    setBodyEn(tpl.bodyEn);
    setAudienceType('all');
    setAudienceId('');
    // Auto-target that weekday: compute its date within the current plan week.
    const weekStart = new Date(getPlanWeekStart(new Date()));
    weekStart.setDate(weekStart.getDate() + w.dayOfWeek);
    weekStart.setHours(7, 0, 0, 0); // default morning reminder
    if (weekStart.getTime() > Date.now()) {
      setScheduleType('once_at');
      // datetime-local wants local YYYY-MM-DDTHH:mm
      const pad = (n: number) => String(n).padStart(2, '0');
      setScheduledAt(`${weekStart.getFullYear()}-${pad(weekStart.getMonth() + 1)}-${pad(weekStart.getDate())}T07:00`);
    } else {
      setScheduleType('now');
    }
    setMsg(t('readyToSend'));
  };

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      // The server identifies the approver from the session, so there's no
      // longer a localStorage email to race with the mount effect.
      const res = await fetch('/api/notifications', { headers: await bearerHeaders(false) });
      const data = await res.json();
      setList(data.notifications || []);
    } catch { /* noop */ }
    setLoading(false);
  }, []);

  const loadSurveys = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/surveys', { headers: await bearerHeaders() });
      const data = await res.json();
      setSurveys(data.surveys || []);
      setAnswersUnread(data.answersRead === false);
    } catch { /* noop */ }
  }, []);

  const loadWeek = useCallback(() => {
    // This week's upcoming workouts (from the plan) for one-tap reminders.
    // Session-gated now (requireMember), so this needs the bearer header — the
    // same treatment /api/admin/users gets above.
    apiHeaders().then(h => fetch('/api/dashboard/weekly', { headers: h })).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); }).then(d => {
      setWeekUnread(false);
      // Filtered by DATE against the week the endpoint returned, not by
      // `dayOfWeek >= today's weekday`. That comparison assumed the returned week
      // is the current one: after Saturday 20:00 the endpoint serves NEXT week, so
      // on a Sunday it offered "send a reminder about Sunday" for a session already
      // seven days gone, and every earlier day of the previewed week vanished from
      // the list. ISO date strings compare correctly as plain strings.
      const weekStart: string | null = d?.hasPlan ? d.currentWeekStart : null;
      if (!weekStart) { setUpcoming([]); return; }
      const todayKey = israelToday();
      const days = (d?.dailyDistances || []).filter(
        (x: any) => x.max > 0 && planDayKey(weekStart, x.dayOfWeek) >= todayKey,
      );
      setUpcoming(days.map((x: any) => ({
        dayOfWeek: x.dayOfWeek,
        name: x.sessions?.[0]?.name || x.type || '',
        type: x.type || '',
      })));
    }).catch(() => setWeekUnread(true)); // not read is not "no plan"
  }, []);

  useEffect(() => {
    apiHeaders().then(h => fetch('/api/admin/users', { headers: h })).then(r => r.ok ? r.json() : null).then(d => {
      if (d?.users) setAthletes(d.users.map((u: any) => ({ id: u.id, name: u.name, email: u.email, isAcademy: u.isAcademy === true })));
    }).catch(() => {});
    loadWeek();
    loadList();
    loadSurveys();
  }, [loadList, loadSurveys, loadWeek]);

  const reset = () => {
    setTitleHe(''); setBodyHe(''); setTitleEn(''); setBodyEn(''); setOpens('app');
    setImageUrl(''); setImageError(null);
    setAudienceType('all'); setAudienceId(''); setTrack('all');
    setScheduleType('now'); setScheduledAt(''); setRecurInterval(1); setRecurUnit('week');
    setComposeMode('message');
    setSurveyQuestionHe(''); setSurveyQuestionEn('');
    setSurveyOptionsHe(['', '']); setSurveyOptionsEn(['', '']);
    setMsg(null);
  };

  const uploadImage = async (file: File) => {
    setUploadingImage(true);
    setImageError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      // No Content-Type — fetch has to set the multipart boundary itself.
      const res = await fetch('/api/admin/notifications/image', {
        method: 'POST',
        headers: await bearerHeaders(false),
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || t('errUpload'));
      setImageUrl(data.url);
    } catch (err: any) {
      setImageError(err.message || t('errUpload'));
    } finally {
      setUploadingImage(false);
    }
  };

  const submitSurvey = async () => {
    const cleanOptionsHe = surveyOptionsHe.map((o) => o.trim()).filter(Boolean);
    if (!surveyQuestionHe.trim()) { setMsg(t('errSurveyQuestion')); return; }
    if (cleanOptionsHe.length < 2) { setMsg(t('errSurveyOptions')); return; }
    if ((audienceType === 'group' || audienceType === 'athlete') && !audienceId) { setMsg(t('errAudience')); return; }

    setSending(true); setMsg(null);
    try {
      const headers = await bearerHeaders();
      const pressedAt = Date.now();
      const body = {
        question_he: surveyQuestionHe,
        question_en: surveyQuestionEn || null,
        options_he: cleanOptionsHe,
        options_en: surveyOptionsEn.map((o) => o.trim()).filter(Boolean),
        audience_type: audienceType === 'academy' ? audienceOf(track) : audienceType,
        audience_id: audienceType === 'all' || audienceType === 'academy' ? null : audienceId,
      };
      const saved = await sendingSurvey.current.save({
        key: JSON.stringify(body),
        send: () => fetch('/api/admin/surveys', { method: 'POST', headers, body: JSON.stringify(body) }),
        find: () => findSurvey(body, pressedAt),
      });
      // The composer stays with what was written; the list below shows it if it did go out.
      if (saved.state === 'unclear') { setMsg(tDoubt('noAnswer')); loadSurveys(); return; }
      if (saved.state === 'refused') throw new Error(saved.body.message || saved.body.error || 'Failed');
      reset();
      setComposeOpen(false);
      loadSurveys();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setSending(false);
    }
  };

  const submit = async () => {
    if (composeMode === 'survey') { await submitSurvey(); return; }
    if (!titleHe.trim() || !bodyHe.trim()) { setMsg(t('errTitleBody')); return; }
    if ((audienceType === 'group' || audienceType === 'athlete') && !audienceId) { setMsg(t('errAudience')); return; }
    if ((scheduleType === 'once_at' || scheduleType === 'recurring') && !scheduledAt) {
      setMsg(t('errDateTime')); return;
    }
    if ((scheduleType === 'once_at' || scheduleType === 'recurring') && isPastSchedule(new Date(scheduledAt).toISOString(), Date.now())) {
      setMsg(t('errPastTime')); return;
    }
    setSending(true); setMsg(null);
    try {
      const headers = await bearerHeaders();
      const pressedAt = Date.now();
      const body = {
        title_he: titleHe, body_he: bodyHe,
        title_en: titleEn || null, body_en: bodyEn || null,
        image_url: imageUrl || null,
        ...(EVENING_OPEN && opens === 'tour' ? { url: `/feed?${TOUR_PARAM}=${TOUR_VALUE}` } : {}),
        audience_type: audienceType === 'academy' ? audienceOf(track) : audienceType,
        audience_id: audienceType === 'all' || audienceType === 'academy' ? null : audienceId,
        schedule_type: scheduleType,
        scheduled_at: scheduleType === 'now' ? null : new Date(scheduledAt).toISOString(),
        recur_interval: scheduleType === 'recurring' ? recurInterval : null,
        recur_unit: scheduleType === 'recurring' ? recurUnit : null,
      };
      const saved = await sendingMessage.current.save({
        key: JSON.stringify(body),
        send: () => fetch('/api/notifications', { method: 'POST', headers, body: JSON.stringify(body) }),
        find: () => findBroadcast(body, pressedAt),
      });
      // The composer stays with what was written; the list below shows it if it did go out.
      if (saved.state === 'unclear') { setMsg(tDoubt('noAnswer')); loadList(); return; }
      if (saved.state === 'refused') throw new Error(saved.body.message || saved.body.error || 'Failed');
      const notice = (saved.body as { notice?: unknown } | undefined)?.notice;
      reset();
      setComposeOpen(false);
      setSentNotice(typeof notice === 'string' ? notice : null);
      loadList();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setSending(false);
    }
  };

  const remove = async (id: string) => {
    setListFailed(false);
    const res = await fetch(`/api/notifications?id=${id}`, { method: 'DELETE', headers: await bearerHeaders(false) }).catch(() => null);
    if (!res?.ok) setListFailed(true);
    loadList();
  };
  const cancel = async (id: string) => {
    setListFailed(false);
    const res = await fetch('/api/notifications', {
      method: 'PUT',
      headers: await bearerHeaders(),
      body: JSON.stringify({ id, status: 'cancelled' }),
    }).catch(() => null);
    // It went out before the tap (409): say so, the list below then shows it as sent.
    const said = res?.status === 409 ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
    setSentNotice(said ?? null);
    if (!res?.ok && !said) setListFailed(true); // not cancelled: it will still go out
    loadList();
  };

  const inputCls = 'w-full bg-page/50 border border-page rounded-lg px-3 py-2.5 text-base text-ink-700 placeholder-ink-400 focus:outline-none focus:ring-2 focus:ring-brand-600';

  const selectedAthlete = athletes.find(a => a.id === audienceId);
  const academyCount = athletes.filter(a => a.isAcademy).length;
  const selectedAthleteName = selectedAthlete?.name;
  const filteredAthletes = athletes.filter(a => personMatches(a.name, athleteSearch, a.email));

  // Scheduled vs. past — same grouping regardless of who it went to (all /
  // group / one athlete all mix together within each section, same as before).
  const scheduledList = list.filter(n => n.status === 'scheduled');
  const pastList = list.filter(n => n.status !== 'scheduled');

  const selectedGroupName = groups.find(g => g.id === audienceId)?.name;
  const audienceSummary =
    audienceType === 'all' ? t('summaryAll')
    : audienceType === 'academy' ? (track === 'all' ? t('summaryAcademy') : tTrack(track))
    : audienceType === 'group' ? (selectedGroupName ? t('summaryGroup', { name: selectedGroupName }) : t('summaryGroupUnknown'))
    : (selectedAthleteName || t('summaryAthleteUnknown'));
  const confirmDescription = composeMode === 'survey'
    ? t('confirmSurvey', { audience: audienceSummary })
    : t(scheduleType === 'now' ? 'confirmMessageNow' : 'confirmMessageScheduled', { audience: audienceSummary });
  const dayNames = tCommon.raw('dayNames') as string[];

  // scheduledAt stays one 'YYYY-MM-DDTHH:mm' string (what the API + remindWorkout
  // already expect) — day and hour are just two views onto it, so quick-pick
  // chips can set the date half without touching whatever hour was chosen.
  const [schedDate, schedTime] = scheduledAt ? scheduledAt.split('T') : ['', ''];
  // Today's default has to be "now" — a fixed morning hour could already be in
  // the past by the time someone picks "today". Any other day is guaranteed to
  // be in the future regardless, so a plain morning default is fine there.
  const setSchedDate = (d: string) =>
    setScheduledAt(`${d}T${schedTime || (d === dateOffsetStr(0) ? nowTimeStr() : '07:00')}`);
  const setSchedTime = (time: string) => setScheduledAt(`${schedDate || dateOffsetStr(0)}T${roundToStep(time)}`);

  // Mirrors exactly what the service worker renders (src/app/sw.ts): app icon
  // fallback unless an image was attached (then icon+image both use it,
  // matching sw.ts's push handler), title/body verbatim. Surveys always push
  // the fixed "tap to answer" body — the question text itself only becomes
  // the title (see /api/admin/surveys route).
  const previewTitle = (composeMode === 'survey' ? surveyQuestionHe : titleHe).trim() || t('previewTitle');
  const previewBody = composeMode === 'survey' ? SURVEY_PREVIEW_BODY_HE : (bodyHe.trim() || t('previewBody'));
  // Surveys go out through /api/admin/surveys, which has no image_url field at
  // all — an image attached while composing a plain message (then switching
  // to survey mode without clearing it) can never actually be delivered, so
  // the preview must not show it here even though `imageUrl` is still set
  // (kept in state so switching back to message mode doesn't lose it).
  const previewImageUrl = composeMode === 'survey' ? '' : imageUrl;
  const notifPreview = (
    <div>
      <label className="text-xs font-semibold text-ink-400 mb-1.5 block">{t('preview')}</label>
      <div className="rounded-2xl bg-white shadow-lg border border-black/5 overflow-hidden" dir="rtl">
        <div className="p-3 flex items-start gap-2.5">
          <img src={previewImageUrl || '/images/icon-192.png'} alt="" className="w-9 h-9 rounded-[10px] shrink-0 object-cover" />
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2 mb-0.5">
              <span className="text-3xs font-bold text-ink-400 uppercase tracking-wide">Madregot</span>
              <span className="text-3xs text-ink-400">{t('previewNow')}</span>
            </div>
            <p className="text-[13px] font-bold text-ink-900 truncate" dir="auto">{previewTitle}</p>
            <p className="text-[13px] text-ink-900 line-clamp-2" dir="auto">{previewBody}</p>
          </div>
        </div>
        {/* Expanded banner — only Chrome/Android renders `image` this large;
            iOS shows just the small icon above regardless. Shown here so the
            preview is honest about that platform gap rather than implying a
            richer result everywhere. */}
        {previewImageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={previewImageUrl} alt="" className="w-full max-h-40 object-cover border-t border-black/5" />
        )}
      </div>
    </div>
  );

  return (
    <div>
      {/* Landing — the notification list, with a "+" to drill into compose.
          Replaces the permanent desktop-style split-pane compose+list console:
          on mobile that collapsed into one giant stacked form with no
          navigation hierarchy or title bar. */}
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-bold text-ink-700">{t('title')}</h3>
        <Button onClick={() => { reset(); setSentNotice(null); setComposeOpen(true); }}>
          <Plus className="w-4 h-4" />
          {t('sendNotification')}
        </Button>
      </div>
      {sentNotice && <p role="status" className="mb-4 rounded-[14px] bg-card px-3 py-2.5 text-13 font-bold text-ink-700">{sentNotice}</p>}
      {listFailed && <SaveFailed action className="mb-4 px-1" />}

      {loading ? (
        <SkeletonList count={4} />
      ) : list.length === 0 ? (
        <EmptyState icon={Bell} title={t('empty')} />
      ) : (
        <div className="space-y-5">
          {/* Grouped by status, not by who it's going to — "all"/group/one
              athlete all mix together within each group, same as scheduling
              already treats them, just no longer jumbled together in one
              flat list regardless of whether they've fired yet. */}
          {scheduledList.length > 0 && (
            <InsetSection header={t('scheduled')}>
              {scheduledList.map(n => (
                <NotificationRowView key={n.id} n={n} onCancel={cancel} onRemove={remove} />
              ))}
            </InsetSection>
          )}
          {pastList.length > 0 && (
            <InsetSection header={t('history')}>
              {pastList.map(n => (
                <NotificationRowView key={n.id} n={n} onCancel={cancel} onRemove={remove} />
              ))}
            </InsetSection>
          )}
        </div>
      )}

      {/* Surveys — a genuinely different kind from the push-only list above:
          each one collects athlete responses, so results (a per-option
          count) are shown inline instead of just a delivery status. */}
      {surveys.length > 0 && (
        <div className="mt-6">
          <h3 className="font-bold text-ink-700 mb-3 flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-brand-600" /> {t('surveys')}
          </h3>
          <div className="space-y-2">
            {surveys.map((s) => {
              const max = Math.max(1, ...s.counts);
              return (
                <div key={s.id} className="bg-page/40 rounded-xl border border-page/30 p-3">
                  <p className="text-sm font-semibold text-ink-700 mb-2" dir="auto">{s.question_he}</p>
                  {!answersUnread && <div className="space-y-1.5">
                    {s.options_he.map((opt, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <span className="text-xs text-ink-500 w-20 truncate shrink-0" dir="auto">{opt}</span>
                        <div className="flex-1 h-2 rounded-full bg-card overflow-hidden">
                          <div
                            className="h-full bg-brand-600 rounded-full"
                            style={{ width: `${((s.counts[i] || 0) / max) * 100}%` }}
                          />
                        </div>
                        <span className="text-xs text-ink-400 w-6 text-end shrink-0 tabular-nums">{s.counts[i] || 0}</span>
                      </div>
                    ))}
                  </div>}
                  <p className="text-2xs text-ink-400 mt-2">{answersUnread ? tLoad('title') : t('surveyResponses', { count: s.totalResponses })}</p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Compose — a bottom sheet instead of a permanently-rendered pane. */}
      <Sheet open={composeOpen} onOpenChange={setComposeOpen} title={t('sendNotification')}>
        <SegmentedControl
          className="mb-3"
          value={composeMode}
          onChange={(v) => { setComposeMode(v); setMsg(null); }}
          options={[
            { value: 'message', icon: Megaphone, label: t('modeMessage') },
            { value: 'survey', icon: HelpCircle, label: t('modeSurvey') },
          ]}
        />

        {composeMode === 'message' && (
          <>
            {/* Category templates — one tap pre-fills the message */}
            <div className="flex flex-wrap gap-2 mb-3">
              {TEMPLATES.map(tpl => {
                const Icon = tpl.icon;
                return (
                  <button key={tpl.key} onClick={() => applyTemplate(tpl.key)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-page/40 hover:bg-ink-300/40 text-ink-700 text-xs font-semibold transition" dir="rtl">
                    <Icon className="w-3.5 h-3.5 text-brand-600" /> {t(`templates.${tpl.key}`)}
                  </button>
                );
              })}
            </div>

            {/* Future workouts — one-tap reminder, auto-dated */}
            <div className="mb-3 rounded-xl bg-page/40 border border-page/40 p-2.5">
              <p className="text-2xs font-bold text-ink-400 mb-1.5" dir="rtl">{t('upcomingWorkouts')}</p>
              {upcoming.length > 0 ? (
                <div className="space-y-1">
                  {upcoming.map(w => (
                    <button key={w.dayOfWeek} onClick={() => remindWorkout(w)}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-card/60 hover:bg-page transition text-start" dir="rtl">
                      <span className="text-xs text-ink-700 truncate">{t('dayName', { day: dayNames[w.dayOfWeek] })} · {w.name || t('workoutFallback')}</span>
                      <span className="text-3xs font-bold text-brand-600 shrink-0">{t('sendReminder')}</span>
                    </button>
                  ))}
                </div>
              ) : weekUnread ? (
                <PartialNote onRetry={loadWeek} text={tWeek('loadFailed')} />
              ) : (
                <div className="flex items-center justify-between gap-2 px-1 py-1.5" dir="rtl">
                  <span className="text-xs text-ink-400">{t('noPlan')}</span>
                  <a href="/dashboard/program" className="text-3xs font-bold text-brand-600 shrink-0">{t('addPlan')}</a>
                </div>
              )}
            </div>
          </>
        )}

        {/* תוכן — one visually distinct card per mode, instead of a
            continuous scroll of bare labeled inputs. */}
        <div className="rounded-2xl bg-page/40 border border-page/40 p-3 space-y-3 mb-3">
          <p className="text-2xs font-bold text-ink-400 uppercase tracking-wide" dir="rtl">{t('content')}</p>
          {composeMode === 'message' ? (
            <>
              <div>
                <label className="text-xs font-semibold text-ink-400">{t('titleHe')}</label>
                <input dir="rtl" value={titleHe} onChange={e => setTitleHe(e.target.value)} className={inputCls} placeholder={t('titleHePlaceholder')} />
              </div>
              <div>
                <label className="text-xs font-semibold text-ink-400">{t('bodyHe')}</label>
                <textarea aria-label={t('bodyHePlaceholder')} dir="rtl" value={bodyHe} onChange={e => setBodyHe(e.target.value)} rows={2} className={inputCls} placeholder={t('bodyHePlaceholder')} />
              </div>
              <div>
                <label className="text-xs font-semibold text-ink-400 mb-1.5 block" dir="rtl">{t('image')}</label>
                <input
                  ref={imageFileRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={e => { const f = e.target.files?.[0]; if (f) uploadImage(f); }}
                />
                {imageUrl ? (
                  <div className="flex items-center gap-2" dir="rtl">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={imageUrl} alt="" className="w-12 h-12 rounded-lg object-cover shrink-0" />
                    <button
                      onClick={() => setImageUrl('')}
                      className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-accent-red hover:text-accent-red active:text-accent-red bg-card/60 hover:bg-page transition"
                    >
                      <X className="w-3.5 h-3.5" /> {t('removeImage')}
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => imageFileRef.current?.click()}
                    disabled={uploadingImage}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-sm font-medium text-brand-600 bg-brand-600/10 hover:bg-brand-600/20 transition disabled:opacity-50"
                  >
                    {uploadingImage ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}
                    {uploadingImage ? t('uploading') : t('addImage')}
                  </button>
                )}
                {imageError && <p className="text-xs text-accent-red mt-1.5" dir="rtl">{imageError}</p>}
              </div>
              {notifPreview}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-ink-400">Title (English)</label>
                  <input value={titleEn} onChange={e => setTitleEn(e.target.value)} className={inputCls} placeholder="optional" />
                </div>
                <div>
                  <label className="text-xs font-semibold text-ink-400">Body (English)</label>
                  <input value={bodyEn} onChange={e => setBodyEn(e.target.value)} className={inputCls} placeholder="optional" />
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="text-xs font-semibold text-ink-400">{t('surveyQuestionHe')}</label>
                <input dir="rtl" value={surveyQuestionHe} onChange={e => setSurveyQuestionHe(e.target.value)} className={inputCls} placeholder={t('surveyQuestionHePlaceholder')} />
              </div>
              <div>
                <label className="text-xs font-semibold text-ink-400">{t('surveyOptionsHe')}</label>
                <div className="space-y-2 mt-1">
                  {surveyOptionsHe.map((opt, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <input
                        dir="rtl"
                        value={opt}
                        onChange={e => setSurveyOptionsHe(surveyOptionsHe.map((o, j) => j === i ? e.target.value : o))}
                        className={inputCls}
                        placeholder={t('surveyOption', { n: i + 1 })}
                      />
                      {surveyOptionsHe.length > 2 && (
                        <button
                          type="button"
                          onClick={() => setSurveyOptionsHe(surveyOptionsHe.filter((_, j) => j !== i))}
                          className="min-h-[44px] min-w-[44px] flex items-center justify-center text-ink-400 hover:text-accent-red active:text-accent-red shrink-0"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => setSurveyOptionsHe([...surveyOptionsHe, ''])}
                    className="flex items-center gap-1.5 text-xs font-semibold text-brand-600 hover:text-brand-700"
                  >
                    <Plus className="w-3.5 h-3.5" /> {t('addOption')}
                  </button>
                </div>
              </div>
              {notifPreview}
              <div>
                <label className="text-xs font-semibold text-ink-400">Question (English, optional)</label>
                <input value={surveyQuestionEn} onChange={e => setSurveyQuestionEn(e.target.value)} className={inputCls} placeholder="optional" />
                {surveyQuestionEn.trim() && (
                  <div className="space-y-2 mt-2">
                    {surveyOptionsHe.map((_, i) => (
                      <input
                        key={i}
                        value={surveyOptionsEn[i] || ''}
                        onChange={e => {
                          const next = [...surveyOptionsEn];
                          next[i] = e.target.value;
                          setSurveyOptionsEn(next);
                        }}
                        className={inputCls}
                        placeholder={`Option ${i + 1} (English)`}
                      />
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="space-y-3">
          {/* קהל יעד — segmented control + contextual picker */}
          <div className="rounded-2xl bg-page/40 border border-page/40 p-3">
            <label className="text-xs font-semibold text-ink-400">{t('audience')}</label>
            <SegmentedControl
              className="mt-1.5"
              value={audienceType}
              onChange={(v) => { setAudienceType(v); setAudienceId(''); setTrack('all'); }}
              options={[
                // Four segments on a phone: words only, the icons pushed "כל הרצים" out.
                { value: 'all', label: t('audienceAll') },
                { value: 'academy', label: t('audienceAcademy') },
                { value: 'group', label: t('audienceGroup') },
                { value: 'athlete', label: t('audienceAthlete') },
              ]}
            />
            {audienceType === 'academy' && <TrackChoice value={track} onChange={setTrack} />}
            {audienceType === 'academy' && track === 'all' && (
              <span className="text-xs font-semibold text-[#0B6B35] mt-2 block" dir="rtl">
                {academyCount > 0 ? t('academyCount', { count: academyCount }) : t('academyEmpty')}
              </span>
            )}
            {audienceType === 'group' && (
              groups.length > 0 ? (
                <SegmentedControl
                  className="mt-2"
                  value={audienceId}
                  onChange={setAudienceId}
                  options={groups.map(g => ({ value: g.id, label: g.name }))}
                />
              ) : (
                <span className="text-xs text-ink-400 mt-2 block" dir="rtl">{t('noGroups')}</span>
              )
            )}
            {audienceType === 'athlete' && (
              <button
                type="button"
                onClick={() => setAthletePickerOpen(true)}
                className={cn(inputCls, 'mt-2 flex items-center justify-between text-start')}
                dir="rtl"
              >
                {selectedAthlete ? (
                  <span className="flex flex-col items-start">
                    <span className="text-ink-700">{selectedAthlete.name}</span>
                    <span className="text-2xs text-ink-400" dir="ltr">{selectedAthlete.email}</span>
                  </span>
                ) : (
                  <span className="text-ink-400">{t('pickAthletePlaceholder')}</span>
                )}
              </button>
            )}
          </div>

          {composeMode === 'message' && EVENING_OPEN && (
            <div className="rounded-2xl bg-page/40 border border-page/40 p-3">
              <label className="text-xs font-semibold text-ink-400">{t('opens')}</label>
              <SegmentedControl
                className="mt-1.5"
                value={opens}
                onChange={setOpens}
                options={[
                  { value: 'app', label: t('opensApp') },
                  { value: 'tour', label: t('opensTour') },
                ]}
              />
              {opens === 'tour' && (
                <span className="text-xs text-ink-400 mt-2 block" dir="rtl">
                  {t('opensTourHint')}
                </span>
              )}
            </div>
          )}

          {/* תזמון — surveys always send immediately (no separate cron path
              for one notification kind); scheduling only applies to regular
              messages. */}
          {composeMode === 'message' && (
            <div className="rounded-2xl bg-page/40 border border-page/40 p-3 space-y-2">
              <div>
                <label className="text-xs font-semibold text-ink-400">{t('schedule')}</label>
                <SegmentedControl
                  className="mt-1"
                  value={scheduleType}
                  onChange={setScheduleType}
                  options={[
                    { value: 'now', label: t('scheduleNow') },
                    { value: 'once_at', label: t('scheduleOnce') },
                    { value: 'recurring', label: t('scheduleRecurring') },
                  ]}
                />
              </div>
              {(scheduleType === 'once_at' || scheduleType === 'recurring') && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_SCHEDULE_DAYS.map(days => {
                      const targetDate = dateOffsetStr(days);
                      const active = schedDate === targetDate;
                      return (
                        <button
                          key={days}
                          type="button"
                          onClick={() => setSchedDate(targetDate)}
                          className={cn(
                            'px-2.5 py-1.5 rounded-lg text-xs font-semibold transition',
                            active ? 'bg-brand-600 text-white' : 'bg-page/40 text-ink-500 hover:bg-ink-300/40'
                          )}
                        >
                          {t(`quickDays.d${days}`)}
                        </button>
                      );
                    })}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input type="date" value={schedDate} onChange={e => setSchedDate(e.target.value)} className={inputCls} />
                    <input type="time" step={60} value={schedTime || ''} onChange={e => setSchedTime(e.target.value)} className={inputCls} />
                  </div>
                </div>
              )}
              {scheduleType === 'recurring' && (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-ink-400 shrink-0">{t('every')}</span>
                  <input
                    type="number"
                    min={1}
                    value={recurInterval}
                    onChange={e => {
                      // A plain number input's `min` attribute is only
                      // enforced on <form> submit, which this isn't — clamp
                      // by hand so an emptied field or "0"/negative value
                      // can't reach the server as a runaway interval.
                      const n = Math.floor(Number(e.target.value));
                      setRecurInterval(Number.isFinite(n) && n >= 1 ? n : 1);
                    }}
                    className="w-20 bg-page/50 border border-page rounded-lg px-3 py-2 text-ink-700"
                  />
                  <SegmentedControl<'day' | 'week'>
                    className="flex-1"
                    value={recurUnit}
                    onChange={setRecurUnit}
                    options={[
                      { value: 'day', label: t('unitDays') },
                      { value: 'week', label: t('unitWeeks') },
                    ]}
                  />
                </div>
              )}
            </div>
          )}

          {msg && <p className="text-sm text-brand-600">{msg}</p>}

          <button onClick={() => setConfirmSendOpen(true)} disabled={sending}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[48px] bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white font-bold rounded-lg transition">
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            {composeMode === 'survey' ? t('sendSurvey') : scheduleType === 'now' ? t('sendNow') : t('schedule')}
          </button>
        </div>
      </Sheet>

      {/* One more explicit tap before an actual send/schedule goes out — a
          broadcast to real people deserves a "are you sure", separate from
          (and no substitute for) the view-as read-only guard above. */}
      <ConfirmSheet
        open={confirmSendOpen}
        onOpenChange={setConfirmSendOpen}
        title={composeMode === 'survey' ? t('confirmSurveyTitle') : t('confirmMessageTitle')}
        description={confirmDescription}
        confirmLabel={composeMode === 'survey' ? t('confirmSurveySend') : scheduleType === 'now' ? t('sendNow') : t('schedule')}
        cancelLabel={t('cancel')}
        danger={false}
        onConfirm={submit}
      />

      {/* Athlete picker — a searchable bottom sheet, replacing the raw
          native <select> dropdown. */}
      <Sheet open={athletePickerOpen} onOpenChange={(o) => { setAthletePickerOpen(o); if (!o) setAthleteSearch(''); }} title={t('pickAthlete')}>
        <input aria-label={t('search')}
          value={athleteSearch}
          onChange={e => setAthleteSearch(e.target.value)}
          placeholder={t('search')}
          dir="rtl"
          className={cn(inputCls, 'mb-3')}
        />
        <div className="rounded-2xl bg-page/40 overflow-hidden divide-y divide-page/50 max-h-[50vh] overflow-y-auto">
          {filteredAthletes.map(a => (
            <InsetRow
              key={a.id}
              label={a.name}
              sublabel={a.email}
              onClick={() => { setAudienceId(a.id); setAthletePickerOpen(false); setAthleteSearch(''); }}
              trailing={a.id === audienceId ? <CheckCircle2 className="h-4 w-4 text-brand-600" /> : <span className="w-4 h-4" />}
            />
          ))}
          {filteredAthletes.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-ink-400" dir="rtl">{t('noResults')}</p>
          )}
        </div>
      </Sheet>

    </div>
  );
}

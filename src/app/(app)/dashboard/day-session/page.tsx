'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Banana, ChevronLeft, ChevronRight, CupSoda, Droplet, Footprints, Pencil, Plus, Watch, X, type LucideIcon } from 'lucide-react';
import { apiHeaders, useApi } from '@/lib/api';
import { gotNoAnswer } from '@/lib/no-answer';
import { addDaysToDateStr, cn, israelNow, israelToday } from '@/lib/utils';
import { LoadError, Switch } from '@/components/ui';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import {
  BarButton, CARD, FlowOverlay, FlowScreen, PrimaryButton, RICH, SectionLabel, kmText,
} from '@/components/academy/book/ui';
import { WorkoutEditorPanel } from '@/components/WorkoutEditor';
import { ProfileStrip, WorkoutLines } from '@/components/day-session/WorkoutLines';
import { DAY_SESSION_FOR_ALL } from '@/lib/day-session/flag';
import { daySessionExitTarget } from '@/lib/day-session/exit';
import {
  defaultPushCopy, MAX_DESCRIPTION, MAX_PUSH_BODY, MAX_PUSH_TITLE, MAX_TITLE, numberRuns, parseWorkout, totalsOf, NUTRITION_WHENS,
  type DaySession, type NutritionLine, type NutritionWhen,
} from '@/lib/day-session/model';
import { hasRunning, workoutTitle } from '@/lib/day-session/workout';
import { WatchChoose, WatchTrack, useRoster, useWatchTrack } from '@/components/day-session/WatchSend';
import { countsOf } from '@/lib/day-session/watch-status';
import { WatchNotes } from '@/components/WatchNotes';
import { SessionList } from '@/components/day-session/SessionList';
import { packPace, paceRangeText } from '@/lib/plans/session-profile';
import { InlineIcon } from '@/components/ui/InlineIcon';
import { useConfirm } from '@/components/ui/ConfirmStrip';

// ── "אימון ליום אחד" — the coach's form (mockup manual-day-workout, phones 1 and 2) ──────
//
// Phone 1: when (מחר by default), the hour and the place, the session typed the way it goes
// into WhatsApp with "הבנתי כך" under it — the club's notation, a pace per pack written
// `3:15 (3:25) ((3:35))` and a range `4:40 - 5:15` (lib/day-session/workout.ts). Phone 2:
// the nutrition for this session only — before / during / after, free text — and how it
// goes out.
//
// Two ways to fill the workout: "לכתוב במשפט" (the sentence → "הבנתי כך", then "✎ לערוך")
// or "להכניס ידנית" (from an empty list). Both edit in the PLANNER's own editor
// (WorkoutEditorPanel), so every option the planner has is here: pace per pack, ranges,
// time / distance / lap, repeat blocks, notes, duplicate, drag, undo. Once edited, the
// EDITED steps are what is sent and stored — the sentence is kept only as the coach's own
// words. The title follows the session until the coach writes his own (here or in the
// editor's name field); "הערות לאימון" is free text for the card.
//
// Picking a date that already has a session loads it — its STORED steps, not a re-parse of
// its sentence — so the same form edits it and takes it off the feed. Gated by
// lib/day-session/model.ts; the route says 403 to anyone else.

const FOOD_ICON: Record<NutritionWhen, LucideIcon> = { before: Banana, during: Droplet, after: CupSoda };
const BLANK_FOOD: NutritionLine[] = NUTRITION_WHENS.map((when) => ({ when, text: '' }));

type Chip = 'today' | 'tomorrow' | 'dayAfter' | 'other';

/** Past midnight the session being written is the morning's, so "today" is the default until 05:00. */
const EARLY_HOURS = 5;
type Mode = 'text' | 'manual';

export default function DaySessionPage() {
  const t = useTranslations('daySession');
  const tDoubt = useTranslations('publish'); // the one "no answer" sentence
  const tc = useTranslations('common');
  const router = useRouter();
  const dayNames = tc.raw('dayNames') as string[];

  const today = israelToday();
  const [chip, setChip] = useState<Chip>(() => (israelNow().hour < EARLY_HOURS ? 'today' : 'tomorrow'));
  const [otherDate, setOtherDate] = useState(addDaysToDateStr(today, 2));
  const { ask, confirmUi } = useConfirm();
  const date = chip === 'today' ? today : chip === 'tomorrow' ? addDaysToDateStr(today, 1) : chip === 'dayAfter' ? addDaysToDateStr(today, 2) : otherDate;
  const whenText = (d: string) => (d === today ? t('today') : d === addDaysToDateStr(today, 1) ? t('tomorrow') : dateLabel(d));

  const { data: reminderCfg } = useApi<{ config?: { workoutHour?: number } }>('/api/reminder-config');
  const { data: loaded, error: loadError, mutate } = useApi<{ setup: boolean; session: DaySession | null; messageApproval?: 'needed' | 'unread'; messageWaits?: boolean; messageNotSent?: boolean }>(`/api/day-session?date=${date}`, { keepPreviousData: false });
  // ⌚ Edited since it went to the watches (mockup watch-update, 1): who holds the previous version.
  const { data: watchChanges, mutate: recheckChanges } = useApi<{ staleAthletes: string[] }>(`/api/watch/changes?date=${date}`);
  const staleOnWatch = watchChanges?.staleAthletes ?? [];
  // Where the send to the watches stands (api/day-session/watch); polls while it runs.
  const track = useWatchTrack(date);
  const trackCounts = track.data ? countsOf(track.data.runners) : null;
  const existing = loaded?.session ?? null;

  // The screen opens on the coach's sessions, each in its own box (SessionList).
  const [step, setStep] = useState<'list' | 1 | 2 | 'watch' | 'track'>('list');
  // The workout the planner's editor opened on, fixed for as long as it is open: the panel
  // resets its draft whenever this object changes.
  const [editing, setEditing] = useState<ParsedWorkout | null>(null);
  const [time, setTime] = useState('');
  const [place, setPlace] = useState('');
  const [mode, setMode] = useState<Mode>('text');
  const [text, setText] = useState('');
  // Null = the steps follow the sentence. Otherwise the editor's steps (or the stored ones).
  const [edited, setEdited] = useState<WorkoutStep[] | null>(null);
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [titleEditing, setTitleEditing] = useState(false);
  const [description, setDescription] = useState('');
  const [food, setFood] = useState<NutritionLine[]>(BLANK_FOOD);
  const [inFeed, setInFeed] = useState(true);
  const [notify, setNotify] = useState(true);
  const [toWatch, setToWatch] = useState(false);
  // "אימון איכות": people say whether they are coming. Off: a run on your own, no RSVP.
  const [quality, setQuality] = useState(false);
  const roster = useRoster();
  // The notification's text: null = the default, which follows the session.
  const [pushTitle, setPushTitle] = useState<string | null>(null);
  const [pushBody, setPushBody] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  // What the last send to the watches said of the runners' message (item 142).
  const [sentNote, setSentNote] = useState<{ messageWaits?: boolean; messageLost?: boolean } | null>(null);

  // What the form held when it was last filled, for which date, and which save of it that was.
  const fields = { time, place, mode, text, edited, title, titleTouched, description, food, inFeed, notify, quality, pushTitle, pushBody };
  const autoTime = useRef<string | null>(null);
  // The club's hour filled in by itself is not something the coach typed.
  const keyOf = (f: typeof fields) => JSON.stringify({ ...f, time: f.time === autoTime.current ? '' : f.time });
  const filled = useRef<{ key: string; date: string | null; seen: string | null }>({ key: '', date: null, seen: null });
  if (!filled.current.key) filled.current.key = keyOf(fields);
  // Refused: somebody else saved (or deleted) this date's session since the form was filled.
  const [changedTo, setChangedTo] = useState<{ session: DaySession | null } | null>(null);

  // A date with a session already: the form becomes that session.
  const fill = (s: DaySession | null) => {
    const next: typeof fields = s ? {
      ...fields,
      time: s.startTime || '', place: s.place || '', mode: s.quickText ? 'text' : 'manual', text: s.quickText, edited: s.steps,
      title: s.title, titleTouched: !!s.title && s.title !== workoutTitle(s.steps), description: s.description || '',
      food: s.nutrition.length ? s.nutrition : BLANK_FOOD, inFeed: !!s.publishedAt, notify: s.notify, quality: s.quality,
    } : {
      ...fields,
      text: '', place: '', food: BLANK_FOOD, inFeed: true, notify: true, quality: false,
      mode: 'text', edited: null, title: '', titleTouched: false, description: '',
    };
    setTime(next.time); setPlace(next.place); setMode(next.mode); setText(next.text); setEdited(next.edited);
    setTitle(next.title); setTitleTouched(next.titleTouched); setDescription(next.description); setFood(next.food);
    setInFeed(next.inFeed); setNotify(next.notify); setQuality(next.quality);
    setMessage(null);
    setChangedTo(null);
    filled.current = { key: keyOf(next), date, seen: s?.updatedAt ?? null };
  };

  // The date is read again on every return to the screen. What was typed for it stays: only another
  // date, or a form nobody touched, is filled from the answer.
  useEffect(() => {
    if (!loaded) return;
    const typed = !!editing || keyOf(fields) !== filled.current.key;
    if (typed && (filled.current.date === date || filled.current.date === null)) { filled.current.date = date; return; }
    fill(loaded.session);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, date]);

  // The club's practice hour as the default time, until the coach types one.
  useEffect(() => {
    const h = reminderCfg?.config?.workoutHour;
    if (time || existing || typeof h !== 'number') return;
    autoTime.current = `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
    setTime(autoTime.current);
  }, [reminderCfg, existing, time]);

  const parse = useMemo(() => parseWorkout(text), [text]);
  const check = [...new Set([...parse.noLength, ...parse.looks])];
  const steps = edited ?? (mode === 'text' ? parse.steps : []);
  const totals = steps.length ? totalsOf(steps) : null;
  const ready = steps.length > 0 && hasRunning(steps);
  // A sentence in doubt is not told to the club as it was read: the coach writes it another way, or looks at the steps.
  const doubt = mode === 'text' && !edited && steps.length > 0 && parse.ask;
  // What the doubt is about, in the coach's words.
  const doubtWhy = parse.unknown.length ? t('unknownWords', { text: parse.unknown[0] })
    : check.length ? t('checkWords', { text: check[0] })
      : parse.why?.code === 'packs' ? t('whyPacks', { text: parse.why.text })
        : parse.why?.code === 'number' ? t('whyNumber', { step: parse.why.step + 1 })
          : t('whyForm', { text: parse.why?.text ?? text });
  const autoTitle = steps.length ? workoutTitle(steps) : '';
  const shownTitle = titleTouched ? title : autoTitle;
  const pushDefault = defaultPushCopy({ date, steps, startTime: time || null, place: place || null, nutrition: food.filter((l) => l.text.trim()) }, today);

  // The planner's editor saves the whole workout: its steps, and its name as the title
  // when the coach changed it there.
  const doneEditing = (next: WorkoutStep[], name: string) => {
    setEdited(next);
    const nextAuto = workoutTitle(next);
    if (name.trim() && name.trim() !== shownTitle && name.trim() !== nextAuto) { setTitle(name.trim()); setTitleTouched(true); }
  };
  const openEditor = (from: WorkoutStep[] = steps) =>
    setEditing({ dayOfWeek: new Date(`${date}T12:00:00`).getDay(), name: shownTitle, steps: from });
  const pickMode = (next: Mode) => {
    if (next === mode) return;
    if (steps.length) { ask(t('restartConfirm'), () => applyMode(next)); return; }
    applyMode(next);
  };
  const applyMode = (next: Mode) => {
    setMode(next);
    if (next === 'manual') {
      setEdited([]);
      openEditor([]);
    } else {
      setEdited(null);
    }
  };

  const forbidden = (loadError as { status?: number } | undefined)?.status === 403;
  // Any other failure for the chosen date (500, network, timeout) is not "no session that
  // day": opening the empty form would let the coach write over a session we could not read
  // (ticket 123). Say it failed and offer a retry until the date has really loaded.
  const loadFailed = !!loadError && !forbidden && loaded === undefined;
  const notSetUp = loaded?.setup === false;
  const alreadySent = !!existing?.notifiedAt;
  // Marked as told and still waiting for an approval: nobody has it yet.
  const messageWaits = alreadySent && loaded?.messageWaits === true;
  // Under "tell everybody". The switch was not read = nothing is promised.
  const notifySub = loaded?.messageNotSent ? t('notMarked') : messageWaits ? tDoubt('watchMessageWaits') : alreadySent ? t('notifyAlreadySent')
    : loaded?.messageApproval === 'needed' ? tDoubt('watchMessageWaits') : loaded?.messageApproval ? null
      : DAY_SESSION_FOR_ALL ? t('notifyEveryone') : t('notifyOnlyYou');

  const dateLabel = (d: string) => `${dayNames[new Date(`${d}T12:00:00`).getDay()]} ${d.slice(8, 10)}.${d.slice(5, 7)}`;

  const save = async (publish: boolean) => {
    if (!ready || busy || (publish && doubt)) return;
    setBusy(true);
    setMessage(null);
    setChangedTo(null);
    try {
      const res = await fetch('/api/day-session', {
        method: 'PUT',
        headers: await apiHeaders(true),
        body: JSON.stringify({
          date, startTime: time || null, place,
          quickText: mode === 'text' ? text : '',
          // The steps as shown — the edit when there is one, never re-parsed by the server.
          steps: edited ?? parse.steps,
          title: titleTouched ? title.trim() : null,
          description,
          quality,
          pushTitle: pushTitle?.trim() || null,
          pushBody: pushBody?.trim() || null,
          nutrition: food.filter((l) => l.text.trim()),
          publish, notify,
          updatedAt: filled.current.date === date ? filled.current.seen : null,
        }),
      });
      if (res.status === 503) { setMessage({ tone: 'bad', text: t('notSetUp') }); return; }
      if (res.status === 400) { setMessage({ tone: 'bad', text: t('notUnderstood') }); return; }
      const body = await res.json().catch(() => null) as { session?: DaySession | null; code?: string; notNotified?: string; notifyUnsure?: string; messageWaits?: boolean; messageLost?: boolean } | null;
      if (body?.code === 'session_changed') { setChangedTo({ session: body.session ?? null }); return; }
      if (!res.ok) { setMessage({ tone: 'bad', text: t('failed') }); return; }
      if (body?.session) filled.current = { key: keyOf({ ...fields, inFeed: publish }), date, seen: body.session.updatedAt };
      await mutate();
      void recheckChanges();
      if (description.trim() && !body?.session?.description) {
        setMessage({ tone: 'bad', text: t('descriptionNotSaved') });
        return;
      }
      // Stays here: publishing again tries the notification again.
      if (publish && body?.notNotified) { setMessage({ tone: 'bad', text: t(body.notNotified === 'not_marked' ? 'notMarked' : 'notNotified') }); return; }
      if (publish && body?.messageLost) { setMessage({ tone: 'bad', text: t('notMarked') }); return; }
      // Marked as sent, so publishing again would send nothing: only said.
      const unsure = publish && body?.notifyUnsure ? { tone: 'bad' as const, text: t('notifyUnsure') }
        : publish && body?.messageWaits ? { tone: 'ok' as const, text: `${t('published')}. ${tDoubt('watchMessageWaits')}` } : null;
      // "גם לשעונים": straight on to who gets it (mockup watch-send-v3).
      if (publish && toWatch) { setMessage(unsure); setStep('watch'); return; }
      if (unsure) { setMessage(unsure); return; }
      setMessage({ tone: 'ok', text: publish ? t('published') : t('saved') });
      if (publish) router.push('/feed');
    } catch {
      setMessage({ tone: 'bad', text: t('failed') });
    } finally {
      setBusy(false);
    }
  };

  const close = () => router.push('/dashboard/coach-tools');
  /** The ✕ on every screen of the flow: one tap out, wherever the coach came in from. */
  const exitFlow = () => {
    const target = daySessionExitTarget(window.history.length);
    if (target === 'back') router.back(); else router.push(target);
  };
  const exitButton = <BarButton onClick={exitFlow} label={t('closeFlow')}><X aria-hidden className="h-6 w-6" /></BarButton>;
  const openDate = (d: string) => {
    if (d === today) setChip('today');
    else if (d === addDaysToDateStr(today, 1)) setChip('tomorrow');
    else if (d === addDaysToDateStr(today, 2)) setChip('dayAfter');
    else { setOtherDate(d); setChip('other'); }
    setStep(1);
  };


  // Start a send (or a re-send) and show where it stands.
  const sendToWatches = async (ids: string[]) => {
    if (!ids.length || sending) return;
    setSending(true);
    setMessage(null);
    setSentNote(null);
    try {
      const res = await fetch('/api/day-session/watch', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ date, athleteIds: ids }) }).catch(() => null);
      const why = (await res?.json().catch(() => null)) as { reason?: string; most?: number; messageWaits?: boolean; messageLost?: boolean } | null;
      if (!res || gotNoAnswer(res, why)) { setMessage({ tone: 'bad', text: tDoubt('noAnswer') }); return; }
      if (!res.ok) {
        setMessage({ tone: 'bad', text: why?.reason === 'too-many' ? t('watchTooMany', { most: why.most ?? 300, picked: ids.length }) : t('failed') });
        return;
      }
      setSentNote(why);
      track.wake();
      await track.mutate();
      setStep('track');
    } catch {
      setMessage({ tone: 'bad', text: t('failed') });
    } finally {
      setSending(false);
    }
  };

  // Opened from the coach's "how it went" push: /dashboard/day-session?date=…&track=1.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const d = q.get('date');
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
      if (d === today) setChip('today');
      else if (d === addDaysToDateStr(today, 1)) setChip('tomorrow');
      else { setOtherDate(d); setChip('other'); }
      setStep(q.get('track') === '1' ? 'track' : 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The session line both watch screens open with.
  const sessionLine = (
    <div className={cn(CARD, 'flex items-center gap-3 px-3.5 py-3')}>
      <span aria-hidden className="grid h-11 w-11 shrink-0 place-items-center rounded-[13px] bg-brand-600/10 text-brand-600"><Footprints className="h-[22px] w-[22px]" /></span>
      <span className="min-w-0 flex-1">
        <b className="block text-base text-ink-900">{whenText(date)} · {dayNames[new Date(`${date}T12:00:00`).getDay()]}{time && <> · <bdi dir="ltr">{time}</bdi></>}</b>
        <small className="block truncate text-13 text-ink-500">{numberRuns(shownTitle).map((r, i) => (r.ltr ? <bdi key={i} dir="ltr">{r.text}</bdi> : <span key={i}>{r.text}</span>))}</small>
      </span>
    </div>
  );
  const packPaces = [0, 1, 2].map((i) => { const p = packPace(steps, i); return p ? paceRangeText(p) : null; });

  // "נשלח לשעונים ✓ 10/12 ‹" — or "לשלוח לשעונים ‹" for a session never sent. One saved without
  // publishing has it too: it can go to a watch while nobody sees it in the feed.
  const watchRow = existing ? (
    <button type="button" onClick={() => { setMessage(null); setStep(trackCounts?.total ? 'track' : 'watch'); }} className={cn(CARD, 'flex min-h-[64px] w-full items-center gap-3 px-4 text-start')}>
      <Watch className="h-[22px] w-[22px] shrink-0 text-ink-700" aria-hidden />
      <span className="min-w-0 flex-1">
        <b className="block text-[15px] text-ink-900">{trackCounts?.total ? t('watchSentRow') : t('watchSendRow')}</b>
        <small className="block text-13 text-ink-400">{trackCounts?.total ? (track.onTheWay ? t('watchOnTheWay') : t('watchSentAt', { time: track.data?.sentAt ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(track.data.sentAt)) : '' })) : t('watchSendSub')}</small>
      </span>
      {trackCounts?.total ? (
        <span className={cn('rounded-lg px-2 py-1 text-13 font-bold', trackCounts.failed ? 'bg-accent-red/10 text-accent-red' : 'bg-accent-600/10 text-accent-900')}>
          {trackCounts.failed ? '!' : '✓'} <bdi dir="ltr">{trackCounts.ok}/{trackCounts.total}</bdi>
        </span>
      ) : null}
      <ChevronLeft className="h-5 w-5 shrink-0 text-ink-300" aria-hidden />
    </button>
  ) : null;

  if (step === 'watch') {
    return (
      <FlowOverlay label={t('toWatches')}>
        <FlowScreen title={t('toWatches')} leading={<BarButton onClick={() => setStep(existing ? 2 : 1)}><ChevronRight className="h-5 w-5" aria-hidden />{t('back')}</BarButton>} trailing={exitButton} className="gap-0 p-0 pt-3">
          {message && <p role={message.tone === 'bad' ? 'alert' : 'status'} className={cn('mx-4 mb-3 rounded-[14px] px-3 py-2.5 text-sm font-bold', message.tone === 'ok' ? 'bg-accent-600/10 text-accent-900' : 'bg-accent-red/10 text-accent-red')}>{message.text}</p>}
          {roster ? (
            <WatchChoose roster={roster} paces={packPaces} session={sessionLine} busy={sending} onSend={sendToWatches} />
          ) : <p className="p-6 text-center text-sm text-ink-400">…</p>}
        </FlowScreen>
      </FlowOverlay>
    );
  }

  if (step === 'track') {
    return (
      <FlowOverlay label={t('trackTitle')}>
        <FlowScreen
          title={track.onTheWay ? t('trackSending') : t('trackTitle')}
          leading={<BarButton onClick={() => setStep(2)}><ChevronRight className="h-5 w-5" aria-hidden />{t('back')}</BarButton>}
          trailing={<div className="flex items-center gap-3"><BarButton onClick={() => router.push('/feed')}>{t('toFeed')}</BarButton>{exitButton}</div>}
          className="gap-0 p-0 pt-3"
        >
          {track.data ? (
            <>
              {message && <p role="status" className="mx-4 mb-3 rounded-[14px] bg-accent-red/10 px-3 py-2.5 text-sm font-bold text-accent-red">{message.text}</p>}
              <WatchNotes results={sentNote ? [sentNote] : null} className="mx-4 mb-3 space-y-1 text-13 text-ink-700" />
              <WatchTrack data={track.data} busy={sending} onResend={sendToWatches} />
              <div className="shrink-0 px-4 pb-7 pt-1">
                <button type="button" onClick={() => setStep('watch')} className="min-h-[44px] w-full text-[15px] font-bold text-brand-600">{t('watchSendMore')}</button>
              </div>
            </>
          ) : <p className="p-6 text-center text-sm text-ink-400">…</p>}
        </FlowScreen>
      </FlowOverlay>
    );
  }

  if (forbidden) {
    return (
      <FlowOverlay label={t('formTitle')}>
      {confirmUi}
        <FlowScreen title={t('formTitle')} leading={<BarButton onClick={close}>{t('cancel')}</BarButton>} trailing={exitButton}>
          <p className={cn(CARD, 'p-4 text-sm font-bold text-ink-700')}>{t('noAccess')}</p>
        </FlowScreen>
      </FlowOverlay>
    );
  }

  if (loadFailed && (step === 1 || step === 2)) {
    return (
      <FlowOverlay label={t('formTitle')}>
        <FlowScreen title={t('formTitle')} leading={<BarButton onClick={() => setStep('list')}><ChevronRight className="h-5 w-5" aria-hidden />{t('listBack')}</BarButton>} trailing={exitButton}>
          <LoadError onRetry={() => { void mutate(); }} />
        </FlowScreen>
      </FlowOverlay>
    );
  }

  const banner = (
    <>
      {existing && staleOnWatch.length > 0 && !sending && (
        <div className="rounded-[18px] border-[1.5px] border-[#F5C04A] bg-[#FFF7E6] px-3.5 py-3" role="alert">
          <b className="block text-[15px] text-ink-900"><InlineIcon icon={Watch} /> {t('changedSinceSent')}</b>
          <p className="mt-0.5 text-13 leading-snug text-[#6B5A2E]">{t.rich('changedSinceSentSub', { n: staleOnWatch.length, b: (c) => <bdi dir="ltr">{c}</bdi> })}</p>
          <button type="button" onClick={() => { void sendToWatches(staleOnWatch).then(() => recheckChanges()); }}
            className="mt-2 flex min-h-[44px] w-full items-center justify-center rounded-[14px] bg-brand-600 text-[15px] font-extrabold text-white">
            <InlineIcon icon={Watch} className="me-1.5" />{t('updateWatches')} · <bdi dir="ltr">{staleOnWatch.length}</bdi>
          </button>
        </div>
      )}
      {notSetUp && <p className="rounded-[14px] bg-[#FDF0E2] px-3 py-2.5 text-sm font-bold text-[#8A4308]" role="alert">{t('notSetUp')}</p>}
      {existing && <p className="rounded-[14px] bg-brand-600/10 px-3 py-2.5 text-sm font-bold text-brand-600">{t('editing', { date: dateLabel(date) })}</p>}
      {message && (
        <p role="status" className={cn('rounded-[14px] px-3 py-2.5 text-sm font-bold', message.tone === 'ok' ? 'bg-accent-600/10 text-accent-900' : 'bg-accent-red/10 text-accent-red')}>{message.text}</p>
      )}
      {changedTo && (
        <div role="alert" className="rounded-[14px] bg-accent-red/10 px-3 py-2.5 text-sm font-bold text-accent-red">
          <p>{changedTo.session ? t('changedMeanwhile') : t('deletedMeanwhile')}</p>
          <button type="button" onClick={() => { fill(changedTo.session); void mutate(); }} className="mt-1 min-h-[44px] text-brand-600">
            {changedTo.session ? t('loadChanged') : t('loadEmpty')}
          </button>
          {/* Told, so it may go over what is there now; one more change since still stops it. */}
          <button type="button" disabled={!ready || busy} onClick={() => { filled.current = { ...filled.current, date, seen: changedTo.session?.updatedAt ?? null }; void save(inFeed); }} className="block min-h-[44px] text-brand-600">
            {changedTo.session ? t('saveMineOver') : t('saveMineAgain')}
          </button>
        </div>
      )}
    </>
  );

  if (step === 'list') {
    return (
      <FlowOverlay label={t('formTitle')}>
        <FlowScreen title={t('formTitle')} leading={<BarButton onClick={close}><ChevronRight className="h-5 w-5" aria-hidden />{t('coachTools')}</BarButton>} trailing={exitButton}>
          <SessionList
            today={today}
            tomorrow={addDaysToDateStr(today, 1)}
            dateLabel={dateLabel}
            onEdit={openDate}
            onNew={() => { setChip(israelNow().hour < EARLY_HOURS ? 'today' : 'tomorrow'); setStep(1); }}
          />
        </FlowScreen>
      </FlowOverlay>
    );
  }

  if (step === 1) {
    return (
      <FlowOverlay label={t('formTitle')}>
        <FlowScreen
          title={existing ? t('editTitle') : t('formTitle')}
          leading={<BarButton onClick={() => setStep('list')}><ChevronRight className="h-5 w-5" aria-hidden />{t('listBack')}</BarButton>} trailing={exitButton}
          footer={<PrimaryButton onClick={() => setStep(2)} disabled={!ready}>{t('toNutrition')}</PrimaryButton>}
        >
          {existing && (
            <div className="rounded-[14px] bg-[#FFF7E6] px-3.5 py-2.5 text-sm text-ink-900">
              {t('editingStrip', { day: dateLabel(date) })}{existing.startTime && <> · <bdi dir="ltr">{existing.startTime}</bdi></>}
              <small className="block text-13 text-[#8a5a00]">{t('editingWatchNote')}</small>
            </div>
          )}
          {banner}
          {watchRow}
          <SectionLabel>{t('when')}</SectionLabel>
          <div className="flex flex-wrap gap-1.5">
            {(['today', 'tomorrow', 'dayAfter', 'other'] as Chip[]).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setChip(c)}
                aria-pressed={chip === c}
                className={cn('min-h-[44px] rounded-xl border px-3 text-sm font-extrabold', chip === c ? 'border-brand-600 bg-brand-600 text-white' : 'border-[#E6E6EC] bg-white text-ink-500')}
              >
                {c === 'today' ? `${t('today')} · ${dayNames[new Date(`${today}T12:00:00`).getDay()]}`
                  : c === 'tomorrow' ? `${t('tomorrow')} · ${dayNames[new Date(`${addDaysToDateStr(today, 1)}T12:00:00`).getDay()]}`
                    : t(c === 'other' ? 'otherDate' : 'dayAfter')}
              </button>
            ))}
          </div>
          {chip === 'other' && (
            <input
              type="date"
              value={otherDate}
              min={today}
              onChange={(e) => e.target.value && setOtherDate(e.target.value)}
              aria-label={t('otherDate')}
              className={cn(CARD, 'min-h-[48px] px-4 text-base font-bold')}
            />
          )}
          <div className={cn(CARD, 'overflow-hidden')}>
            <label className="flex min-h-[48px] items-center justify-between gap-3 border-b border-[#EFEFF4] px-4">
              <span className="text-13 font-bold text-ink-400">{t('time')}</span>
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} dir="ltr" className="min-h-[44px] bg-transparent text-end text-base font-bold text-ink-900 outline-none" />
            </label>
            <label className="flex min-h-[48px] items-center justify-between gap-3 px-4">
              <span className="shrink-0 text-13 font-bold text-ink-400">{t('place')}</span>
              <input value={place} onChange={(e) => setPlace(e.target.value)} placeholder={t('placePlaceholder')} maxLength={120} className="min-h-[44px] min-w-0 flex-1 bg-transparent text-end text-base font-bold text-ink-900 outline-none placeholder:font-normal placeholder:text-ink-300" />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label={`${t('modeText')} / ${t('modeManual')}`}>
            {(['text', 'manual'] as Mode[]).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => pickMode(m)}
                className={cn('min-h-[44px] rounded-xl border text-sm font-extrabold', mode === m ? 'border-brand-600 bg-brand-600 text-white' : 'border-[#E6E6EC] bg-white text-ink-500')}
              >
                {m === 'text' ? t('modeText') : t('modeManual')}
              </button>
            ))}
          </div>

          {mode === 'text' && !edited && (
            <>
              <SectionLabel>{t('workout')}</SectionLabel>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                dir="rtl"
                rows={4}
                aria-label={t('workout')}
                placeholder={t('workoutPlaceholder')}
                className={cn(CARD, 'min-h-[120px] resize-none rounded-[14px] border-2 border-brand-600 px-4 py-3 text-[17px] leading-relaxed text-ink-900 outline-none placeholder:text-ink-400')}
              />
              <p className="px-1 text-13 leading-normal text-ink-400">{t('workoutHint')}</p>
            </>
          )}
          {(steps.length > 0 || mode === 'manual') && (
            <div className={cn(CARD, 'space-y-2.5 p-3.5')}>
              <SectionLabel>{edited ? (mode === 'manual' ? t('manualHeader') : t('editedHeader')) : t('understood')}</SectionLabel>
              {steps.length > 0 ? (
                <>
                  <WorkoutLines steps={steps} />
                  <ProfileStrip steps={steps} />
                  {totals && (
                    <p className="text-13 text-ink-400">{t.rich('totals', { ...RICH, km: kmText(totals.distanceM), min: Math.round(totals.durationSec / 60) })}</p>
                  )}
                </>
              ) : (
                <p className="text-sm text-ink-500">{t('manualEmpty')}</p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={() => openEditor()} className="min-h-[44px] rounded-xl bg-[#EEF0FF] px-4 text-[15px] font-extrabold text-brand-600">
                  {steps.length ? t('edit') : t('addSteps')}
                </button>
                {edited && mode === 'text' && (
                  <button type="button" onClick={() => setEdited(null)} className="min-h-[44px] text-sm font-bold text-ink-400">
                    {t('backToSentence')}
                  </button>
                )}
              </div>
              {edited && mode === 'text' && text && (
                <p className="text-13 text-ink-400"><bdi>{t('fromSentence', { text })}</bdi></p>
              )}
            </div>
          )}
          {doubt && <p className="px-1 text-13 leading-normal text-[#8A4308]"><span className="block">{doubtWhy}</span><span className="block">{t('doubtStops')}</span></p>}
          {mode === 'text' && !edited && parse.unknown.length + check.length > 0 && (
            <ul className="space-y-1 px-1 text-13 text-[#8A4308]">
              {parse.unknown.map((u) => <li key={u}>• {t('unknownWords', { text: u })}</li>)}
              {check.map((u) => <li key={`check-${u}`}>• {t('checkWords', { text: u })}</li>)}
            </ul>
          )}

          {steps.length > 0 && (
            <div className={cn(CARD, 'overflow-hidden')}>
              {/* Shown with its numbers isolated (an input would flip `5 × 1` to `1 × 5`); a tap
                  turns it into the field. */}
              {titleEditing ? (
                <label className="flex min-h-[48px] items-center justify-between gap-3 px-4">
                  <span className="shrink-0 text-13 font-bold text-ink-400">{t('titleLabel')}</span>
                  <input
                    autoFocus
                    value={shownTitle}
                    onChange={(e) => { setTitle(e.target.value); setTitleTouched(true); }}
                    onBlur={() => setTitleEditing(false)}
                    maxLength={MAX_TITLE}
                    aria-label={t('titleLabel')}
                    className="min-h-[44px] min-w-0 flex-1 bg-transparent text-end text-base font-bold text-ink-900 outline-none"
                  />
                </label>
              ) : (
                <button type="button" onClick={() => setTitleEditing(true)} aria-label={t('titleLabel')} className="flex min-h-[48px] w-full items-center justify-between gap-3 px-4 text-start">
                  <span className="shrink-0 text-13 font-bold text-ink-400">{t('titleLabel')}</span>
                  <span className="min-w-0 flex-1 truncate text-end text-base font-bold text-ink-900">
                    {numberRuns(shownTitle).map((r, i) => (r.ltr ? <bdi key={i} dir="ltr">{r.text}</bdi> : <span key={i}>{r.text}</span>))}
                    <InlineIcon icon={Pencil} className="ms-2 text-brand-600" />
                  </span>
                </button>
              )}
              {titleTouched && (
                <button type="button" onClick={() => { setTitleTouched(false); setTitle(''); }} className="min-h-[44px] w-full border-t border-[#EFEFF4] px-4 text-start text-sm font-bold text-brand-600">
                  {t('titleAuto')} · {numberRuns(autoTitle).map((r, i) => (r.ltr ? <bdi key={i} dir="ltr">{r.text}</bdi> : <span key={i}>{r.text}</span>))}
                </button>
              )}
            </div>
          )}

          <SectionLabel>{t('description')}</SectionLabel>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            dir="auto"
            rows={3}
            maxLength={MAX_DESCRIPTION}
            aria-label={t('description')}
            placeholder={t('descriptionPlaceholder')}
            className={cn(CARD, 'min-h-[88px] resize-none rounded-[14px] px-4 py-3 text-[16px] leading-relaxed text-ink-900 outline-none placeholder:text-ink-300')}
          />

        </FlowScreen>
        {editing && (
          <WorkoutEditorPanel
            workout={editing}
            dayName={`${t('formTitle')} · ${dateLabel(date)}`}
            onChange={(w) => doneEditing(w.steps, w.name)}
            onClose={() => setEditing(null)}
          />
        )}
      </FlowOverlay>
    );
  }

  return (
    <FlowOverlay label={t('formTitle')}>
      <FlowScreen
        title={t('formTitle')}
        leading={<BarButton onClick={() => setStep(1)}><ChevronRight className="h-5 w-5" aria-hidden />{t('back')}</BarButton>} trailing={exitButton}
        footer={(
          <>
            {inFeed && doubt && <p role="note" className="text-13 leading-normal text-[#8A4308]"><span className="block">{doubtWhy}</span><span className="block">{t('doubtStops')}</span></p>}
            <PrimaryButton onClick={() => save(inFeed)} disabled={!ready || (inFeed && doubt)} busy={busy}>
              {inFeed ? `${t('publish')} · ${whenText(date)}` : t('saveHidden')}
            </PrimaryButton>
            {existing?.publishedAt && (
              <PrimaryButton secondary onClick={() => { setInFeed(false); void save(false); }} disabled={busy}>{t('unpublish')}</PrimaryButton>
            )}
          </>
        )}
      >
        {banner}
        <SectionLabel>{t('nutrition')}</SectionLabel>
        <div className={cn(CARD, 'overflow-hidden')}>
          {food.map((line, i) => (
            <div key={i} className="flex items-center gap-2 border-b border-[#EFEFF4] px-3 py-1.5 last:border-0">
              <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-[#E4F6F0] text-[#0F7A5A]"><InlineIcon icon={FOOD_ICON[line.when]} className="h-4 w-4" /></span>
              <select
                value={line.when}
                onChange={(e) => setFood((f) => f.map((l, j) => (j === i ? { ...l, when: e.target.value as NutritionWhen } : l)))}
                aria-label={t('when')}
                className="h-11 shrink-0 appearance-none rounded-lg bg-[#E4F6F0] px-2 text-13 font-extrabold text-[#0B7258] outline-none"
              >
                {NUTRITION_WHENS.map((w) => <option key={w} value={w}>{t(w)}</option>)}
              </select>
              <input
                value={line.text}
                onChange={(e) => setFood((f) => f.map((l, j) => (j === i ? { ...l, text: e.target.value } : l)))}
                placeholder={t('foodPlaceholder')}
                maxLength={200}
                className="min-h-[44px] min-w-0 flex-1 bg-transparent text-[15px] text-ink-900 outline-none placeholder:text-ink-300"
              />
              <button type="button" onClick={() => setFood((f) => f.filter((_, j) => j !== i))} aria-label={t('removeLine')} className="grid h-11 w-11 shrink-0 place-items-center text-ink-300">
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setFood((f) => [...f, { when: f[f.length - 1]?.when ?? 'before', text: '' }])}
            className="flex min-h-[48px] w-full items-center gap-2 px-4 text-sm font-extrabold text-brand-600"
          >
            <Plus className="h-4 w-4" />{t('addLine')}
          </button>
        </div>

        <SectionLabel>{t('publishHeader')}</SectionLabel>
        <div className={cn(CARD, 'overflow-hidden')}>
          <div className="flex min-h-[56px] items-center justify-between gap-3 border-b border-[#EFEFF4] px-4 py-2">
            <span className="min-w-0">
              <b className="block text-[15px] text-ink-900">{t('quality')}</b>
              <small className="block text-13 text-ink-400">{quality ? t('qualityOn') : t('qualityOff')}</small>
            </span>
            <Switch checked={quality} onChange={setQuality} activeColor="bg-[#1FA55B]" ariaLabel={t('quality')} />
          </div>
          <div className="flex min-h-[56px] items-center justify-between gap-3 border-b border-[#EFEFF4] px-4 py-2">
            <span className="min-w-0">
              <b className="block text-[15px] text-ink-900">{t('showInFeed')}</b>
              <small className="block text-13 text-ink-400">{t('showInFeedSub')}</small>
            </span>
            <Switch checked={inFeed} onChange={setInFeed} activeColor="bg-[#1FA55B]" ariaLabel={t('showInFeed')} />
          </div>
          <div className="flex min-h-[56px] items-center justify-between gap-3 border-b border-[#EFEFF4] px-4 py-2">
            <span className="min-w-0">
              <b className="block text-[15px] text-ink-900">{t('notifyAll')}</b>
              <small className="block text-13 text-ink-400">
                {notifySub}
              </small>
            </span>
            <Switch checked={notify && !alreadySent} onChange={setNotify} disabled={alreadySent} activeColor="bg-[#1FA55B]" ariaLabel={t('notifyAll')} />
          </div>
          {notify && !alreadySent && (
            // What the lock screen will say — the default follows the session; either line can
            // be rewritten, and ↺ goes back to the default.
            <div className="space-y-2 border-b border-[#EFEFF4] px-4 py-3">
              <div className="rounded-[18px] bg-[#F2F2F7] px-3.5 py-2.5" aria-label={t('pushPreview')}>
                <div className="flex items-center gap-2 text-xs font-bold text-ink-400"><InlineIcon icon={Footprints} />MADREGOT<span className="ms-auto font-normal">{t('now')}</span></div>
                <p dir="auto" className="mt-1 text-[15px] font-bold leading-snug text-ink-900">{pushTitle ?? pushDefault.title}</p>
                <p dir="auto" className="text-[15px] leading-snug text-ink-700">{pushBody ?? pushDefault.body}</p>
              </div>
              <label className="block">
                <span className="text-13 font-bold text-ink-400">{t('pushTitleLabel')}</span>
                <input dir="auto" value={pushTitle ?? pushDefault.title} maxLength={MAX_PUSH_TITLE} onChange={(e) => setPushTitle(e.target.value)} className="mt-1 min-h-[44px] w-full rounded-xl bg-page px-3 text-[15px] font-bold text-ink-900 outline-none" />
              </label>
              <label className="block">
                <span className="text-13 font-bold text-ink-400">{t('pushBodyLabel')}</span>
                <textarea dir="auto" rows={2} value={pushBody ?? pushDefault.body} maxLength={MAX_PUSH_BODY} onChange={(e) => setPushBody(e.target.value)} className="mt-1 w-full resize-none rounded-xl bg-page px-3 py-2 text-[15px] text-ink-900 outline-none" />
              </label>
              {(pushTitle !== null || pushBody !== null) && (
                <button type="button" onClick={() => { setPushTitle(null); setPushBody(null); }} className="min-h-[44px] text-sm font-bold text-brand-600">{t('pushReset')}</button>
              )}
            </div>
          )}
          <div className="flex min-h-[56px] items-center justify-between gap-3 px-4 py-2">
            <span className="min-w-0">
              <b className="block text-[15px] text-ink-900">{t('toWatches')}</b>
              <small className="block text-13 text-ink-400">{t('toWatchesNext')}</small>
            </span>
            <Switch checked={toWatch && inFeed} onChange={setToWatch} disabled={!inFeed} activeColor="bg-[#1FA55B]" ariaLabel={t('toWatches')} />
          </div>
        </div>
        {watchRow}
      </FlowScreen>
    </FlowOverlay>
  );
}

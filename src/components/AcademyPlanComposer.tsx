'use client';

import { sessionLine } from '@/lib/plans/workout-line';
import { useLineWords } from '@/components/useLineWords';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useWatchNotes, type WatchNoteSource } from '@/components/WatchNotes';
import {
  Send, CheckCircle2, XCircle, Calendar, ChevronLeft, ChevronRight,
  Plus, Pencil, Trash2, BookOpen, Users, Check, AlertTriangle, ArrowDownToLine, Search, Archive,
} from 'lucide-react';
import { cn, shiftWeekStart } from '@/lib/utils';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { COACH_ID } from '@/lib/constants';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { gotNoAnswer } from '@/lib/no-answer';
import type { BoardHold } from '@/components/academy/use-plan-week';
import { countPlanWorkouts } from '@/lib/academy/week-status';
import { announceReadOnly, useViewAsReadOnly } from '@/lib/view-as-person';
import { ParsedWorkout } from '@/lib/ai/types';
import { WorkoutEditorPanel } from '@/components/WorkoutEditor';
import { Spinner, EmptyState, Sheet, Button, ConfirmSheet, SaveFailed } from '@/components/ui';
import { effectiveOffsetSec, fmtOffsetSec, type AcademyBand, levelName } from '@/lib/academy/bands';
import { laneForBand, laneWorkouts, lanesDiffer, LANE_MARKS, type Lane } from '@/lib/academy/group-lane';
import {
  entryHeadline, entryShape, entryVolume, filterLibrary, type LibraryEntry,
} from '@/lib/academy/library';
import { DuplicateNote, NotCompared } from '@/components/academy/book/BookDuplicate';
import { bookRefusal, notCompared, type BookRefusal } from '@/lib/academy/book-refusal';
import { useBookVocab, type BookVocab } from '@/components/academy/libraryText';
import {
  bookEntryIds, materialiseWeek, mayHoldOffset, weekGaps, type PlanSlot, type Recipient,
} from '@/lib/academy/plan-slot';
import { bandThresholdSec } from '@/lib/academy/day-send';
import { sentContent, stillThere, tookAll, type SentWeek } from '@/lib/academy/sent-weeks';
import type { PaceAdjust } from '@/lib/academy/pace-kinds';
import { raceCountdown, weekFit, type PlannedDay } from '@/lib/academy/plan-fit';
import type { PlanInputs } from '@/lib/academy/characterization';
import { getWorkoutKm } from '@/lib/plans/workout-parsing';
import { askedDayBody } from '@/lib/plans/bad-day';
import { personMatches } from '@/lib/search/match';

interface AcademyAthlete {
  id: string;
  name: string;
  hasGarmin?: boolean;
  /** The goal band, for resolving paces and for defaulting a group-plan lane. */
  band?: AcademyBand | null;
  /** Per-trainee sec/km override; a stored 0 is a real decision, so not `|| null`. */
  paceOffsetSec?: number | null;
}

/** GET /api/academy/paces-in-force: what each trainee's book workouts are priced by. */
type PacesInForce = Record<string, { thresholdSec: number | null; adjust: PaceAdjust }>;

/** Null = not read, for one of them or for all. Never "no update". `notYours`: who is not this coach's trainee any more. */
async function readPaces(ids: string[], weekStart: string): Promise<{ paces: PacesInForce } | { notYours: string[] } | null> {
  try {
    const r = await fetch(`/api/academy/paces-in-force?athleteIds=${encodeURIComponent(ids.join(','))}&weekStart=${weekStart}`, { headers: await bearerHeaders(false) });
    const d: { paces?: PacesInForce; notYours?: string[] } | null = await r.json();
    if (r.status === 403 && d?.notYours?.length) return { notYours: d.notYours };
    const paces = r.ok ? d?.paces : undefined;
    return paces && ids.every((id) => paces[id]?.adjust) ? { paces } : null;
  } catch { return null; }
}

interface LibraryWorkout {
  id: string;
  name: string;
  workout: ParsedWorkout;
  created_at: string;
}

/** POST /api/plans with `trainees`: what was saved, or who has a day that somebody else changed. */
interface SaveAnswer {
  /** With a 403: who of them is not this coach's trainee any more. */
  notYours?: string[];
  code?: string;
  plans?: Array<{ athlete_id: string; plan: { id: string; weekVersion: string; status?: string } | null }>;
  trainees?: Array<{ athleteId: string; days: number[]; weekVersion: string }>;
}

/** Keeps which week GET /api/plans gave for this trainee: '' = they have none, and nothing kept = not read. Answers whether it holds a workout. */
function noteWeek(seen: Record<string, string>, id: string, week: string, answer: { plans?: Array<{ week_start_date: string; weekVersion?: string; parsed_workouts?: unknown }> } | null): boolean | undefined {
  const key = `${id} ${week}`;
  const plan = answer?.plans?.find((p) => p.week_start_date === week);
  const version = plan ? plan.weekVersion : answer?.plans ? '' : undefined;
  if (version === undefined) delete seen[key]; else seen[key] = version;
  return answer?.plans && countPlanWorkouts(plan?.parsed_workouts) > 0;
}

interface PushOutcome {
  id: string;
  name: string;
  ok: boolean;
  msg: string;
}

type Translate = ReturnType<typeof useTranslations<'academyPlanComposer'>>;

/** The week's day names, Sunday first — `dayOfWeek` indexes straight into both. */
function dayNames(t: Translate): { short: string[]; full: string[] } {
  return { short: t.raw('dayShort') as string[], full: t.raw('dayFull') as string[] };
}

/** `he` keeps the `he-IL` dates this label always printed. */
function dateLocale(locale: string): string {
  return locale === 'he' ? 'he-IL' : locale;
}

function fmtWeekLabel(weekStart: string, locale: string): string {
  const start = new Date(`${weekStart}T12:00:00Z`);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  return `${start.toLocaleDateString(dateLocale(locale), opts)} – ${end.toLocaleDateString(dateLocale(locale), opts)}`;
}

function emptyWorkout(dayOfWeek: number, t: Translate): ParsedWorkout {
  return {
    dayOfWeek,
    name: t('emptyWorkoutName', { day: dayNames(t).full[dayOfWeek] }),
    steps: [
      { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
    ],
  };
}

/**
 * A book entry in one line, with no pace in it.
 *
 * The same three facts the book's own list shows — structure, volume, effort — because the
 * coach is recognising a session they already know. `sessionLine` would print `4:33 לק״מ` here,
 * which is the one thing an entry cannot honestly say until a trainee is named.
 */
function bookSummary(entry: Pick<LibraryEntry, 'steps'>, t: Translate, vocab: BookVocab): string {
  const shape = entryShape(entry.steps);
  const { distanceM, durationSec } = entryVolume(entry.steps);
  const headline = entryHeadline(entry.steps);
  const effort = !headline
    ? null
    : headline.kind === 'hr'
      ? t('heartRate')
      : vocab.zone(headline.zone) || t('pctOfThreshold', { pct: String(headline.fastPct) });
  // BOTH measures when an entry has both, which most of them do: a 30-minute test opens with
  // a 2 km warm-up, and printing only the kilometres made `טסט 30 דקות` read as a 2 km jog —
  // the thirty minutes, which is the entire session, was the part left off the line.
  return [
    shape && shape.kind === 'reps' ? `${shape.count}×${shape.distanceM}` : null,
    distanceM ? t('kmUnit', { km: String(Number.isInteger(distanceM / 1000) ? distanceM / 1000 : (distanceM / 1000).toFixed(1)) }) : null,
    durationSec ? t('minutesUnit', { min: String(Math.round(durationSec / 60)) }) : null,
    effort,
  ].filter(Boolean).join(' · ');
}

/** Short label for a trainee's resolved pace offset, or null when unresolved. */
function offsetLabel(a: AcademyAthlete, t: Translate): string | null {
  const off = effectiveOffsetSec(a.paceOffsetSec, a.band);
  return off === null ? null : t('offsetUnit', { offset: fmtOffsetSec(off) });
}

/** A number inside a sentence, isolated so the RTL line cannot reorder it. */
const num = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

export function AcademyPlanComposer({ athletes, initialAthleteId = null, week, onWeek, onHold }: {
  athletes: AcademyAthlete[];
  /** Seed the board with one trainee — the member sheet's "this week's plan". */
  initialAthleteId?: string | null;
  /** The week, when the screen around the board holds it (AcademyShell). Alone, the board holds its own. */
  week?: string;
  onWeek?: (week: string) => void;
  /** Why the week must not change under the board now, or null. */
  onHold?: (hold: BoardHold) => void;
}) {
  // An admin viewing the app as this coach (lib/view-as-person.ts) sees the board
  // and the send button, greyed; a tap says why rather than sending.
  const readOnly = useViewAsReadOnly();
  const t = useTranslations('academyPlanComposer');
  const words = useLineWords();
  const vocab = useBookVocab();
  const locale = useLocale();
  const days = dayNames(t);
  // One board, one or more recipients — "each week the coach decides whether to
  // push a specific workout to one or more athletes". Selection order matters:
  // the first pick is the trainee whose saved week seeds the board.
  const [selectedIds, setSelectedIds] = useState<string[]>(() => (initialAthleteId ? [initialAthleteId] : []));
  const [ownWeek, setOwnWeek] = useState(() => getDisplayWeekStart(new Date()));
  const weekStart = week ?? ownWeek;
  const setWeekStart = onWeek ?? setOwnWeek;
  // Day-of-week (0=Sun..6=Sat) → what is planned for that day: either a written workout
  // carrying absolute paces, or a book entry carrying none. See `lib/academy/plan-slot.ts` —
  // the slot remembers which, because the two are priced for a trainee by different
  // mechanisms and applying both to one workout is pace math done twice.
  const [slots, setSlots] = useState<Record<number, PlanSlot>>({});
  // Whether the board holds edits that were never saved. Guards the seed-load
  // below: switching recipient mid-build must not silently discard the workout
  // the coach just wrote.
  const [dirty, setDirty] = useState(false);
  /**
   * `athleteId week` → which week of theirs this screen knows, for everybody selected and not only whose week seeds the
   * board: the save writes over all of theirs, and it is stopped when somebody else changed a day since (api/plans).
   */
  const seen = useRef<Record<string, string>>({});
  /** `athleteId week` → whether that week of theirs already holds a plan. No key, or undefined = not known, and then nothing is said. */
  const [hasPlan, setHasPlan] = useState<Record<string, boolean | undefined>>({});
  /** The week the board was built on: edits stay on it when the coach moves to another week. */
  const [boardWeek, setBoardWeek] = useState<string | null>(null);
  const [editingDay, setEditingDay] = useState<number | null>(null);
  const [library, setLibrary] = useState<LibraryWorkout[]>([]);
  const [book, setBook] = useState<LibraryEntry[]>([]);
  /** athleteId → their latest approved test's threshold pace, in sec/km. */
  const [thresholds, setThresholds] = useState<Record<string, number>>({});
  const [inForce, setInForce] = useState<PacesInForce>({});
  /**
   * athleteId → what they said on the characterization call, for whoever is selected.
   *
   * An athlete missing from this map has no answers on file, which most of the club does not:
   * the form is newer than the roster. `plan-fit.ts` says nothing at all about those people
   * rather than assuming they train every day. `null` = it was read, and there is nothing on file; no key = it was not
   * read, which is not "no limitation" (`inputsUnread` below).
   */
  const [planInputs, setPlanInputs] = useState<Record<string, PlanInputs | null>>({});
  const [inputsFailed, setInputsFailed] = useState(false);
  const [inputsTry, setInputsTry] = useState(0);
  const [sourceDay, setSourceDay] = useState<number | null>(null);
  const [pickerDay, setPickerDay] = useState<number | null>(null);
  const [bookDay, setBookDay] = useState<number | null>(null);
  const [importDay, setImportDay] = useState<number | null>(null);
  const [whoOpen, setWhoOpen] = useState(false);
  const [groupPlans, setGroupPlans] = useState<any[]>([]);
  const [pushing, setPushing] = useState(false);
  /** Asked before the week goes: it is written over theirs, and to their watches. */
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The coach's own list of workouts: a workout that did not get into it, or was not taken off it.
  const [libraryFailed, setLibraryFailed] = useState<'save' | 'delete' | null>(null);
  const [refused, setRefused] = useState<{ workout: ParsedWorkout; refusal: BookRefusal } | null>(null);
  const [libraryUnread, setLibraryUnread] = useState(false);
  const [librarySaving, setLibrarySaving] = useState(false);
  const tb = useTranslations('academyBookList');
  const tDoubt = useTranslations('publish'); // the one "no answer" sentence
  const watchNotes = useWatchNotes();
  const [pushResults, setPushResults] = useState<PushOutcome[] | null>(null);
  /** `<athleteId> <week>` → what this board put on their watch, all of it. */
  const sentWeeks = useRef<Record<string, SentWeek>>({});

  const screenOpen = asking || !!pushResults || whoOpen || [editingDay, sourceDay, pickerDay, bookDay, importDay].some((d) => d !== null);
  const hold: BoardHold = pushing ? 'sending' : dirty ? 'edits' : screenOpen ? 'open' : null;
  useEffect(() => { onHold?.(hold); }, [hold, onHold]);
  useEffect(() => () => onHold?.(null), [onHold]);

  const byId = useMemo(() => new Map(athletes.map(a => [a.id, a])), [athletes]);
  const selected = useMemo(
    () => selectedIds.map(id => byId.get(id)).filter(Boolean) as AcademyAthlete[],
    [selectedIds, byId],
  );
  const primary = selected[0] || null;
  // For the effects: the screen around the board gives new objects at every draw, and the person is still the same.
  const primaryId = primary?.id ?? null;
  const primaryName = primary?.name ?? '';
  const primaryOffset = primary ? effectiveOffsetSec(primary.paceOffsetSec, primary.band) : null;

  useEffect(() => {
    if (!selectedIds.length && athletes.length) setSelectedIds([athletes[0].id]);
  }, [athletes, selectedIds.length]);

  const fetchLibrary = useCallback(async () => {
    try {
      const res = await fetch('/api/academy/workouts', { headers: await bearerHeaders(false) });
      const data = await res.json();
      setLibrary(data.workouts || []);
    } catch { /* library is optional */ }
  }, []);

  useEffect(() => { fetchLibrary(); }, [fetchLibrary]);

  // The book, and the thresholds that price it.
  //
  // Both are optional in the same way the library is: the book's table is pasted in by hand
  // like every migration here, and this screen worked before either existed. A failed fetch
  // leaves the board with the sources it always had rather than an error — but a MISSING
  // threshold is never treated as a default, see `materialiseWeek`.
  useEffect(() => {
    let cancelled = false;
    bearerHeaders(false)
      .then(headers => fetch('/api/academy/library', { headers }))
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled) setBook(d?.entries || []); })
      .catch(() => {});
    bearerHeaders(false)
      // The registry's own protocol default. A 2000m and a 30-minute effort give different
      // paces at the same fitness, so the board prices the book off ONE protocol — mixing
      // them would make a trainee's session depend on which test they last happened to run.
      .then(headers => fetch('/api/academy/tests?protocol=30min', { headers }))
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (cancelled) return;
        const next: Record<string, number> = {};
        for (const row of d?.rows || []) {
          if (typeof row?.lastPaceSec === 'number' && row.lastPaceSec > 0) next[row.athleteId] = row.lastPaceSec;
        }
        setThresholds(next);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // What the characterization call said about the trainees currently selected.
  //
  // Keyed on the joined id list rather than on the array, so re-selecting the same people in a
  // different order does not refetch. Optional in the same way the book and the thresholds are:
  // migration 111 is hand-pasted and most of the roster predates the form. A failed fetch blocks
  // nothing and keeps what was read before, but it is said: a limitation nobody could read is not "none".
  const selectedKey = selectedIds.join(',');
  useEffect(() => {
    if (!selectedKey) return;
    const asked = selectedKey.split(',');
    let cancelled = false;
    bearerHeaders(false)
      .then(headers => fetch(`/api/academy/plan-inputs?athleteIds=${encodeURIComponent(selectedKey)}`, { headers }))
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(d => {
        if (cancelled) return;
        setPlanInputs(prev => ({ ...prev, ...Object.fromEntries(asked.map(id => [id, d?.inputs?.[id] ?? null])) }));
        setInputsFailed(false);
      })
      .catch(() => { if (!cancelled) setInputsFailed(true); });
    return () => { cancelled = true; };
  }, [selectedKey, inputsTry]);

  // The server's own threshold of everybody picked, once a book workout is on the board: who has none is said by it. Not read = by
  // the list of tests, as before; the send reads it again, and stops without it.
  const hasBook = Object.values(slots).some(s => s.source === 'book');
  useEffect(() => {
    if (!hasBook || !selectedKey) return;
    let cancelled = false;
    void readPaces(selectedKey.split(','), weekStart).then((p) => { if (p && 'paces' in p && !cancelled) setInForce(p.paces); });
    return () => { cancelled = true; };
  }, [hasBook, selectedKey, weekStart]);

  /** One trainee, with both pace mechanisms resolved — the input `materialiseWeek` takes. */
  const recipientOf = useCallback((a: AcademyAthlete, paces: PacesInForce = inForce): Recipient => ({
    athleteId: a.id,
    name: a.name,
    offsetSec: effectiveOffsetSec(a.paceOffsetSec, a.band),
    thresholdPaceSec: paces[a.id] ? paces[a.id].thresholdSec : thresholds[a.id] ?? null,
    paceAdjust: paces[a.id]?.adjust ?? null,
    // No test: the band's own pace, labelled (day-send.ts) — never a guessed one.
    bandThresholdPaceSec: bandThresholdSec(a.band?.paceProfile),
  }), [thresholds, inForce]);

  // The club's group plan for the displayed week (athlete_id IS NULL — that's what
  // an unscoped list returns), so a trainee's week can be seeded from the session
  // the club is actually doing instead of being retyped.
  //
  // This used to fetch the whole season once and pick the week out of it, which
  // meant 245 KB of `parsed_workouts` for the ~22 KB actually rendered. Narrowed
  // to the week and refetched on navigation instead; `cancelled` already guarded
  // the race, it just now also covers week changes.
  useEffect(() => {
    let cancelled = false;
    bearerHeaders(false)
      .then(headers => fetch(`/api/plans?coach_id=${COACH_ID}&week_start_date=${weekStart}`, { headers }))
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled) setGroupPlans(d?.plans || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [weekStart]);

  const groupPlan = useMemo(
    () => groupPlans.find((p: any) => p.week_start_date === weekStart) || null,
    [groupPlans, weekStart],
  );

  // What was said of a send is about that board: gone with another trainee, another week or an edit. Not when the save itself
  // ends the edits: who was refused, or whose watch did not take it, would be gone before it was read.
  const clearSaid = useCallback(() => { setPushResults(null); setError(null); }, []);
  useEffect(clearSaid, [clearSaid, primaryId, weekStart]);
  useEffect(() => { if (dirty) clearSaid(); }, [clearSaid, dirty]);

  // Seed the board from the primary trainee's saved plan for the week, so the
  // coach edits what exists rather than always rebuilding from blank. Skipped
  // while the board is dirty (see `dirty`). Falls back to an empty draft when
  // there's no saved plan (or the athlete_id column isn't migrated). Guards
  // against races when the trainee/week changes mid-fetch.
  useEffect(() => {
    if (dirty) return;
    setBoardWeek(weekStart);
    if (!primaryId) { setSlots({}); return; }
    let cancelled = false;
    setSlots({});
    bearerHeaders(false)
      // Already per-week by nature (this effect re-runs on weekStart), so the
      // narrowing costs nothing and saves the rest of the athlete's season.
      .then(headers => fetch(`/api/plans?coach_id=${COACH_ID}&athlete_id=${primaryId}&week_start_date=${weekStart}`, { headers }))
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (cancelled) return;
        const plan = (d?.plans || []).find((p: any) => p.week_start_date === weekStart);
        const has = noteWeek(seen.current, primaryId, weekStart, d);
        setHasPlan((p) => ({ ...p, [`${primaryId} ${weekStart}`]: has }));
        const workouts: ParsedWorkout[] = plan?.parsed_workouts?.workouts || [];
        const next: Record<number, PlanSlot> = {};
        const of = { athleteId: primaryId, name: primaryName, offsetSec: primaryOffset };
        // A saved plan row is `written` by definition, whatever it was picked from: it holds
        // the resolved paces one trainee was sent. Re-seeding it as a book slot would re-derive
        // it from whoever the board is pointed at now.
        for (const w of workouts) if (typeof w?.dayOfWeek === 'number') next[w.dayOfWeek] = { source: 'written', workout: w, of };
        setSlots(next);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [primaryId, primaryName, primaryOffset, weekStart, dirty]);

  // The week of whoever else is selected, as it was when they were picked. The board's own trainee is read above,
  // unless the board holds edits. Not read = their save is not checked, as before.
  useEffect(() => {
    if (!selectedKey) return;
    let cancelled = false;
    const others = selectedKey.split(',').filter((id, i) => (i > 0 || dirty) && seen.current[`${id} ${weekStart}`] === undefined);
    if (!others.length) return;
    bearerHeaders(false).then((headers) => Promise.all(others.map(async (id) => {
      const r = await fetch(`/api/plans?coach_id=${COACH_ID}&athlete_id=${id}&week_start_date=${weekStart}`, { headers });
      const d = r.ok ? await r.json() : null;
      if (cancelled) return;
      const has = noteWeek(seen.current, id, weekStart, d);
      setHasPlan((p) => ({ ...p, [`${id} ${weekStart}`]: has }));
    }))).catch(() => {});
    return () => { cancelled = true; };
  }, [selectedKey, weekStart, dirty]);

  const filledDays = Object.keys(slots).map(Number).sort((a, b) => a - b);

  /** `edited`: the workout of that day, changed. It is still of the trainee whose week it was loaded from. */
  const setSlot = (day: number, workout: ParsedWorkout, edited = false) => {
    setSlots(prev => {
      const was = prev[day];
      const of = edited && was?.source === 'written' ? was.of : undefined;
      return { ...prev, [day]: { source: 'written', workout: { ...workout, dayOfWeek: day }, ...(of ? { of } : {}) } };
    });
    setDirty(true);
    setPushResults(null);
  };
  const setBookSlot = (day: number, entry: LibraryEntry) => {
    // The ENTRY, not a resolved copy of it. Resolving here would mean resolving against
    // somebody — and the board has several recipients, so there is no somebody yet.
    setSlots(prev => ({ ...prev, [day]: { source: 'book', entry } }));
    setDirty(true);
    setPushResults(null);
  };
  const clearSlot = (day: number) => {
    setSlots(prev => {
      const next = { ...prev };
      delete next[day];
      return next;
    });
    setDirty(true);
  };

  const toggleSelected = (id: string) => {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
    setPushResults(null);
  };

  // Save a workout to the reusable library (fire-and-forget, refresh list).
  const saveToLibrary = useCallback(async (w: ParsedWorkout, saveAnyway = false) => {
    setLibraryFailed(null);
    setRefused(null);
    setLibraryUnread(false);
    setLibrarySaving(true);
    try {
      const res = await fetch('/api/academy/workouts', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ name: w.name, workout: w, ...(saveAnyway ? { saveAnyway } : {}) }),
      });
      const answer = await res.json().catch(() => null);
      const refusal = res.ok ? null : bookRefusal(res.status, answer, { name: w.name, what: JSON.stringify(w.steps), anyway: saveAnyway });
      if (refusal) setRefused({ workout: w, refusal });
      else if (!res.ok) setLibraryFailed('save');
      setLibraryUnread(res.ok && notCompared(answer));
      fetchLibrary();
    } catch { setLibraryFailed('save'); /* non-blocking */ } finally { setLibrarySaving(false); }
  }, [fetchLibrary]);

  /** The saved workout that is there already, in a line; the list is read again after every save. */
  const describeSaved = async (id: string) => {
    const there = library.find(w => w.id === id);
    return there ? [there.name, sessionLine(there.workout.steps || [], words)].filter(Boolean).join(' · ') : null;
  };

  const deleteLibraryWorkout = async (id: string) => {
    setLibraryFailed(null);
    try {
      const res = await fetch(`/api/academy/workouts?id=${id}`, { method: 'DELETE', headers: await bearerHeaders(false) });
      if (res.ok) setLibrary(prev => prev.filter(w => w.id !== id));
      else setLibraryFailed('delete');
    } catch { setLibraryFailed('delete'); }
  };

  // Which recipients have no resolvable paces. Today that is everybody — no band
  // has an offset set — so this drives a visible warning rather than a block:
  // their workout goes out with the paces exactly as written and with the watch's
  // pace alerts suppressed.
  const noGarmin = selected.filter(a => !a.hasGarmin);

  // Whose copy of THIS board loses days, and whose loses all of them. A missing band is a
  // warning; a missing test against a book entry is a workout that cannot be written at all,
  // because the entry holds a share of a number this trainee does not have.
  //
  // Both are asked about the BOARD and not about the trainee, which is the change the book
  // forces: a week made entirely of book entries needs no band at all, so warning that a
  // trainee has no offset would be warning about a mechanism this week does not use.
  // The board against what the trainees said they could do.
  //
  // The two sources of a day's distance are read here rather than in `plan-fit.ts`, because they
  // are two different mechanisms — a written workout carries its own estimate (or the coach's own
  // figure), a book entry only has the metres in its steps — and the pure module should be
  // testable without a fixture of parsed workouts. `getWorkoutKm(...).min` is deliberately the
  // floor of the estimate: the volume warning below should fire on a week that is unambiguously
  // too big, not on the wide end of a guess about an open block.
  const plannedDays: PlannedDay[] = useMemo(() => (
    Object.entries(slots)
      .filter(([, slot]) => !!slot)
      .map(([day, slot]) => {
        const s = slot as PlanSlot;
        const km = s.source === 'written'
          ? getWorkoutKm(s.workout).min
          : entryVolume(s.entry.steps).distanceM / 1000;
        // A session written purely in minutes has no distance to compare. 0 would read as a rest
        // day and quietly shrink the week's total, so it is "unknown" instead.
        return { dayOfWeek: Number(day), km: km > 0 ? km : null };
      })
  ), [slots]);

  const fit = useMemo(() => weekFit({
    days: plannedDays,
    recipients: selected.map(a => ({ athleteId: a.id, name: a.name, inputs: planInputs[a.id] ?? null })),
    primaryId: primary?.id ?? null,
  }), [plannedDays, selected, planInputs, primary]);

  const primaryInputs = primary ? planInputs[primary.id] ?? null : null;
  const countdown = raceCountdown(primaryInputs);
  /** Selected, and what they said was not read. They are not "without a call" either. */
  const inputsUnread = inputsFailed ? selected.filter(a => !(a.id in planInputs)).map(a => a.name) : [];
  const withoutCall = fit.uncharacterised.filter(name => !inputsUnread.includes(name));
  const clashByDay = useMemo(
    () => new Map(fit.clashes.map(c => [c.dayOfWeek, c.names])),
    [fit.clashes],
  );

  const gaps = selected.map(a => ({ athlete: a, ...weekGaps(slots, recipientOf(a)) }));
  const unresolved = gaps.filter(g => g.needsBand).map(g => g.athlete);
  const untested = gaps.filter(g => g.needsTest);
  const wouldGetNothing = gaps.filter(g => g.empty);

  /**
   * Send the board to every selected trainee.
   *
   * One save for all of them, checked before anything is written (a day somebody else changed stops it for everybody),
   * and then one watch send per trainee, not one for the whole selection, because
   * each trainee's copy is genuinely different: their band offset shifts every
   * pace, and their plan row is what their own app and adherence read. A shared
   * plan row would attribute one trainee's deliveries to another's plan.
   */
  const push = useCallback(async () => {
    if (!filledDays.length || !selected.length) return;
    setPushing(true);
    setError(null);
    setPushResults(null);
    const outcomes: PushOutcome[] = [];
    // How many trainees actually ended up with a plan row holding a book entry. That, and not
    // the watch, is what `use_count` counts: a trainee on Strava was still assigned the
    // session, and a Garmin failure is a delivery problem rather than a decision reversed.
    let bookTrainees = 0;
    const writtenDays = Object.values(slots).filter(s => s.source === 'written').length;
    const usedEntries = bookEntryIds(slots);

    try {
      // Read now and not when the board was opened. Without them nothing is priced, saved or sent: the paces would be from before the update.
      const read = usedEntries.length ? await readPaces(selected.map(a => a.id), weekStart) : { paces: {} };
      const notYours = (ids: string[]) => t('notYours', { names: selected.filter(a => ids.includes(a.id)).map(a => a.name).join(', ') });
      if (!read) { setError(t('pacesUnread')); return; }
      if ('notYours' in read) { setError(notYours(read.notYours)); return; }
      const { paces } = read;
      const ready: Array<{ athlete: AcademyAthlete; workouts: ParsedWorkout[]; paceAlerts: boolean; offset: number | null; skippedNote: string }> = [];
      for (const athlete of selected) {
        const recipient = recipientOf(athlete, paces);
        // THIS trainee's copy: written days shifted by their offset, book days derived from
        // their own threshold, and book days they have no test for left out rather than
        // guessed. See `lib/academy/plan-slot.ts`.
        const { workouts, skipped, paceAlerts, shifted, unclearFrom } = materialiseWeek(slots, recipient);
        if (unclearFrom) {
          outcomes.push({ id: athlete.id, name: athlete.name, ok: false, msg: t('pacesUnclear', { name: unclearFrom }) });
          continue;
        }
        // Naming the days rather than counting them: the coach's next move is to look at that
        // day, and `דולג יום ג׳` is the whole message.
        const skippedNote = skipped.length
          ? ` · ${t('skipped', { days: skipped.map(s => days.short[s.dayOfWeek]).join(', ') })}`
          : '';

        if (!workouts.length) {
          outcomes.push({
            id: athlete.id, name: athlete.name, ok: false,
            msg: t('allFromBookNoTest'),
          });
          continue;
        }

        ready.push({ athlete, workouts, paceAlerts, offset: shifted ? recipient.offsetSec : null, skippedNote });
      }

      // A workout still asks for its day: nothing is saved or sent for anybody. The status is written after the send, with nobody
      // reading its answer, so the server's refusal there would not be seen.
      const asked = ready.map((r) => askedDayBody({ workouts: r.workouts }, 'publish')).find(Boolean);
      if (asked) { setError(asked.error); return; }

      // Who has this very week from this board already: not saved and not sent again.
      const has = new Set<string>();
      await Promise.all(ready.map(async ({ athlete, workouts, paceAlerts, skippedNote }) => {
        const sent = sentWeeks.current[`${athlete.id} ${weekStart}`];
        if (!athlete.hasGarmin || sent?.content !== sentContent(workouts, paceAlerts)) return;
        const now = await fetch(`/api/plans?coach_id=${COACH_ID}&athlete_id=${athlete.id}&week_start_date=${weekStart}`, { headers: await bearerHeaders(false) })
          .then(r => (r.ok ? r.json() : null)).catch(() => null);
        if (!stillThere(sent, now)) return;
        has.add(athlete.id);
        outcomes.push({ id: athlete.id, name: athlete.name, ok: true, msg: `${t('alreadySent')}${skippedNote}` });
      }));
      const rest = ready.filter(({ athlete }) => !has.has(athlete.id));

      // Save the plans (individual, flat, each at THAT trainee's paces) so their app
      // and their adherence show the same numbers their watch got.
      const saveRes = rest.length ? await fetch('/api/plans', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({
          coach_id: COACH_ID,
          week_start_date: weekStart,
          original_input: '[built in-app]',
          status: 'draft',
          trainees: rest.map(({ athlete, workouts }) => ({
            athlete_id: athlete.id, parsed_workouts: { workouts }, weekVersion: seen.current[`${athlete.id} ${weekStart}`],
          })),
        }),
      }) : null;
      const saveData: SaveAnswer = await saveRes?.json().catch(() => null) ?? {};
      // Somebody else changed a day, or is saving right now: nothing was saved for anybody, so nothing is sent. The board
      // stays as it is, and pressing again is a choice made knowing what it replaces.
      if (saveRes?.status === 409 && (saveData.code === 'week_changed' || saveData.code === 'week_busy')) {
        const changed = new Map((saveData.trainees ?? []).map((c) => [c.athleteId, c]));
        for (const c of changed.values()) seen.current[`${c.athleteId} ${weekStart}`] = c.weekVersion;
        // What they hold now was not in the answer.
        setHasPlan((p) => ({ ...p, ...Object.fromEntries([...changed.keys()].map((id) => [`${id} ${weekStart}`, undefined])) }));
        for (const { athlete } of rest) {
          const theirs = changed.get(athlete.id);
          outcomes.push({ id: athlete.id, name: athlete.name, ok: false, msg: saveData.code === 'week_busy' ? t('weekBusy')
            : theirs ? t('weekChanged', { days: theirs.days.map((d) => days.short[d]).join(', ') }) : t('weekChangedOther') });
        }
        setPushResults(outcomes);
        return;
      }
      if (saveRes?.status === 403 && saveData.notYours?.length) { setError(notYours(saveData.notYours)); return; }
      const saved = new Map((saveRes?.ok ? saveData.plans ?? [] : []).map((p) => [p.athlete_id, p.plan]));
      for (const [id, plan] of saved) if (plan) seen.current[`${id} ${weekStart}`] = plan.weekVersion;
      setHasPlan((p) => ({ ...p, ...Object.fromEntries([...saved].filter(([, plan]) => plan).map(([id]) => [`${id} ${weekStart}`, true])) }));

      for (const { athlete, workouts, paceAlerts, offset, skippedNote } of rest) {
        const planId = saved.get(athlete.id)?.id;
        // A week that is up stays up through the send, and its end moves it only while it is still up.
        const whileUp = ['pushed', 'partial'].includes(saved.get(athlete.id)?.status ?? '') ? { onlyWhileSent: true } : {};
        // Not saved = not sent: their app would not show what the watch got.
        if (!planId) {
          outcomes.push({ id: athlete.id, name: athlete.name, ok: false, msg: t('saveFailed') });
          continue;
        }
        if (workouts.length > writtenDays) bookTrainees += 1;

        if (!athlete.hasGarmin) {
          // Worth saving anyway: adherence works off the plan row, and a trainee
          // on Strava has a plan to follow even with no watch to push to. And it is
          // SENT — published, not a draft — or run detail and the matcher never read it
          // (launch BL6 / N5).
          if (planId) {
            bearerHeaders().then((headers) => fetch('/api/plans', {
              method: 'PUT', headers,
              body: JSON.stringify({ plan_id: planId, status: 'pushed', ...whileUp }),
            })).catch(() => {});
          }
          outcomes.push({
            id: athlete.id, name: athlete.name, ok: !!planId,
            msg: planId ? `${t('savedNoGarmin')}${skippedNote}` : t('saveFailed'),
          });
          continue;
        }

        // They got a week from this board, and it is not known here to be this one. It may be: a workout from the book is a written one once
        // the saved week is read back. The server compares each day with what it sent them. On purpose = after the page is loaded again.
        const unlessSent = !!sentWeeks.current[`${athlete.id} ${weekStart}`];
        delete sentWeeks.current[`${athlete.id} ${weekStart}`];
        const res = await fetch('/api/garmin/push-workouts', {
          method: 'POST',
          headers: await bearerHeaders(),
          body: JSON.stringify({
            planId,
            workouts,
            athleteIds: [athlete.id],
            weekStartDate: weekStart,
            // Paces we could not resolve must not become an alert on the watch.
            // The route can only narrow this, never widen it past the academy
            // setting. `materialiseWeek` owns the answer now, because with the book in
            // play a week can be fully priced for a trainee who has no band at all —
            // and a week with one unpriced day is not fully priced even if they do.
            paceAlerts,
            ...(unlessSent ? { unlessSent } : {}),
          }),
        }).catch(() => null);
        const answer = await res?.json().catch(() => null);
        const noAnswer = !res || gotNoAnswer(res, answer);
        const data = answer ?? {};
        const results = data.results || [];
        const ok = !!res?.ok && results.length > 0 && results.every((r: any) => r.status === 'success');
        const weekVersion = saved.get(athlete.id)?.weekVersion;
        if (ok && weekVersion && tookAll(results)) sentWeeks.current[`${athlete.id} ${weekStart}`] = { content: sentContent(workouts, paceAlerts), planId, weekVersion };
        const failed = results.find((r: any) => r.status === 'failed');
        const count = t('workoutCount', { count: workouts.length });
        // The two mechanisms are reported separately because they are separate claims: the
        // offset moved the paces the coach wrote, and the test produced paces nobody wrote.
        const fromBook = workouts.length - writtenDays;
        const how = [
          writtenDays && offset ? t('pacesShifted', { offset: fmtOffsetSec(offset) }) : '',
          fromBook ? t('fromBookByTest', { count: String(fromBook) }) : '',
        ].filter(Boolean).join(' · ');
        outcomes.push({
          id: athlete.id,
          name: athlete.name,
          ok,
          msg: ok && results.every((r: { alreadySent?: boolean }) => r.alreadySent) ? `${t('alreadySent')}${skippedNote}` : ok
            ? `${t('sent', { workouts: count })}${how ? ` · ${how}` : ''}${skippedNote}${watchNotes(results.map((r: WatchNoteSource) => ({ ...r, athleteName: undefined }))).map((l) => ` · ${l}`).join('')}`
            : noAnswer ? tDoubt('noAnswer') : (failed?.error || data.message || data.error || t('pushFailed')),
        });

        // Also when nothing came back: the server does not write this plan's status, and a draft is hidden from the trainee.
        if (planId) {
          bearerHeaders().then((headers) => fetch('/api/plans', {
            method: 'PUT', headers,
            body: JSON.stringify({ plan_id: planId, status: ok ? 'pushed' : 'partial', ...whileUp }),
          })).catch(() => {});
        }
      }
      // Record the pushes against the book, after the fact and without blocking anything.
      //
      // Fire-and-forget on purpose: the count orders a list, and a failed increment costs a
      // row's position in the book. Reporting it would put an error on a screen whose
      // headline result — the workouts reached the watches — is a success.
      if (bookTrainees > 0) {
        for (const id of usedEntries) {
          bearerHeaders().then(headers => fetch('/api/academy/library', {
            method: 'PATCH', headers,
            body: JSON.stringify({ id, action: 'used', trainees: bookTrainees }),
          })).catch(() => {});
        }
        // Optimistic, so the picker's ordering and the `הורץ N פעמים` line match what just
        // happened without a refetch of the whole book.
        setBook(prev => prev.map(e => (usedEntries.includes(e.id)
          ? { ...e, useCount: e.useCount + bookTrainees, lastUsedAt: new Date().toISOString() }
          : e)));
      }
      setPushResults(outcomes);
      // Saved — the board now matches what's stored, so let it re-seed. A save that was lost, or somebody who was
      // refused, keeps the board as it is: the edits are not all stored.
      if (outcomes.every(({ id }) => saved.get(id) || has.has(id))) setDirty(false);
    } catch (err: any) {
      setError(err.message || t('pushFailed'));
      if (outcomes.length) setPushResults(outcomes);
    } finally {
      setPushing(false);
    }
  }, [filledDays, slots, selected, weekStart, recipientOf, t, tDoubt, days.short]);

  if (!athletes.length) {
    return (
      <EmptyState
        title={t('emptyTitle')}
        description={t('emptyDescription')}
      />
    );
  }

  // Narrowed here rather than inline: the panel edits absolute paces, and a book day has
  // none — the JSX below must not be able to hand it one.
  const editing = editingDay !== null ? slots[editingDay] : undefined;
  const editingWorkout = editing?.source === 'written' ? editing.workout : null;

  const whoLabel = selected.length === 0
    ? t('selectTrainees')
    : selected.length === 1
      ? selected[0].name
      : t('trainees', { count: String(selected.length) });
  const sendLabel = selected.length === 1
    ? t('sendTo', { name: selected[0].name.split(' ')[0] })
    : t('sendToCount', { count: String(selected.length) });
  // The question before it: only who has a watch is sent to. The rest get the week in the app.
  const names = (list: AcademyAthlete[]) => list.map((a) => a.name).join(', ');
  const sentTo = selected.filter((a) => a.hasGarmin);
  const askLabel = !sentTo.length ? t('askSave') : sentTo.length === 1
    ? t('sendTo', { name: sentTo[0].name.split(' ')[0] })
    : t('sendToCount', { count: String(sentTo.length) });
  // Edits made on another week, over a week that already holds a plan.
  const replaced = dirty && boardWeek && boardWeek !== weekStart ? selected.filter((a) => hasPlan[`${a.id} ${weekStart}`]) : [];
  const askReplaces = replaced.length ? t('askReplaces', { names: names(replaced), from: fmtWeekLabel(boardWeek!, locale) }) : '';
  const askWhoText = !sentTo.length ? t('askSaveWho', { week: fmtWeekLabel(weekStart, locale), names: names(noGarmin) })
    : [t('askWho', { week: fmtWeekLabel(weekStart, locale), names: names(sentTo) }), noGarmin.length ? t('noGarminWarning', { names: names(noGarmin) }) : ''].filter(Boolean).join(' ');
  const askText = [askReplaces, askWhoText].filter(Boolean).join(' ');

  return (
    <div className="space-y-5" dir="rtl">
      {/* Recipients + week */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex-1">
          <label className="block text-xs font-medium text-ink-400 mb-1.5">{t('recipients')}</label>
          <button
            onClick={() => setWhoOpen(true)}
            className="w-full bg-page border border-page rounded-xl px-3 h-11 flex items-center gap-2 text-sm text-ink-700 hover:border-brand-600"
          >
            <Users className="h-4 w-4 text-ink-400 shrink-0" />
            <span className="truncate">{whoLabel}</span>
            {selected.length === 1 && !selected[0].hasGarmin && (
              <span className="text-xs text-ink-400 shrink-0">{t('noGarminParen')}</span>
            )}
            <span className="ms-auto text-xs text-ink-400 shrink-0">{t('change')}</span>
          </button>
        </div>
        <div>
          <label className="block text-xs font-medium text-ink-400 mb-1.5">{t('week')}</label>
          <div className="flex items-center gap-1 bg-page border border-page rounded-xl h-11 px-1">
            <button onClick={() => setWeekStart(shiftWeekStart(weekStart, -1))} disabled={pushing} aria-label={t('prevWeek')} className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page">
              <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
            </button>
            <span className="text-sm text-ink-700 font-medium px-1 flex items-center gap-1.5 min-w-[150px] justify-center">
              <Calendar className="h-3.5 w-3.5 text-ink-400" /> {fmtWeekLabel(weekStart, locale)}
            </span>
            <button onClick={() => setWeekStart(shiftWeekStart(weekStart, 1))} disabled={pushing} aria-label={t('nextWeek')} className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page">
              <ChevronRight className="h-4 w-4 rtl:rotate-180" />
            </button>
          </div>
        </div>
      </div>

      {/* Whose week is on the board, once that stops being obvious. */}
      {selected.length > 1 && (
        <p className="text-xs text-ink-400 -mt-2">
          {dirty
            ? t('boardNew', { count: String(selected.length) })
            : t('boardFromPrimary', { name: primary?.name ?? '', count: String(selected.length) })}
        </p>
      )}

      {/* What the characterization call said, beside the board it was collected for.
          Context and not a warning — it is the reason the week looks the way it does — so it sits
          above the grid, while what is WRONG with the week sits below it with the pace warnings.
          Rendered only when there are answers: an empty version of this card would say "ימי אימון"
          above nothing and read as "this trainee cannot train at all". */}
      {primaryInputs && primary && (
        primaryInputs.availableDays.length > 0
        || primaryInputs.weeklyKm !== null
        || primaryInputs.limitation
        || countdown
      ) && (
        <div className="bg-page/60 border border-page rounded-xl px-4 py-3 space-y-2 -mt-1">
          <div className="flex items-center gap-x-3 gap-y-1.5 flex-wrap text-xs text-ink-500">
            <span className="text-ink-400">{t('characterizationOf', { name: primary.name })}</span>
            {primaryInputs.availableDays.length > 0 && (
              <span className="flex items-center gap-1">
                {days.short.map((d, i) => (
                  <span
                    key={i}
                    className={cn(
                      'w-5 h-5 rounded-md flex items-center justify-center text-3xs font-bold',
                      primaryInputs.availableDays.includes(i)
                        ? 'bg-brand-600/20 text-brand-600'
                        // ink-400 (4.79:1 on page) and NOT ink-300. The palette labels ink-300
                        // "1.92:1, borders only", and on this card's page-tinted backdrop it
                        // measured 1.44:1 at 10px — the audit called it invisible, correctly.
                        // The offered/not distinction does not need the text to disappear: it is
                        // carried by the filled brand chip, so the dim day can stay readable.
                        : 'text-ink-400',
                    )}
                    // All seven, with the days they did not offer dimmed rather than absent: the
                    // useful comparison is against the whole week, which is what the grid below is.
                    title={primaryInputs.availableDays.includes(i) ? t('dayAvailable') : t('dayNotOffered')}
                  >
                    {d}
                  </span>
                ))}
              </span>
            )}
            {primaryInputs.weeklyKm !== null && (
              <span>{t.rich('currentVolume', { km: String(primaryInputs.weeklyKm), num })}</span>
            )}
            {countdown && (
              <span>
                {countdown.weeks === 0
                  ? t('raceThisWeek')
                  : t.rich('raceWeeks', { weeks: String(countdown.weeks), num })}
              </span>
            )}
          </div>
          {/* Verbatim, never summarised, and the one line here with a colour on it: this is the
              sentence that keeps somebody off intervals for a month, and it was typed during the
              call for exactly this moment. */}
          {primaryInputs.limitation && (
            <p className="text-xs leading-relaxed bg-band-3/10 border border-band-3/30 text-band-3-ink rounded-lg px-3 py-2" dir="auto">
              <span className="font-semibold">{t('limitation')} </span>{primaryInputs.limitation}
            </p>
          )}
        </div>
      )}

      {inputsUnread.length > 0 && (
        <div role="status" className="flex items-center gap-2 bg-band-3/10 border border-band-3/30 text-band-3-ink rounded-xl px-4 py-1 text-xs leading-relaxed">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1 py-2">{t('inputsUnread', { names: inputsUnread.join(', ') })}</span>
          <button type="button" onClick={() => setInputsTry(n => n + 1)} className="min-h-[44px] shrink-0 font-bold">{t('inputsRetry')}</button>
        </div>
      )}

      {/* Day slots */}
      <div className="space-y-2">
        {days.short.map((label, day) => {
          const slot = slots[day];
          const clash = clashByDay.get(day);
          return (
            <div key={day} className="flex items-center gap-3 bg-card/50 border border-page/50 rounded-xl p-3">
              <div className="w-10 text-center shrink-0">
                <div className="text-xs font-bold text-ink-500">{label}</div>
              </div>
              {slot ? (
                <>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-ink-700 truncate" dir="auto">
                      {slot.source === 'book' ? slot.entry.name : slot.workout.name}
                    </div>
                    {/* A book day shows its STRUCTURE and its effort, and no pace — because it
                        holds none. Resolving one here for the display would mean picking a
                        trainee to price it against while the board is addressed to several,
                        and the first name on the list is not a neutral choice. */}
                    <div className="text-xs text-ink-400 truncate">
                      {slot.source === 'book'
                        ? <><span className="font-semibold text-brand-600">{t('bookBadge')}</span> · {bookSummary(slot.entry, t, vocab)}</>
                        : sessionLine(slot.workout.steps, words)}
                    </div>
                    {/* On the row and not in the warning stack below, because the answer is about
                        THIS day: a list at the bottom saying "ג׳ clashes" makes the coach count
                        rows to find it. Nothing is disabled — the answer is from February and the
                        coach knows things this table does not. */}
                    {clash && (
                      <div className="text-xs text-band-3-ink mt-0.5 truncate">
                        {clash.length === 1 ? t('clashOne', { name: clash[0] }) : t('clashMany', { names: clash.join(', ') })}
                      </div>
                    )}
                  </div>
                  {/* No step editor on a book day: editing it would have to write absolute
                      paces, and there is nobody yet to derive them from. The book's own
                      editor is where an entry changes — for everybody who pushes it. */}
                  {slot.source === 'written' && (
                    <button onClick={() => setEditingDay(day)} aria-label={t('editWorkout')} className="p-2.5 min-h-[44px] min-w-[44px] rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page" title={t('edit')}>
                      <Pencil className="h-4 w-4" />
                    </button>
                  )}
                  <button onClick={() => clearSlot(day)} aria-label={t('removeWorkout')} className="p-2.5 min-h-[44px] min-w-[44px] rounded-lg text-ink-400 hover:text-accent-red active:text-accent-red hover:bg-accent-red/10 active:bg-accent-red/10" title={t('remove')}>
                    <Trash2 className="h-4 w-4" />
                  </button>
                </>
              ) : (
                <div className="flex-1 flex items-center gap-2">
                  {/* A day the trainee offered and the week left empty. Said quietly, in the row's
                      own words, because an unused day is a choice at least as often as an
                      oversight — a three-day plan for somebody who offered five is normal. */}
                  <span className="text-xs flex-1 min-w-0 truncate">
                    {fit.unusedDays.includes(day)
                      ? <span className="text-ink-500">{t.rich('restFree', { free: (c) => <span className="text-brand-600">{c}</span> })}</span>
                      : <span className="text-ink-400">{t('restNone')}</span>}
                  </span>
                  <button
                    onClick={() => { setSlot(day, emptyWorkout(day, t)); setEditingDay(day); }}
                    className="flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg bg-brand-600/20 text-brand-600 hover:bg-brand-600/30 text-xs font-semibold shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" /> {t('build')}
                  </button>
                  {/* One control for all three existing sources rather than a fourth button
                      on the row: at 375px the three that were here already filled it, and
                      the sheet is also the only place the coach can see that the book and
                      the old library are two different lists. */}
                  <button
                    onClick={() => setSourceDay(day)}
                    className="flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg bg-page text-ink-500 hover:bg-ink-300/40 text-xs font-semibold shrink-0"
                  >
                    <BookOpen className="h-3.5 w-3.5" /> {t('choose')}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Two pace warnings, worst first, and they have to be told apart at a glance.
          `band-3/10` and `accent-red/10` on this background were the same pink card in the
          screenshot — so the blocking one carries a full-strength border and a bold lead,
          and the band warning keeps the softer fill it always had. The difference is real:
          a missing band still sends the coach's paces, a missing test sends nothing. */}
      {untested.length > 0 && (
        <div className="flex items-start gap-2 bg-accent-red/10 border-[1.5px] border-accent-red text-accent-red-ink rounded-xl px-4 py-3 text-xs leading-relaxed">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            <span className="font-bold">
              {untested.length === selected.length
                ? t('noTestAll')
                : t('noTestSome', { names: untested.map(g => g.athlete.name).join(', ') })}
            </span>
            {' — '}
            {wouldGetNothing.length > 0
              ? t('noTestNothingSent')
              : t('noTestSkipped')}
          </span>
        </div>
      )}
      {/* What will happen to the paces, before it happens. */}
      {unresolved.length > 0 && (
        <div className="flex items-start gap-2 bg-band-3/10 border border-band-3/30 text-band-3-ink rounded-xl px-4 py-3 text-xs leading-relaxed">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            {unresolved.length === selected.length
              ? t('noPacesAll')
              : t('noPacesSome', { names: unresolved.map(a => a.name).join(', ') })}
            {' — '}
            {t('noPacesBody')}
          </span>
        </div>
      )}
      {/* The week against what they said they run today. Softer than the pace warnings on
          purpose: those describe what the push will DO, this describes a judgement the coach is
          entitled to make and may already have made deliberately. */}
      {fit.jumps.length > 0 && (
        <div className="flex items-start gap-2 bg-band-3/10 border border-band-3/30 text-band-3-ink rounded-xl px-4 py-3 text-xs leading-relaxed">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            {fit.jumps.map(j => (
              <span key={j.athleteId} className="block">
                <span className="font-semibold">{j.name}</span>
                {' — '}
                {t.rich('jump', {
                  planned: j.partial ? t('atLeast', { km: String(j.plannedKm) }) : String(j.plannedKm),
                  pct: String(Math.round(j.jump * 100)),
                  current: String(j.currentKm),
                  num,
                })}
              </span>
            ))}
          </span>
        </div>
      )}

      {/* Who the three notes above are silent about, and why. Only once there is something to be
          silent beside — a club that was never characterised would otherwise carry this line on
          every week forever. */}
      {fit.anything && withoutCall.length > 0 && (
        <p className="text-xs text-ink-400 leading-relaxed px-1">
          {withoutCall.length === selected.length
            ? t('noCharacterizationAll')
            : t('noCharacterizationSome', { names: withoutCall.join(', ') })}
        </p>
      )}

      {noGarmin.length > 0 && (
        <div className="flex items-start gap-2 bg-page border border-page text-ink-500 rounded-xl px-4 py-3 text-xs leading-relaxed">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            {t('noGarminWarning', { names: noGarmin.map(a => a.name).join(', ') })}
          </span>
        </div>
      )}

      {libraryFailed === 'save' && <SaveFailed text={tb('saveFailed')} className="px-1" />}
      {refused && (
        <DuplicateNote
          refusal={refused.refusal}
          name={refused.workout.name}
          what={JSON.stringify(refused.workout.steps)}
          busy={librarySaving}
          onAnyway={() => void saveToLibrary(refused.workout, true)}
          describe={describeSaved}
        />
      )}
      {libraryUnread && <NotCompared />}
      {error && (
        <div className="flex items-center gap-2 bg-accent-red/10 border border-accent-red/30 text-accent-red-ink rounded-xl px-4 py-3 text-sm">
          <XCircle className="h-4 w-4 shrink-0" /> {error}
        </div>
      )}
      {pushResults && (
        <div className="space-y-1.5">
          {pushResults.map(r => (
            <div
              key={r.id}
              className={cn(
                'flex items-start gap-2 rounded-xl px-4 py-2.5 text-xs border leading-relaxed',
                r.ok ? 'bg-accent-600/10 border-accent-600/30 text-accent-900' : 'bg-accent-red/10 border-accent-red/30 text-accent-red-ink',
              )}
            >
              {r.ok ? <CheckCircle2 className="h-4 w-4 shrink-0 mt-px" /> : <XCircle className="h-4 w-4 shrink-0 mt-px" />}
              <span><span className="font-semibold">{r.name}</span> — {r.msg}</span>
            </div>
          ))}
        </div>
      )}

      {/* Push */}
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-ink-400">
          {t('workoutCount', { count: filledDays.length })} · {t('traineeCount', { count: selected.length })}
        </span>
        {readOnly ? (
          // Viewing as this coach: the same button, greyed, and a tap says why.
          <Button variant="secondary" onClick={announceReadOnly} aria-disabled className="bg-page border-page text-ink-400">
            <Send className="h-4 w-4" />
            {sendLabel}
          </Button>
        ) : (
        <Button
          variant="secondary"
          onClick={() => setAsking(true)}
          disabled={pushing || filledDays.length === 0 || selected.length === 0}
          // Sending is the one green action on this screen. `secondary` supplies
          // the pill and the border, so the fill has to bring its own foreground —
          // without it the label inherits the outline variant's blue and lands
          // blue-on-green.
          className="bg-accent-700 border-accent-700 text-white hover:opacity-90"
        >
          {pushing ? <Spinner size={16} /> : <Send className="h-4 w-4" />}
          {pushing ? t('sending') : sendLabel}
        </Button>
        )}
      </div>

      <ConfirmSheet
        open={asking}
        onOpenChange={setAsking}
        title={sentTo.length ? t('askTitle', { workouts: t('workoutCount', { count: filledDays.length }) }) : t('askSaveTitle', { workouts: t('workoutCount', { count: filledDays.length }) })}
        description={askText}
        confirmLabel={askLabel}
        cancelLabel={t('askCancel')}
        danger={false}
        onConfirm={() => void push()}
      />

      {/* Structured builder — reuses the same editor as the group planner. On save,
          also store the workout in the library for reuse. */}
      {editingDay !== null && editingWorkout && (
        <WorkoutEditorPanel
          workout={editingWorkout}
          dayName={days.full[editingDay]}
          onChange={(w) => { setSlot(editingDay, w, true); if (!mayHoldOffset({ ...editing!, workout: w } as PlanSlot)) saveToLibrary(w); }}
          onClose={() => setEditingDay(null)}
        />
      )}

      {/* Recipients */}
      {whoOpen && (
        <TraineePicker
          athletes={athletes}
          selectedIds={selectedIds}
          onToggle={toggleSelected}
          onSetAll={(ids) => { setSelectedIds(ids); setPushResults(null); }}
          onClose={() => setWhoOpen(false)}
        />
      )}

      {/* Import from the club's group plan for this week */}
      {importDay !== null && groupPlan && (
        <GroupPlanPicker
          day={importDay}
          plan={groupPlan}
          band={primary?.band ?? null}
          onPick={(w, day) => { setSlot(day, w); setImportDay(null); }}
          onPickWeek={(ws) => {
            setSlots(() => {
              const next: Record<number, PlanSlot> = {};
              for (const w of ws) if (typeof w?.dayOfWeek === 'number') next[w.dayOfWeek] = { source: 'written', workout: w };
              return next;
            });
            setDirty(true);
            setPushResults(null);
            setImportDay(null);
          }}
          onClose={() => setImportDay(null)}
        />
      )}

      {/* Where a day's workout comes from */}
      {sourceDay !== null && (
        <SourcePicker
          day={sourceDay}
          book={book.length}
          library={library.length}
          groupPlan={!!groupPlan}
          onPick={(source) => {
            const day = sourceDay;
            setSourceDay(null);
            if (source === 'book') setBookDay(day);
            else if (source === 'library') setPickerDay(day);
            else setImportDay(day);
          }}
          onClose={() => setSourceDay(null)}
        />
      )}

      {/* The book */}
      {bookDay !== null && (
        <BookPicker
          day={bookDay}
          entries={book}
          onPick={(entry) => { setBookSlot(bookDay, entry); setBookDay(null); }}
          onClose={() => setBookDay(null)}
        />
      )}

      {/* Library picker */}
      {pickerDay !== null && (
        <LibraryPicker
          day={pickerDay}
          library={library}
          onPick={(w) => { setSlot(pickerDay, w); setPickerDay(null); }}
          onDelete={deleteLibraryWorkout}
          deleteFailed={libraryFailed === 'delete'}
          onClose={() => { setPickerDay(null); setLibraryFailed(null); }}
        />
      )}
    </div>
  );
}

/**
 * Who this week's board goes to.
 *
 * A sheet rather than an inline list: the board is the screen, and a checkbox row
 * per trainee would push it off the fold. Each row states the two things that
 * change what the trainee receives — their band's pace offset, and whether there
 * is a watch to push to.
 */
function TraineePicker({
  athletes, selectedIds, onToggle, onSetAll, onClose,
}: {
  athletes: AcademyAthlete[];
  selectedIds: string[];
  onToggle: (id: string) => void;
  onSetAll: (ids: string[]) => void;
  onClose: () => void;
}) {
  const t = useTranslations('academyPlanComposer');
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();
  const shown = query ? athletes.filter(a => personMatches(a.name, query)) : athletes;
  const allSelected = athletes.length > 0 && selectedIds.length === athletes.length;

  return (
    <Sheet
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={(
        <span className="flex items-center justify-center gap-2">
          <Users className="h-4 w-4 text-brand-600" /> {t('pickerTitle', { count: String(selectedIds.length) })}
        </span>
      )}
      bodyClassName="px-2"
    >
      <div dir="rtl" className="space-y-2">
        {athletes.length > 8 && (
          <div className="flex items-center gap-2 bg-page border border-page rounded-xl px-3 h-11 mx-1">
            <Search className="h-4 w-4 text-ink-400 shrink-0" />
            <input aria-label={t('pickerSearch')}
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder={t('pickerSearch')}
              className="flex-1 bg-transparent text-sm text-ink-700 placeholder:text-ink-400 focus:outline-none"
            />
          </div>
        )}

        <button
          onClick={() => onSetAll(allSelected ? [] : athletes.map(a => a.id))}
          className="mx-1 text-xs font-semibold text-brand-600 min-h-[44px] px-2"
        >
          {allSelected ? t('clearSelection') : t('selectAll')}
        </button>

        {shown.map(a => {
          const on = selectedIds.includes(a.id);
          const off = offsetLabel(a, t);
          return (
            <button
              key={a.id}
              onClick={() => onToggle(a.id)}
              className="w-full flex items-center gap-3 p-3 rounded-xl bg-card border border-page hover:bg-page/50 text-start"
            >
              <span className={cn(
                'w-5 h-5 rounded-md border-[1.5px] flex items-center justify-center shrink-0',
                on ? 'bg-brand-600 border-brand-600 text-white' : 'border-ink-300',
              )}>
                {on && <Check className="h-3 w-3" />}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-medium text-ink-700 truncate" dir="auto">{a.name}</span>
                <span className="block text-xs text-ink-400 truncate">
                  {a.band ? levelName(a.band.name) : t('noBand')}{a.hasGarmin ? '' : ` · ${t('noGarmin')}`}
                </span>
              </span>
              <span className={cn(
                'text-3xs font-bold rounded-full px-2 py-0.5 shrink-0',
                off ? 'bg-brand-600/12 text-brand-600' : 'bg-band-3/12 text-band-3-ink',
              )}>
                {off || t('noPace')}
              </span>
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

/**
 * Seed a slot (or the whole week) from the club's group plan.
 *
 * The lane selector is the honest part. A club week carries up to three pace
 * lanes and the academy has six bands, so something has to choose; the trainee's
 * band picks a default, the chosen lane is stated, and the coach can change it.
 * When the week's lanes are identical — the common case, one pace for everybody —
 * there is nothing to choose and the selector is hidden rather than shown as
 * three identical options.
 */
function GroupPlanPicker({
  day, plan, band, onPick, onPickWeek, onClose,
}: {
  day: number;
  plan: any;
  band: AcademyBand | null;
  onPick: (w: ParsedWorkout, day: number) => void;
  onPickWeek: (ws: ParsedWorkout[]) => void;
  onClose: () => void;
}) {
  const t = useTranslations('academyPlanComposer');
  const words = useLineWords();
  const days = dayNames(t);
  const differs = useMemo(() => lanesDiffer(plan?.parsed_workouts), [plan]);
  const suggested = laneForBand(band?.bandNumber);
  const [lane, setLane] = useState<Lane | null>(differs ? suggested : 1);

  const workouts = useMemo(
    () => (lane ? laneWorkouts(plan?.parsed_workouts, lane) : []),
    [plan, lane],
  );
  // The day the coach opened the sheet on comes first — that's the slot being
  // filled — with the rest of the week behind it for a different day's session.
  const ordered = useMemo(
    () => [...workouts].sort((a, b) => (a.dayOfWeek === day ? -1 : b.dayOfWeek === day ? 1 : a.dayOfWeek - b.dayOfWeek)),
    [workouts, day],
  );

  return (
    <Sheet
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={(
        <span className="flex items-center justify-center gap-2">
          <ArrowDownToLine className="h-4 w-4 text-brand-600" /> {t('groupImportTitle', { day: days.full[day] })}
        </span>
      )}
      bodyClassName="px-2"
    >
      <div dir="rtl" className="space-y-3">
        {differs && (
          <div className="mx-1 space-y-2">
            <p className="text-xs text-ink-500">{t('groupWhichPace')}</p>
            <div className="flex gap-2">
              {([1, 2, 3] as Lane[]).map(l => (
                <button
                  key={l}
                  onClick={() => setLane(l)}
                  className={cn(
                    'flex-1 min-h-[44px] rounded-xl text-xs font-bold border',
                    lane === l ? 'bg-brand-600 border-brand-600 text-white' : 'bg-page border-page text-ink-500',
                  )}
                >
                  {t('groupLane', { mark: LANE_MARKS[l], lane: String(l) })}
                </button>
              ))}
            </div>
            {lane === null ? (
              <p className="flex items-start gap-2 text-xs text-band-3-ink leading-relaxed">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                {t('groupNoBand')}
              </p>
            ) : lane === suggested ? (
              <p className="text-xs text-accent-900 leading-relaxed">
                {t('autoPicked', { band: levelName(band?.name) })}
              </p>
            ) : null}
          </div>
        )}

        {lane === null ? null : ordered.length === 0 ? (
          <p className="text-sm text-ink-400 text-center py-8">
            {t('groupEmpty')}
          </p>
        ) : (
          <>
            {ordered.map((w, i) => (
              <button
                key={`${w.dayOfWeek}-${i}`}
                onClick={() => onPick(w, day)}
                className="w-full flex items-center gap-3 p-3 rounded-xl bg-card border border-page hover:bg-page/50 text-start"
              >
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium text-ink-700 truncate" dir="auto">{w.name}</span>
                  <span className="block text-xs text-ink-400 truncate">
                    {days.short[w.dayOfWeek]} · {sessionLine(w.steps || [], words)}
                  </span>
                </span>
              </button>
            ))}
            <div className="pt-1 px-1">
              <Button onClick={() => onPickWeek(workouts)} className="w-full justify-center">
                <ArrowDownToLine className="h-4 w-4" /> {t('groupImportWeek')}
              </Button>
              <p className="text-[11px] text-ink-400 mt-2 leading-relaxed">
                {t('groupImportWeekNote')}
              </p>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

function LibraryPicker({
  day, library, onPick, onDelete, deleteFailed, onClose,
}: {
  day: number;
  library: LibraryWorkout[];
  onPick: (w: ParsedWorkout) => void;
  onDelete: (id: string) => void;
  deleteFailed?: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('academyPlanComposer');
  const words = useLineWords();
  /** The library is one for all coaches, and a deleted workout is gone: asked first. */
  const [removing, setRemoving] = useState<LibraryWorkout | null>(null);
  return (
    <>
    <Sheet
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={(
        <span className="flex items-center justify-center gap-2">
          <BookOpen className="h-4 w-4 text-brand-600" /> {t('libraryTitle', { day: dayNames(t).full[day] })}
        </span>
      )}
      bodyClassName="px-2"
    >
      <div dir="rtl">
        {deleteFailed && <SaveFailed action className="px-3 pb-2" />}
        {library.length === 0 ? (
          <p className="text-sm text-ink-400 text-center py-8">
            {t('libraryEmpty')}
          </p>
        ) : (
          library.map(item => (
            <div key={item.id} className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-page/50 transition-colors">
              <button onClick={() => onPick(item.workout)} className="flex-1 min-w-0 text-start min-h-[44px]">
                <div className="font-medium text-ink-700 text-sm truncate" dir="auto">{item.name}</div>
                <div className="text-xs text-ink-400 truncate">
                  {sessionLine(item.workout.steps || [], words)}
                </div>
              </button>
              <button onClick={() => setRemoving(item)} className="p-2.5 min-h-[44px] min-w-[44px] rounded-lg text-ink-400 hover:text-accent-red active:text-accent-red hover:bg-accent-red/10 active:bg-accent-red/10 shrink-0" title={t('libraryRemove')} aria-label={t('libraryRemove')}>
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))
        )}
      </div>
    </Sheet>
    <ConfirmSheet
      open={!!removing}
      onOpenChange={(o) => { if (!o) setRemoving(null); }}
      title={removing ? t('libraryRemoveTitle', { name: removing.name }) : ''}
      description={t('libraryRemoveAsk')}
      confirmLabel={t('libraryRemoveYes')}
      cancelLabel={t('askCancel')}
      onConfirm={() => { if (removing) onDelete(removing.id); }}
    />
    </>
  );
}

/**
 * Which of the three sources a day comes from.
 *
 * A chooser and not three buttons on the row, for the reason the row comment gives — but it
 * also puts a real question in front of the coach in words: the academy currently has TWO
 * lists of saved workouts. `ספר האימונים` (migration 109) stores shares of a threshold and
 * prices them per trainee; `ספרייה` (migration 020) stores one coach's absolute paces and was
 * filled automatically by every workout ever built on this board. They overlap, and which one
 * survives is Ofer's call rather than something to settle by deleting a button. Until then the
 * sheet states what each one is, which is the least this screen can do about it.
 */
function SourcePicker({
  day, book, library, groupPlan, onPick, onClose,
}: {
  day: number;
  book: number;
  library: number;
  groupPlan: boolean;
  onPick: (source: 'book' | 'library' | 'group') => void;
  onClose: () => void;
}) {
  const t = useTranslations('academyPlanComposer');
  const sources: {
    key: 'book' | 'library' | 'group';
    icon: React.ReactNode;
    title: string;
    note: string;
    count: number | null;
    disabled: boolean;
  }[] = [
    {
      key: 'book', icon: <BookOpen className="h-4 w-4 text-brand-600" />,
      title: t('sourceBook'),
      note: t('sourceBookNote'),
      count: book, disabled: book === 0,
    },
    {
      key: 'group', icon: <ArrowDownToLine className="h-4 w-4 text-brand-600" />,
      title: t('sourceGroup'),
      note: groupPlan ? t('sourceGroupNote') : t('sourceGroupNone'),
      count: null, disabled: !groupPlan,
    },
    {
      key: 'library', icon: <Archive className="h-4 w-4 text-ink-400" />,
      title: t('sourceLibrary'),
      note: t('sourceLibraryNote'),
      count: library, disabled: library === 0,
    },
  ];

  return (
    <Sheet
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={<span className="flex items-center justify-center gap-2">{t('sourceTitle', { day: dayNames(t).full[day] })}</span>}
      bodyClassName="px-2"
    >
      <div dir="rtl" className="space-y-2">
        {sources.map(s => (
          <button
            key={s.key}
            onClick={() => onPick(s.key)}
            disabled={s.disabled}
            className="w-full flex items-center gap-3 p-3 rounded-xl bg-card border border-page text-start hover:bg-page/50 disabled:opacity-40"
          >
            <span className="shrink-0">{s.icon}</span>
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-medium text-ink-700 truncate">{s.title}</span>
              <span className="block text-xs text-ink-400">{s.note}</span>
            </span>
            {s.count !== null && (
              <span className="text-2xs font-bold rounded-full px-2 py-0.5 shrink-0 bg-page text-ink-500 tabular-nums">
                {s.count}
              </span>
            )}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

/**
 * Pick an entry out of the book.
 *
 * The canon first and the coach's own shelf after it, which is the book's own order and the
 * order that matters here: the academy's session is the default, and a private draft is the
 * exception a coach reaches for deliberately. Nothing in this sheet shows a pace — see
 * `bookSummary`, and the note at the bottom, which is on screen because a coach looking for
 * the pace and not finding one would otherwise read it as broken.
 */
function BookPicker({
  day, entries, onPick, onClose,
}: {
  day: number;
  entries: LibraryEntry[];
  onPick: (entry: LibraryEntry) => void;
  onClose: () => void;
}) {
  const t = useTranslations('academyPlanComposer');
  const vocab = useBookVocab();
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const matched = filterLibrary(entries, { query: q });
    return [...matched].sort((a, b) => {
      if (a.scope !== b.scope) return a.scope === 'academy' ? -1 : 1;
      return b.useCount - a.useCount;
    });
  }, [entries, q]);

  return (
    <Sheet
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={(
        <span className="flex items-center justify-center gap-2">
          <BookOpen className="h-4 w-4 text-brand-600" /> {t('bookTitle', { day: dayNames(t).full[day] })}
        </span>
      )}
      bodyClassName="px-2"
    >
      <div dir="rtl" className="space-y-2">
        {entries.length > 8 && (
          <div className="flex items-center gap-2 bg-page border border-page rounded-xl px-3 h-11 mx-1">
            <Search className="h-4 w-4 text-ink-400 shrink-0" />
            <input aria-label={t('searchWorkout')}
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder={t('searchWorkout')}
              className="flex-1 bg-transparent text-[16px] text-ink-700 placeholder:text-ink-400 focus:outline-none"
            />
          </div>
        )}

        {shown.length === 0 ? (
          <p className="text-sm text-ink-400 text-center py-8">
            {entries.length === 0 ? t('bookEmpty') : t('bookNoMatch')}
          </p>
        ) : shown.map(entry => (
          <button
            key={entry.id}
            onClick={() => onPick(entry)}
            className="w-full flex items-center gap-3 p-3 rounded-xl bg-card border border-page text-start hover:bg-page/50"
          >
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-medium text-ink-700 truncate" dir="auto">{entry.name}</span>
              {/* No kind label: it printed `אינטרוולים · 6×1000 · 9.5 ק"מ · אינטרוולים`,
                  which is the same word twice on a line 200px wide. The shape and the effort
                  are what tell two interval sessions apart; the kind tells them apart from
                  nothing. */}
              <span className="block text-xs text-ink-400 truncate">{bookSummary(entry, t, vocab)}</span>
            </span>
            {/* Which shelf, because pushing the academy's session and pushing your own draft
                are different acts — and the canon is what the trainee's coach would expect
                to see in their week. */}
            <span className={cn(
              'text-3xs font-bold rounded-full px-2 py-0.5 shrink-0',
              entry.scope === 'academy' ? 'bg-brand-600/12 text-brand-600' : 'bg-page text-ink-500',
            )}>
              {entry.scope === 'academy' ? t('scopeAcademy') : t('scopeMine')}
            </span>
          </button>
        ))}

        <p className="text-[11px] text-ink-400 leading-relaxed px-1 pt-1">
          {t('bookNote')}
        </p>
      </div>
    </Sheet>
  );
}

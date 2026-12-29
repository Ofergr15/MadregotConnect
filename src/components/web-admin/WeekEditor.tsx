'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { WatchNotes, type WatchNoteSource } from '@/components/WatchNotes';
import type { ParsedWorkout } from '@/lib/ai/types';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { useFeature } from '@/lib/features/use-feature';
import { getDisplayWeekStart, formatPlanWeekRange } from '@/lib/plans/workout-parsing';
import { addDaysToDateStr, cn, israelToday } from '@/lib/utils';
import { ConfirmSheet, Spinner } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { PlanVerifyCard } from '@/app/(app)/dashboard/plan/new/PlanVerifyCard';
import {
  DAY_HE, STEP_TYPES, emptyRow, parsePastedRows, rowProblems, rowsToWorkouts, unreadCells, workoutsToRows, type PlanRow, type StepType,
} from '@/lib/web-admin/plan-table';
import { useLeaveWarning } from '@/lib/plans/leave-warning';
import { isPdf, storeWeekTrainingPdf } from '@/lib/plans/week-pdf';
import { oldPlannerFor } from '@/lib/web-admin/planner-door';
import { HOUR_PASSED } from '@/lib/publish/passed-hour';
import { hourChoices, startHour, type Hour } from '@/lib/plan-builder/hour-choice';
import type { MessageApproval } from '@/lib/plan-builder/message-approval';
import { israelWallToUtc } from '@/lib/plan-builder/schedule';
import { ADMIN_BASE } from './nav';
import { OldDraftNote } from './OldDraftNote';
import { PlannerGaps } from './PlannerGaps';
import { WeekSend } from './WeekSend';
import { WeekSource } from './WeekSource';

// The workout-entry screen (מדרגות web step 1). Every call is an existing plan-builder route —
// GET/PUT /api/plan-builder/weeks/{week}, .../lock, .../copy-last, .../publish, .../push — the same
// versioned draft → publish → Garmin push path the native ניהול plan builder uses. Nothing new is
// written here; the table only reshapes the week body (lib/web-admin/plan-table.ts).

interface Version { id: string | null; version: number; state: string; publish_at: string | null; late?: boolean; draftVersion?: string | null; body: { workouts: ParsedWorkout[] } }
interface Push { sent: number; failed: number; reconnect: number; backoff: number; pending: number; athletes?: WatchNoteSource[]; before?: { runners: number; at: string } }
interface WeekState {
  week: string;
  published: Version | null;
  draft: Version | null;
  /** Null with `audienceUnread`: who a publish reaches was not read. Never shown as 0. */
  audience?: { runners: number; garmin: number; academy: number } | null;
  audienceUnread?: true;
  diff?: { message: string | null; changes: unknown[] };
  lock?: { state: 'free' | 'mine' | 'other'; editorName: string | null };
  push: Push | null;
  /** The message goes out only after an approval, or that was not read. Not there = it goes with the week. */
  messageApproval?: MessageApproval;
  /** For how many it is not known whether the message about this week reached them. */
  messageNotKnown?: number;
  /** Timed for this hour, and the trainee was not in the academy then: it did not go out. */
  notSentAt?: string;
}
type Publish = 'scheduled' | 'now';
type Msg = { kind: 'ok' | 'err'; text: string } | null;
/** What the plan-builder routes answer: their own fields, plus the error shape (lib/plan-builder/route-helpers.ts). */
type Json = Record<string, unknown> & { code?: string; error?: string; lock?: { editorName?: string | null }; scheduled?: boolean; publishAt?: string; announceAt?: string | null; notTold?: boolean; notSentAt?: string; messageApproval?: MessageApproval };

/** Which save of the week this is: another one means that somebody saved, timed or published it since. */
const saveOf = (s: WeekState | null) => JSON.stringify([s?.draft?.draftVersion ?? s?.draft?.id ?? null, s?.draft?.state ?? null, s?.draft?.publish_at ?? null, s?.published?.id ?? null]);

/** The draft a save is made on, for the PUT: 'none' = there was none stored. Undefined = a draft whose save is not known, and the server does not check. */
const madeOn = (s: WeekState | null) => s?.draft?.draftVersion ?? (s?.draft?.id ? undefined : 'none');

/** The published week it is made beside, the same way. */
const madeBeside = (s: WeekState | null) => (s?.published ? s.published.id ?? undefined : 'none');

const WEEK_RE = /^\d{4}-\d{2}-\d{2}$/;
const isSunday = (w: string) => WEEK_RE.test(w) && new Date(`${w}T12:00:00Z`).getUTCDay() === 0;

async function call(path: string, init?: RequestInit) {
  const res = await fetch(path, { ...init, headers: await bearerHeaders(true), cache: 'no-store' });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json: json as Json };
}

const ilTime = (iso: string) => new Date(iso).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

const ilDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('he-IL', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'numeric' });

/** When the message goes out, in Israel: its hour, and whether that is a later day than today (none goes out at night). */
function tellTime(iso: string): { at: string; tomorrow: boolean } {
  const at = new Date(iso);
  return { at: at.toLocaleTimeString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' }), tomorrow: israelToday(at) > israelToday() };
}

export function WeekEditor() {
  const t = useTranslations('webAdmin.week');
  const tw = useTranslations('webAdmin');
  const router = useRouter();
  const sp = useSearchParams();
  const qWeek = sp.get('week') ?? '';
  const week = isSunday(qWeek) ? qWeek : getDisplayWeekStart(new Date());
  const athleteId = sp.get('athleteId');
  const qs = athleteId ? `?athleteId=${encodeURIComponent(athleteId)}` : '';
  const base = `/api/plan-builder/weeks/${week}`;

  const [data, setData] = useState<WeekState | null>(null);
  const [original, setOriginal] = useState<ParsedWorkout[]>([]);
  const [rows, setRows] = useState<PlanRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [lockedBy, setLockedBy] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'copy' | 'publish' | 'push' | 'down' | 'load' | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  /** The week was saved somewhere else since it was read here, so this was refused. It stays until one of its two ways out is taken. */
  const [conflict, setConflict] = useState<'save' | 'copy' | Publish | null>(null);
  /** A refused publish that is wanted anyway: the week that would go out is in the table, and waits for a yes. */
  const [review, setReview] = useState<Publish | null>(null);
  const focused = useRef<number | null>(null);
  // Item 153: with nothing chosen the week goes up now and the runners are told at the next round hour. Off or not read = as before.
  const hourTell = useFeature('saturday_plan_push');
  const [tellNow, setTellNow] = useState(false);
  // Item 145: the day and hour the week goes out at, seen and chosen here. Off or not read = the one fixed hour, as before.
  const picksHour = useFeature('coach_plan_deadline');
  const [hour, setHour] = useState<Hour | null>(null);
  // Question 86: the table in place of the old planner. The club's week only: a trainee's own was never in that page.
  const replacesOld = useFeature('web_plan_table') && !athleteId;
  // 139d-N20: the old page is closed to this person, so nothing here leads to it.
  const [closedOn, panelOn] = [useFeature('web_old_planner_closed'), useFeature('web_admin')];
  const oldClosed = replacesOld && closedOn && panelOn;
  /** The table as it was before an old draft filled it. Good while `on` is the week that is open here: a save, another week or another reading ends it. */
  const [undo, setUndo] = useState<{ on: WeekState; back: () => void; typedAt: number } | null>(null);
  const [reading, setReading] = useState(false);
  /** The file the rows were read from, until they are saved: it becomes the week's PDF, as in the old planner. */
  const readFrom = useRef<{ week: string; file: File } | null>(null);
  /** The rows did not come from the stored draft (a file, or a week that was taken down): checked against it before they are saved. */
  const notStored = useRef(false);
  /** Goes up with every change in the table: what is typed while a save is on its way is not in it. */
  const typed = useRef(0);
  /** Taken before the first wait of an action, asked after it: was the table changed since? Then it is not replaced. */
  const sinceNow = useCallback(() => { const was = typed.current; return () => typed.current !== was; }, []);
  /** The week as it stood when an action was refused. "Anyway" goes over that one only: one more save since is refused again. */
  const theirs = useRef<WeekState | null>(null);
  /** The week as it was when reading a file was agreed to. It counts as seen only once the file is in the table. */
  const askedOn = useRef<WeekState | null>(null);
  /** The save that is on its way. One at a time: the next is made on this one's answer. */
  const saving = useRef<Promise<boolean> | null>(null);
  /** The week as the last save left it: a publish right after it sends out that one and no other. */
  const lastSave = useRef<WeekState | null>(null);
  /** The rows of a week that was taken down: the server then has neither a draft nor a published week to give back. */
  const takenDown = useRef<{ rows: PlanRow[]; original: ParsedWorkout[] } | null>(null);
  /** Closing the tab, another page of the site or another week: asked first while something here is not saved. */
  const leaving = useLeaveWarning(dirty && !!data, (href) => router.push(href));
  /** What is in the table at this moment, for an action that waited since it was drawn. */
  const latest = useRef({ data, rows, original, dirty });
  latest.current = { data, rows, original, dirty };
  const now = useRef({ open: base + qs, quiet: true, save: '' });
  now.current = { open: base + qs, quiet: !dirty && !reading && !busy, save: saveOf(data) };

  const errText = useCallback((r: { status: number; json: Json }) => {
    if (r.status === 403 && r.json?.notSentAt) return t('statusTraineeLeft', { at: ilTime(r.json.notSentAt) });
    if (r.json?.code === 'no_athlete') return t('noAthleteRow');
    if (r.json?.code === 'migration_pending') return t('migrationPending');
    if (r.status === 409 && r.json?.lock) return t('lockedBy', { name: r.json.lock.editorName || t('someone') });
    return r.json?.error ? String(r.json.error) : tw('error');
  }, [t, tw]);

  const adopt = useCallback((s: WeekState) => {
    const body = s.draft?.body ?? s.published?.body ?? { workouts: [] };
    const ws = Array.isArray(body.workouts) ? body.workouts : [];
    const kept = s.draft || s.published ? null : takenDown.current;
    takenDown.current = kept;
    setData(s);
    setOriginal(kept?.original ?? ws);
    setRows(kept?.rows ?? workoutsToRows(ws));
    setDirty(!!kept);
    setConflict(null);
    setReview(null);
    notStored.current = !!kept;
  }, []);

  /** `stay`: asked when the answer is here; true = the table is left as it is. */
  const load = useCallback(async (stay?: () => boolean) => {
    setLoadErr(null);
    const r = await call(`${base}${qs}`);
    if (stay?.() || now.current.open !== base + qs) return; // or a late answer, of a week that is not open any more
    if (!r.ok) { setLoadErr(errText(r)); return; }
    adopt(r.json as unknown as WeekState);
  }, [base, qs, adopt, errText]);

  useEffect(() => { setData(null); setMsg(null); setConflict(null); setReview(null); setHour(null); theirs.current = null; askedOn.current = null; readFrom.current = null; takenDown.current = null; void load(); }, [load]);

  // Soft edit lock: take it, heartbeat every 30 s, give it back on leave (plan-builder lock route).
  useEffect(() => {
    let alive = true;
    let other = false;
    const take = async () => {
      const r = await call(`${base}/lock${qs}`, { method: 'POST' });
      if (!alive) return;
      setLockedBy(r.status === 409 ? (r.json?.lock?.editorName || t('someone')) : null);
      // They finished: what they saved is loaded before anything is written here.
      if (r.ok && other) {
        const more = sinceNow();
        if (now.current.quiet) void load(() => { if (more()) notStored.current = true; return more(); });
        else notStored.current = true;
      }
      other = r.status === 409 || (other && !r.ok); // a failed check is not "they left"
    };
    void take();
    const id = setInterval(take, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
      void bearerHeaders(false).then((headers) => fetch(`${base}/lock${qs}`, { method: 'DELETE', headers, keepalive: true }).catch(() => {}));
    };
  }, [base, qs, t, load, sinceNow]);

  // Back to this tab with nothing typed in it: what another tab or person saved meanwhile is shown, before anything is written on the old week.
  useEffect(() => {
    if (!data) return;
    const look = async () => {
      if (document.visibilityState !== 'visible' || !now.current.quiet) return;
      const r = await call(`${base}${qs}`).catch(() => null);
      if (!r?.ok || now.current.open !== base + qs || !now.current.quiet) return;
      const fresh = r.json as unknown as WeekState;
      if (saveOf(fresh) !== now.current.save) adopt(fresh);
    };
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [data, base, qs, adopt]);

  const readOnly = !!lockedBy || reading;
  const edit = (next: PlanRow[]) => { typed.current += 1; setRows(next); setDirty(true); setMsg(null); setReview(null); };
  const setCell = (i: number, patch: Partial<PlanRow>) => edit(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const addRowAfter = (i: number) => {
    const r = rows[i];
    edit([...rows.slice(0, i + 1), { ...emptyRow(r.day, r.name), src: r.src }, ...rows.slice(i + 1)]);
  };
  const addSession = () => {
    const last = rows[rows.length - 1];
    edit([...rows, emptyRow(last ? Math.min(6, last.day + 1) : 0)]);
  };
  const deleteRow = (i: number) => {
    const r = rows[i];
    edit(r.locked ? rows.filter((x) => x.src !== r.src) : rows.filter((_, j) => j !== i));
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (readOnly) return;
    const text = e.clipboardData.getData('text/plain');
    if (!/[\t\n]/.test(text.trim())) return; // one cell: let the input take it
    e.preventDefault();
    const at = focused.current;
    const here = at != null ? rows[at] : undefined;
    const { rows: pasted, skipped } = parsePastedRows(text, week, here?.day ?? 0);
    if (!pasted.length) { setMsg({ kind: 'err', text: t('skipped', { lines: skipped.join(', ') }) }); return; }
    const blank = here && !here.locked && !here.duration && !here.pace && !here.notes && !here.reps && here.src == null;
    const next = at == null ? [...rows, ...pasted]
      : [...rows.slice(0, blank ? at : at + 1), ...pasted, ...rows.slice(at + 1)];
    edit(next);
    setMsg({ kind: skipped.length ? 'err' : 'ok', text: [t('pasted', { count: pasted.length }), skipped.length ? t('skipped', { lines: skipped.join(', ') }) : ''].filter(Boolean).join(' · ') });
  };

  /** False = a cell was not read; the message names it. */
  const allRead = (): boolean => {
    const cells = unreadCells(rows).map((c) => `${[c.name, t(`cols.${c.field}`)].filter(Boolean).join(' · ')}: \u2068${c.text}\u2069`);
    if (cells.length) setMsg({ kind: 'err', text: t('notSavedUnread', { cells: cells.join(', ') }) });
    return !cells.length;
  };

  /** The week as the server has it now. Null = not read (the page says so), or another week is open by now. */
  const stored = async (): Promise<WeekState | null> => {
    const r = await call(`${base}${qs}`).catch(() => null);
    if (now.current.open !== base + qs) return null;
    if (!r?.ok) { setMsg({ kind: 'err', text: t('source.weekNotRead') }); return null; }
    return r.json as unknown as WeekState;
  };

  /** 409 draft_changed: said, the table left as it is, and the week that stands now is kept for "anyway". Not read = said, and "anyway" reads it first (`standing`). */
  const refused = async (what: 'save' | 'copy' | Publish, again = false) => {
    setReview(null);
    setConflict(what);
    setMsg(again ? { kind: 'err', text: t('conflict.again') } : null);
    theirs.current = null;
    const r = await call(`${base}${qs}`).catch(() => null);
    if (now.current.open !== base + qs) return;
    if (r?.ok) theirs.current = r.json as unknown as WeekState;
    else setMsg({ kind: 'err', text: t('source.weekNotRead') });
  };

  /** What "anyway" goes over: the week as it was read at the refusal. Not read then = it is read now and nothing is written: the next tap does. */
  const standing = async (): Promise<WeekState | null> => {
    if (theirs.current) return theirs.current;
    const fresh = await stored();
    if (!fresh) return null;
    theirs.current = fresh;
    setMsg({ kind: 'err', text: t('conflict.readNow') });
    return null;
  };

  /** One click, one PUT: a refused save is never sent again by itself. `anyway`: over what was saved since, after it was said. */
  const save = (anyway = false): Promise<boolean> => {
    saving.current ??= saveOnce(anyway).finally(() => { saving.current = null; });
    return saving.current;
  };
  const saveOnce = async (anyway: boolean): Promise<boolean> => {
    if (!allRead()) return false;
    const more = sinceNow();
    setBusy('save');
    try {
      // Kept here and not in `data`: when this save fails, the next one is still checked against what the table was made on.
      let seen = data;
      if (anyway || notStored.current) {
        const fresh = anyway ? await standing() : await stored();
        if (!fresh) return false;
        if (!anyway && saveOf(fresh) !== saveOf(data) && !window.confirm(t('source.changedSave'))) return false;
        seen = fresh;
      }
      const workouts = rowsToWorkouts(rows, original);
      const from = readFrom.current;
      const wasTimed = picksHour && seen?.draft?.state === 'scheduled' && !seen.draft.late;
      const r = await call(`${base}${qs}`, { method: 'PUT', body: JSON.stringify({ body: { workouts }, ...(wasTimed ? { keepTiming: true } : {}), draftVersion: madeOn(seen), publishedId: madeBeside(seen) }) });
      if (r.ok && from?.week === week && isPdf(from.file)) void storeWeekTrainingPdf(from.file, week);
      if (now.current.open !== base + qs) return false;
      if (r.status === 409 && r.json?.code === 'draft_changed') {
        await refused('save', anyway);
        return false;
      }
      if (!r.ok) { setMsg({ kind: 'err', text: errText(r) }); return false; }
      readFrom.current = null;
      takenDown.current = null;
      const saved = r.json?.draft as Version | undefined;
      lastSave.current = saved ? { ...seen!, draft: saved, notSentAt: undefined } : null;
      if (lastSave.current) setData(lastSave.current);
      setConflict(null);
      notStored.current = false;
      // Typed since: it stays in the table, as not saved, on the draft this save made. A publish that waited stops here.
      if (!more()) await load(more);
      setMsg(!wasTimed ? { kind: 'ok', text: t('saved') }
        : saved?.state === 'scheduled' && saved.publish_at ? { kind: 'ok', text: t('savedTimed', { at: ilTime(saved.publish_at) }) }
        : { kind: 'err', text: t('savedNotTimed') });
      return !more();
    } finally { setBusy(null); }
  };

  /** The other way out: theirs in the table, in place of what was typed. Not read = the table stays. */
  const loadTheirs = async (): Promise<WeekState | null> => {
    if (dirty && !window.confirm(t('conflict.loadConfirm'))) return null;
    const more = sinceNow();
    setBusy('load');
    try {
      const fresh = await stored();
      if (!fresh || more()) return null;
      readFrom.current = null;
      takenDown.current = null;
      adopt(fresh);
      setMsg(null);
      return fresh;
    } finally { setBusy(null); }
  };

  /** "Publish anyway" sends nothing yet: what would go out is put in the table and named, and then it is asked. */
  const showWhatGoesOut = async (mode: Publish) => {
    const fresh = await loadTheirs();
    if (!fresh) return;
    if (fresh.draft?.id) setReview(mode);
    else setMsg({ kind: 'err', text: t('conflict.noDraft') });
  };

  const copyLast = async (anyway = false) => {
    const timed = picksHour && data?.draft?.state === 'scheduled' && !data.draft.late && data.draft.publish_at ? `\n${t('copyTimed', { at: ilTime(data.draft.publish_at) })}` : '';
    if ((anyway ? dirty : rows.length || data?.draft) && !window.confirm(`${t('copyConfirm')}${timed}`)) return;
    const more = sinceNow();
    setBusy('copy');
    try {
      const seen = anyway ? await standing() : data;
      if (anyway && !seen) return;
      const r = await call(`${base}/copy-last${qs}`, { method: 'POST', body: JSON.stringify({ draftVersion: madeOn(seen), publishedId: madeBeside(seen) }) });
      if (now.current.open !== base + qs) return;
      if (r.status === 409 && r.json?.code === 'draft_changed') {
        await refused('copy', anyway);
        return;
      }
      if (r.status === 404) { setMsg({ kind: 'err', text: t('noLastWeek') }); return; }
      if (!r.ok) { setMsg({ kind: 'err', text: errText(r) }); return; }
      readFrom.current = null;
      takenDown.current = null;
      setConflict(null);
      await load(more);
      // The table is not the copy: `data` is left as it was, so that a save of it asks first.
      if (more()) setMsg({ kind: 'ok', text: t('copiedTyped') });
    } finally { setBusy(null); }
  };

  /** Before a file is read: the week is read again, and whatever it or the table holds is asked about. Null = nothing is read. */
  const askBeforeRead = async (replaces = t('source.confirm')): Promise<ParsedWorkout[] | null> => {
    const more = sinceNow();
    const fresh = await stored();
    if (!fresh) return null;
    const mine = dirty || more();
    const changed = saveOf(fresh) !== saveOf(data);
    if (changed && !mine) adopt(fresh); // theirs is on the screen while it is asked about
    const held = (fresh.draft ?? fresh.published)?.body?.workouts ?? [];
    const timed = fresh.draft?.state === 'scheduled' && fresh.draft.publish_at && !fresh.draft.late ? t('source.confirmTimed', { at: ilTime(fresh.draft.publish_at) }) : '';
    const words = [changed ? t('source.changed') : '', timed, rows.length || held.length || fresh.draft ? replaces : ''].filter(Boolean).join('\n');
    if (words && !window.confirm(words)) return null;
    askedOn.current = fresh;
    return mine ? original : held;
  };

  /** What a file gave, in the table and nowhere else yet. */
  const takeRead = (workouts: ParsedWorkout[], file: File | null) => {
    readFrom.current = file && { week, file };
    takenDown.current = null;
    notStored.current = true;
    if (askedOn.current) setData(askedOn.current);
    askedOn.current = null;
    setConflict(null); // it was asked about before the file was read
    setOriginal(workouts);
    edit(workoutsToRows(workouts));
    setMsg({ kind: 'ok', text: t('source.read', { count: workouts.length }) });
  };

  /** An old draft in the table: asked first when something is there, and undone by one button. Nothing is written, here or there. */
  const takeOldDraft = async (workouts: ParsedWorkout[]) => {
    if (!(await askBeforeRead(t('old.confirm')))) return;
    const on = askedOn.current!;
    const was = { ...latest.current, notStored: notStored.current, readFrom: readFrom.current, takenDown: takenDown.current };
    // Theirs was put on the screen while it was asked, and may not be drawn yet: then the week as it was read is what was there.
    const theirsShown = !was.dirty && saveOf(on) !== saveOf(was.data);
    takeRead(workouts, null);
    setMsg({ kind: 'ok', text: t('old.filled', { count: workouts.length }) });
    setUndo({ on, typedAt: typed.current, back: () => {
      typed.current += 1;
      setConflict(null);
      setReview(null);
      if (theirsShown) return adopt(on);
      setData(was.data);
      setOriginal(was.original);
      setRows(was.rows);
      setDirty(was.dirty);
      notStored.current = was.notStored;
      readFrom.current = was.readFrom;
      takenDown.current = was.takenDown;
    } });
  };
  const undoOldDraft = () => {
    if (!undo || (typed.current !== undo.typedAt && !window.confirm(t('old.undoConfirm')))) return;
    undo.back();
    setUndo(null);
    setMsg({ kind: 'ok', text: t('old.undone') });
  };

  const takeDown = async () => {
    if (!window.confirm(t('takeDownConfirm'))) return;
    const more = sinceNow();
    setBusy('down');
    try {
      const r = await call(`${base}/unpublish${qs}`, { method: 'POST' });
      if (!r.ok) { setMsg({ kind: 'err', text: errText(r) }); return; }
      if (now.current.open !== base + qs) return;
      takenDown.current = { rows, original };
      await load(more);
      if (now.current.open !== base + qs) return;
      if (more()) {
        // What is in the table by now stays, on a week with nothing out.
        takenDown.current = null;
        notStored.current = true;
        setData((d) => d && { ...d, published: null });
      }
      setMsg({ kind: 'ok', text: t(takenDown.current || more() ? 'takenDownRows' : 'takenDown') });
    } finally { setBusy(null); }
  };

  /** `late`: it was to be scheduled and that hour is over; it is saved, and that very save goes out now only on a yes. `more`: typed since the first request. */
  const publish = async (mode: Publish, late?: { words: string; seen: WeekState | null; more: () => boolean }): Promise<void> => {
    const a = data?.audience;
    // A week that is out already: its change is told at once, or with the first message if that still waits. The answer says which.
    const isOut = !!data?.published;
    const atHour = mode === 'now' && hourTell && (isOut || !tellNow);
    const held = data?.messageApproval;
    const [counted, unread] = held ? ['publishConfirmHeld', 'publishConfirmHeldUnread'] as const : atHour && !isOut ? ['publishConfirmHour', 'publishConfirmHourUnread'] as const : ['publishConfirm', 'publishConfirmUnread'] as const;
    const ask = (a ? t(counted, { runners: a.runners, garmin: a.garmin }) : t(unread)) + (held === 'needed' ? ` ${t('messageHeld')}` : '');
    if (mode === 'now' && !window.confirm(late ? `${late.words}\n${ask}` : ask)) { if (late) setMsg({ kind: 'err', text: late.words }); return; }
    const saves = dirty && !late;
    if (saves && !(await save())) return;
    const publishAt = mode === 'scheduled' && picksHour ? israelWallToUtc(chosen.day, chosen.hour) : null;
    setBusy('publish');
    try {
      // The draft that was looked at, or the one that was just saved. What somebody saved after it does not go out unseen.
      const seen = late ? late.seen : saves ? lastSave.current : data;
      if (seen && !seen.draft?.id) {
        // Prepared from the club's week and never stored: there is nothing to publish, unless somebody stored one since.
        const fresh = await stored();
        if (fresh?.draft?.id) await refused(mode);
        else if (fresh) setMsg({ kind: 'err', text: t('conflict.noDraft') });
        return;
      }
      const more = late?.more ?? sinceNow();
      // The body the native builder sends: mode only; notify / push / overwriteWatch take the
      // server defaults (lib/plan-builder/server.ts defaultOpts) so both doors publish alike.
      const r = await call(`${base}/publish${qs}`, { method: 'POST', body: JSON.stringify({ mode, ...(mode === 'scheduled' ? { now: false } : {}), ...(publishAt ? { publishAt } : {}), ...(atHour ? { announce: 'hour' } : {}), ...(seen ? { draftVersion: madeOn(seen), publishedId: madeBeside(seen) } : {}) }) });
      if (now.current.open !== base + qs) return;
      if (r.status === 409 && r.json?.code === 'draft_changed') { await refused(mode); return; }
      if (r.json?.code === HOUR_PASSED.code) {
        await publish('now', { words: r.json.publishAt ? t('hourPassed', { at: ilTime(r.json.publishAt) }) : HOUR_PASSED.error, seen, more });
        return;
      }
      if (!r.ok) { setMsg({ kind: 'err', text: errText(r) }); return; }
      await load(more);
      if (now.current.open !== base + qs) return;
      const was = seen?.draft;
      // Typed since: it stays, beside the week that went out. A trainee's may hold days the draft did not, so there a save asks first.
      if (more() && was && !athleteId) setData((d) => d && (r.json.scheduled ? { ...d, draft: { ...was, state: 'scheduled', publish_at: String(r.json.publishAt) } } : { ...d, draft: null, published: { ...was, state: 'published' } }));
      const heldNow = r.json.messageApproval;
      const tell = hourTell && r.json.announceAt && heldNow !== 'unread' ? tellTime(r.json.announceAt) : null;
      setMsg({ kind: 'ok', text: r.json.scheduled ? t('scheduledOk', { at: ilTime(String(r.json.publishAt)) })
        : hourTell && r.json.notTold ? t(heldNow ? 'publishedNotYet' : 'publishedNotTold')
        : tell && heldNow ? t('publishedHeld')
        : tell ? t(tell.tomorrow ? 'publishedTellTomorrow' : 'publishedTellAt', { at: tell.at }) : t('publishedOk') });
    } finally { setBusy(null); }
  };

  const retryPush = async () => {
    setBusy('push');
    try {
      const r = await call(`${base}/push${qs}`, { method: 'POST', body: JSON.stringify({}) });
      if (!r.ok) { setMsg({ kind: 'err', text: errText(r) }); return; }
      setData((d) => (d ? { ...d, push: r.json as unknown as Push } : d));
    } finally { setBusy(null); }
  };

  const goWeek = (delta: number) => leaving.guard(() => {
    const p = new URLSearchParams(sp.toString());
    p.set('week', addDaysToDateStr(week, delta * 7));
    router.push(`${ADMIN_BASE}/workouts?${p.toString()}`);
  });

  // As it is timed now, then Saturday 18:00, and after that the next round hour.
  const chosen: Hour = hour ?? startHour(week, data?.draft?.state === 'scheduled' && !data.draft.late ? data.draft.publish_at : null);
  const choices = picksHour ? hourChoices(chosen.day) : null;

  const status = useMemo(() => {
    if (!data) return '';
    const d = data.draft;
    if (d?.state === 'scheduled' && d.publish_at) return t(d.late ? 'statusLate' : 'statusScheduled', { at: ilTime(d.publish_at) });
    if (d && data.notSentAt) return t('statusTraineeLeft', { at: ilTime(data.notSentAt) });
    if (d && data.published) return t('statusPublishedWithDraft');
    if (d) return t('statusDraft', { version: d.version });
    if (data.published) return t('statusPublished');
    return t('statusNone');
  }, [data, t]);

  const cell = 'w-full rounded-tile border border-transparent bg-transparent px-2 py-1.5 text-sm text-ink-900 focus:border-brand focus:bg-card focus:outline-none disabled:text-ink-500';
  const bad = 'border-accent-red';
  const pick = 'min-h-9 rounded-tile border border-ink-300 bg-card px-2 text-sm text-ink-900';

  return (
    <div className="mx-auto max-w-[1400px]" onPaste={onPaste}>
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold text-brand">{t('title')}</h1>
        {athleteId && <span className="rounded-pill bg-orange/10 px-3 py-1 text-xs text-ink-900">{t('trainee')}</span>}
        {replacesOld && !oldClosed && <Link href={oldPlannerFor(week)} className="inline-flex min-h-11 items-center text-sm text-ink-700 underline">{t('oldEditor')}</Link>}
        <div className="ms-auto flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => goWeek(-1)}>{t('prev')}</Button>
          <span className="min-w-36 text-center font-bold text-ink-900">{t('range', { range: `\u2066${formatPlanWeekRange(week)}\u2069` })}</span>
          <Button variant="secondary" size="sm" onClick={() => goWeek(1)}>{t('next')}</Button>
        </div>
      </header>
      <ConfirmSheet open={!!leaving.asking} onOpenChange={(open) => { if (!open) leaving.stay(); }}
        title={t('leaveTitle')} description={t('leaveText')} confirmLabel={t('leaveYes')} cancelLabel={t('leaveNo')}
        onConfirm={() => { const go = leaving.asking?.leave; leaving.stay(); go?.(); }} />

      {loadErr ? (
        <div className="mt-6 flex items-center gap-4 rounded-card bg-card p-6">
          <p className="text-ink-900">{loadErr}</p>
          <Button onClick={() => void load()}>{tw('retry')}</Button>
        </div>
      ) : !data ? (
        <div className="mt-16 flex justify-center"><Spinner /></div>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-card bg-card px-6 py-4">
            <span className="text-sm text-ink-700">{status}</span>
            {dirty && <span className="rounded-pill bg-orange/10 px-3 py-1 text-xs text-ink-900">{t('unsaved')}</span>}
            {lockedBy && <span className="rounded-pill bg-page px-3 py-1 text-xs text-ink-900">{t('lockedBy', { name: lockedBy })}</span>}
            <div className="ms-auto flex flex-wrap items-center gap-2">
              {replacesOld && data.published && <Button variant="secondary" size="sm" disabled={readOnly || !!busy || dirty} onClick={() => void takeDown()}>{t('takeDown')}</Button>}
              <Button variant="secondary" size="sm" disabled={readOnly || !!busy} onClick={() => void copyLast()}>{t('copyLast')}</Button>
              <Button variant="secondary" size="sm" disabled={readOnly || !!busy || !dirty} onClick={() => void save()}>{busy === 'save' ? t('saving') : t('save')}</Button>
              {choices ? (
                <>
                  <span className="flex items-center gap-2 text-sm text-ink-900">
                    {t('outAtLabel')}
                    <select aria-label={t('outDay')} className={pick} disabled={readOnly || !!busy} value={chosen.day} onChange={(e) => setHour({ day: e.target.value, hour: hourChoices(e.target.value).hours.includes(chosen.hour) ? chosen.hour : hourChoices(e.target.value).hours[0] })}>
                      {choices.days.map((d) => <option key={d} value={d}>{ilDay(d)}</option>)}
                    </select>
                    <select aria-label={t('outHour')} className={pick} disabled={readOnly || !!busy} value={chosen.hour} onChange={(e) => setHour({ day: chosen.day, hour: Number(e.target.value) })}>
                      {choices.hours.map((x) => <option key={x} value={x}>{`${String(x).padStart(2, '0')}:00`}</option>)}
                    </select>
                  </span>
                  <Button size="sm" disabled={readOnly || !!busy || (!dirty && !data.draft)} onClick={() => void publish('scheduled')}>{t('timeIt')}</Button>
                  <Button variant="secondary" size="sm" disabled={readOnly || !!busy || (!dirty && !data.draft)} onClick={() => void publish('now')}>{t('publishNowShort')}</Button>
                </>
              ) : (
                <>
                  <Button variant="secondary" size="sm" disabled={readOnly || !!busy || (!dirty && !data.draft)} onClick={() => void publish('scheduled')}>{t('publishScheduled')}</Button>
                  <Button size="sm" disabled={readOnly || !!busy || (!dirty && !data.draft)} onClick={() => void publish('now')}>{t('publishNow')}</Button>
                </>
              )}
            </div>
            {!!data.messageNotKnown && <p className="w-full text-end text-xs text-ink-700">{t('messageNotKnown', { count: data.messageNotKnown })}</p>}
            {data.messageApproval === 'needed' && (dirty || data.draft) && <p className="w-full text-end text-xs text-ink-700">{t('outHeld')}</p>}
            {hourTell && !data.published && (
              <label className="flex min-h-11 w-full flex-wrap items-center justify-end gap-x-3 gap-y-1 text-sm text-ink-900">
                {!tellNow && !data.messageApproval && <span className="text-xs text-ink-700">{t('tellHourHint')}</span>}
                <span className="flex items-center gap-2">
                  <input type="checkbox" className="h-5 w-5 accent-brand" checked={tellNow} disabled={readOnly || !!busy} onChange={(e) => setTellNow(e.target.checked)} />
                  {t('tellNow')}
                </span>
              </label>
            )}
          </div>

          {replacesOld && <WeekSource week={week} disabled={readOnly || !!busy} ask={() => askBeforeRead()}
            onReading={(on) => { setReading(on); if (on) setMsg(null); }} onRead={takeRead} onFail={(text) => setMsg({ kind: 'err', text })} />}
          {replacesOld && <OldDraftNote week={week} empty={!data.draft && !data.published && !rows.length} inTable={original} closed={oldClosed} disabled={readOnly || !!busy} onFill={takeOldDraft} />}
          {undo && undo.on === data && <div className="mt-3"><Button variant="secondary" size="sm" disabled={readOnly || !!busy} onClick={undoOldDraft}>{t('old.undo')}</Button></div>}

          {conflict && (
            <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 rounded-card bg-card px-6 py-4">
              <p className="min-w-60 flex-1 text-sm text-ink-900">{t(`conflict.${conflict === 'save' ? 'text' : conflict === 'copy' ? 'textCopy' : 'textPublish'}`)}</p>
              <Button variant="secondary" size="sm" disabled={reading || !!busy} onClick={() => void loadTheirs()}>{t('conflict.load')}</Button>
              <Button variant="secondary" size="sm" disabled={readOnly || !!busy} onClick={() => void (conflict === 'save' ? save(true) : conflict === 'copy' ? copyLast(true) : showWhatGoesOut(conflict))}>
                {t(`conflict.${conflict === 'save' ? 'keep' : conflict === 'copy' ? 'copyAnyway' : 'publishAnyway'}`)}
              </Button>
            </div>
          )}

          {review && data.draft && (
            <div role="alert" className="mt-3 rounded-card bg-card px-6 py-4 text-sm text-ink-900">
              <p>{t(review === 'now' ? 'conflict.goesNow' : 'conflict.goesTimed')}</p>
              <ul className="mt-2 space-y-1 text-ink-700">
                {(data.draft.body?.workouts ?? []).map((x, i) => <li key={i}>{DAY_HE[x.dayOfWeek]} · <bdi>{x.name}</bdi></li>)}
              </ul>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => setReview(null)}>{t('conflict.notNow')}</Button>
                <Button size="sm" disabled={readOnly || !!busy} onClick={() => void publish(review)}>{t('conflict.publishThis')}</Button>
              </div>
            </div>
          )}

          {msg && (
            <p role="status" className={cn('mt-3 rounded-tile px-4 py-2 text-sm', msg.kind === 'ok' ? 'bg-card text-ink-900' : 'bg-card text-accent-red')}>{msg.text}</p>
          )}

          <div className="mt-4 overflow-x-auto rounded-card bg-card p-4">
            <p className="mb-1 text-xs text-ink-500">{t('pasteHint')}</p>
            <p className="mb-3 text-xs text-ink-500" dir="rtl">{t('paceHint')}</p>
            {/* The minimum leaves the notes a width of their own: the other columns fill a 1,280 px screen. */}
            <table className="w-full min-w-[70rem] table-fixed border-collapse text-start">
              <colgroup>
                <col className="w-24" /><col className="w-44" /><col className="w-28" /><col className="w-16" />
                <col className="w-28" /><col className="w-56" /><col className="w-24" /><col /><col className="w-20" />
              </colgroup>
              <thead>
                <tr className="border-b border-ink-300 text-xs text-ink-500">
                  {(['day', 'name', 'type', 'reps', 'duration', 'pace', 'rest', 'notes'] as const).map((c) => (
                    <th key={c} className="px-2 py-2 text-start font-bold">{t(`cols.${c}`)}</th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const prev = rows[i - 1];
                  const startsSession = !prev || prev.day !== r.day || prev.name !== r.name || prev.src !== r.src;
                  const probs = rowProblems(r);
                  const ro = readOnly || !!r.locked;
                  return (
                    <tr key={i} onFocus={() => { focused.current = i; }}
                      className={cn(startsSession && i > 0 && 'border-t-2 border-page', r.locked && 'bg-page/60')}>
                      <td className="px-1 py-0.5">
                        <select aria-label={t('cols.day')} className={cell} disabled={ro} value={r.day} onChange={(e) => setCell(i, { day: Number(e.target.value) })}>
                          {DAY_HE.map((d, n) => <option key={d} value={n}>{d}</option>)}
                        </select>
                      </td>
                      <td className="px-1 py-0.5"><input aria-label={t('cols.name')} className={cell} disabled={ro} value={r.name} onChange={(e) => setCell(i, { name: e.target.value })} /></td>
                      <td className="px-1 py-0.5">
                        <select aria-label={t('cols.type')} className={cell} disabled={ro} value={r.type} onChange={(e) => setCell(i, { type: e.target.value as StepType })}>
                          {STEP_TYPES.map((s) => <option key={s} value={s}>{t(`types.${s}`)}</option>)}
                        </select>
                      </td>
                      <td className="px-1 py-0.5"><input aria-label={t('cols.reps')} inputMode="numeric" dir="ltr" className={cell} disabled={ro} value={r.reps ?? ''}
                        onChange={(e) => { const n = Number(e.target.value.replace(/\D/g, '')); setCell(i, { reps: n > 1 ? n : null }); }} /></td>
                      <td className="px-1 py-0.5"><input aria-label={t('cols.duration')} title={probs.includes('duration') ? t('invalid') : undefined} className={cn(cell, probs.includes('duration') && bad)} disabled={ro} value={r.duration} onChange={(e) => setCell(i, { duration: e.target.value })} /></td>
                      <td className="px-1 py-0.5"><input aria-label={t('cols.pace')} dir="ltr" title={probs.includes('pace') ? t('invalid') : undefined} className={cn(cell, 'font-mono', probs.includes('pace') && bad)} disabled={ro} value={r.pace} onChange={(e) => setCell(i, { pace: e.target.value })} /></td>
                      <td className="px-1 py-0.5"><input aria-label={t('cols.rest')} title={probs.includes('rest') ? t('invalid') : undefined} className={cn(cell, probs.includes('rest') && bad)} disabled={ro || !r.reps} value={r.rest} onChange={(e) => setCell(i, { rest: e.target.value })} /></td>
                      <td className="px-1 py-0.5">
                        {r.locked && startsSession ? <span className="block px-2 text-xs text-ink-500">{t('locked')}</span>
                          : <input aria-label={t('cols.notes')} className={cell} disabled={ro} value={r.notes} onChange={(e) => setCell(i, { notes: e.target.value })} />}
                      </td>
                      <td className="px-1 py-0.5">
                        <div className="flex justify-end gap-1">
                          {!r.locked && <Button variant="ghost" size="icon-sm" disabled={readOnly} aria-label={t('addRow')} title={t('addRow')} onClick={() => addRowAfter(i)}>+</Button>}
                          {(!r.locked || startsSession) && <Button variant="ghost" size="icon-sm" disabled={readOnly} aria-label={r.locked ? t('deleteSession') : t('deleteRow')} title={r.locked ? t('deleteSession') : t('deleteRow')} onClick={() => deleteRow(i)}>×</Button>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!rows.length && <p className="py-8 text-center text-ink-500">{t('empty')}</p>}
            <div className="mt-3">
              <Button variant="secondary" size="sm" disabled={readOnly} onClick={addSession}>{t('addSession')}</Button>
            </div>
          </div>

          {replacesOld && data.published && <WeekSend key={week} week={week} disabled={!!busy} notInIt={dirty || !!data.draft} />}

          {replacesOld && <PlannerGaps week={week} hasComplex={rows.some((r) => r.locked)} closed={oldClosed} />}

          {data.published && data.draft && data.diff?.message && (
            <div className="mt-4 rounded-card bg-card p-6">
              <h2 className="font-bold text-ink-900">{t('changes')}</h2>
              <pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-ink-700">{data.diff.message}</pre>
            </div>
          )}

          {replacesOld && data.published && <div className="mt-4"><PlanVerifyCard week={week} enabled version={data.published.id ?? ''} /></div>}

          {data.push && (
            <div className="mt-4 flex flex-wrap items-center gap-4 rounded-card bg-card p-6">
              <h2 className="font-bold text-ink-900">{t('pushTitle')}</h2>
              {data.push.before && <p className="w-full text-sm text-ink-700">{t('pushBefore', { n: data.push.before.runners, at: ilTime(data.push.before.at) })}</p>}
              {/* No line at all: this version was not sent to anybody, and "0 sent, 0 failed" said it of the week. */}
              {!(data.push.before && data.push.athletes?.length === 0) && <span className="text-sm text-ink-700">{t('pushLine', { sent: data.push.sent, failed: data.push.failed + data.push.backoff, pending: data.push.pending, reconnect: data.push.reconnect })}</span>}
              {(data.push.failed + data.push.backoff + data.push.pending) > 0 && (
                <Button variant="secondary" size="sm" className="ms-auto" disabled={!!busy} onClick={() => void retryPush()}>{t('pushRetry')}</Button>
              )}
              <WatchNotes results={data.push.athletes} className="w-full space-y-1 text-sm text-ink-700" />
            </div>
          )}
        </>
      )}
    </div>
  );
}

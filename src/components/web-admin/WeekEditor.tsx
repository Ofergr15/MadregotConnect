'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ParsedWorkout } from '@/lib/ai/types';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { useFeature } from '@/lib/features/use-feature';
import { getDisplayWeekStart, formatPlanWeekRange } from '@/lib/plans/workout-parsing';
import { addDaysToDateStr, cn, israelToday } from '@/lib/utils';
import { Spinner } from '@/components/ui';
import { Button } from '@/components/ui/button';
import {
  DAY_HE, STEP_TYPES, emptyRow, parsePastedRows, rowProblems, rowsToWorkouts, unreadCells, workoutsToRows, type PlanRow, type StepType,
} from '@/lib/web-admin/plan-table';
import { ADMIN_BASE } from './nav';

// The workout-entry screen (מדרגות web step 1). Every call is an existing plan-builder route —
// GET/PUT /api/plan-builder/weeks/{week}, .../lock, .../copy-last, .../publish, .../push — the same
// versioned draft → publish → Garmin push path the native ניהול plan builder uses. Nothing new is
// written here; the table only reshapes the week body (lib/web-admin/plan-table.ts).

interface Version { id: string | null; version: number; state: string; publish_at: string | null; late?: boolean; body: { workouts: ParsedWorkout[] } }
interface Push { sent: number; failed: number; reconnect: number; backoff: number; pending: number }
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
}
type Msg = { kind: 'ok' | 'err'; text: string } | null;
/** What the plan-builder routes answer: their own fields, plus the error shape (lib/plan-builder/route-helpers.ts). */
type Json = Record<string, unknown> & { code?: string; error?: string; lock?: { editorName?: string | null }; scheduled?: boolean; publishAt?: string; announceAt?: string | null; notTold?: boolean };

const WEEK_RE = /^\d{4}-\d{2}-\d{2}$/;
const isSunday = (w: string) => WEEK_RE.test(w) && new Date(`${w}T12:00:00Z`).getUTCDay() === 0;

async function call(path: string, init?: RequestInit) {
  const res = await fetch(path, { ...init, headers: await bearerHeaders(true), cache: 'no-store' });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json: json as Json };
}

const ilTime = (iso: string) => new Date(iso).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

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
  const [busy, setBusy] = useState<'save' | 'copy' | 'publish' | 'push' | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const focused = useRef<number | null>(null);
  // Item 153: with nothing chosen the week goes up now and the runners are told at the next round hour. Off or not read = as before.
  const hourTell = useFeature('saturday_plan_push');
  const [tellNow, setTellNow] = useState(false);

  const errText = useCallback((r: { status: number; json: Json }) => {
    if (r.json?.code === 'no_athlete') return t('noAthleteRow');
    if (r.json?.code === 'migration_pending') return t('migrationPending');
    if (r.status === 409 && r.json?.lock) return t('lockedBy', { name: r.json.lock.editorName || t('someone') });
    return r.json?.error ? String(r.json.error) : tw('error');
  }, [t, tw]);

  const adopt = useCallback((s: WeekState) => {
    const body = s.draft?.body ?? s.published?.body ?? { workouts: [] };
    const ws = Array.isArray(body.workouts) ? body.workouts : [];
    setData(s);
    setOriginal(ws);
    setRows(workoutsToRows(ws));
    setDirty(false);
  }, []);

  const load = useCallback(async () => {
    setLoadErr(null);
    const r = await call(`${base}${qs}`);
    if (!r.ok) { setLoadErr(errText(r)); return; }
    adopt(r.json as unknown as WeekState);
  }, [base, qs, adopt, errText]);

  useEffect(() => { setData(null); setMsg(null); void load(); }, [load]);

  // Soft edit lock: take it, heartbeat every 30 s, give it back on leave (plan-builder lock route).
  useEffect(() => {
    let alive = true;
    const take = async () => {
      const r = await call(`${base}/lock${qs}`, { method: 'POST' });
      if (!alive) return;
      setLockedBy(r.status === 409 ? (r.json?.lock?.editorName || t('someone')) : null);
    };
    void take();
    const id = setInterval(take, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
      void bearerHeaders(false).then((headers) => fetch(`${base}/lock${qs}`, { method: 'DELETE', headers, keepalive: true }).catch(() => {}));
    };
  }, [base, qs, t]);

  const readOnly = !!lockedBy;
  const edit = (next: PlanRow[]) => { setRows(next); setDirty(true); setMsg(null); };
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

  const save = async (): Promise<boolean> => {
    if (!allRead()) return false;
    setBusy('save');
    try {
      const workouts = rowsToWorkouts(rows, original);
      const r = await call(`${base}${qs}`, { method: 'PUT', body: JSON.stringify({ body: { workouts } }) });
      if (!r.ok) { setMsg({ kind: 'err', text: errText(r) }); return false; }
      await load();
      setMsg({ kind: 'ok', text: t('saved') });
      return true;
    } finally { setBusy(null); }
  };

  const copyLast = async () => {
    if ((rows.length || data?.draft) && !window.confirm(t('copyConfirm'))) return;
    setBusy('copy');
    try {
      const r = await call(`${base}/copy-last${qs}`, { method: 'POST' });
      if (r.status === 404) { setMsg({ kind: 'err', text: t('noLastWeek') }); return; }
      if (!r.ok) { setMsg({ kind: 'err', text: errText(r) }); return; }
      await load();
    } finally { setBusy(null); }
  };

  const publish = async (mode: 'scheduled' | 'now') => {
    const a = data?.audience;
    // A week that is out already: its change is told at once, or with the first message if that still waits. The answer says which.
    const isOut = !!data?.published;
    const atHour = mode === 'now' && hourTell && (isOut || !tellNow);
    const [counted, unread] = atHour && !isOut ? ['publishConfirmHour', 'publishConfirmHourUnread'] as const : ['publishConfirm', 'publishConfirmUnread'] as const;
    if (mode === 'now' && !window.confirm(a ? t(counted, { runners: a.runners, garmin: a.garmin }) : t(unread))) return;
    if (dirty && !(await save())) return;
    setBusy('publish');
    try {
      // The body the native builder sends: mode only; notify / push / overwriteWatch take the
      // server defaults (lib/plan-builder/server.ts defaultOpts) so both doors publish alike.
      const r = await call(`${base}/publish${qs}`, { method: 'POST', body: JSON.stringify({ mode, ...(atHour ? { announce: 'hour' } : {}) }) });
      if (!r.ok) { setMsg({ kind: 'err', text: errText(r) }); return; }
      await load();
      const tell = hourTell && r.json.announceAt ? tellTime(r.json.announceAt) : null;
      setMsg({ kind: 'ok', text: r.json.scheduled ? t('scheduledOk', { at: ilTime(String(r.json.publishAt)) })
        : hourTell && r.json.notTold ? t('publishedNotTold')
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

  const goWeek = (delta: number) => {
    if (dirty && !window.confirm(t('unsaved'))) return;
    const p = new URLSearchParams(sp.toString());
    p.set('week', addDaysToDateStr(week, delta * 7));
    router.push(`${ADMIN_BASE}/workouts?${p.toString()}`);
  };

  const status = useMemo(() => {
    if (!data) return '';
    const d = data.draft;
    if (d?.state === 'scheduled' && d.publish_at) return t(d.late ? 'statusLate' : 'statusScheduled', { at: ilTime(d.publish_at) });
    if (d && data.published) return t('statusPublishedWithDraft');
    if (d) return t('statusDraft', { version: d.version });
    if (data.published) return t('statusPublished');
    return t('statusNone');
  }, [data, t]);

  const cell = 'w-full rounded-tile border border-transparent bg-transparent px-2 py-1.5 text-sm text-ink-900 focus:border-brand focus:bg-card focus:outline-none disabled:text-ink-500';
  const bad = 'border-accent-red';

  return (
    <div className="mx-auto max-w-[1400px]" onPaste={onPaste}>
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold text-brand">{t('title')}</h1>
        {athleteId && <span className="rounded-pill bg-orange/10 px-3 py-1 text-xs text-ink-900">{t('trainee')}</span>}
        <div className="ms-auto flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => goWeek(-1)}>{t('prev')}</Button>
          <span className="min-w-36 text-center font-bold text-ink-900">{t('range', { range: `\u2066${formatPlanWeekRange(week)}\u2069` })}</span>
          <Button variant="secondary" size="sm" onClick={() => goWeek(1)}>{t('next')}</Button>
        </div>
      </header>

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
              <Button variant="secondary" size="sm" disabled={readOnly || !!busy} onClick={() => void copyLast()}>{t('copyLast')}</Button>
              <Button variant="secondary" size="sm" disabled={readOnly || !!busy || !dirty} onClick={() => void save()}>{busy === 'save' ? t('saving') : t('save')}</Button>
              <Button variant="secondary" size="sm" disabled={readOnly || !!busy || (!dirty && !data.draft)} onClick={() => void publish('scheduled')}>{t('publishScheduled')}</Button>
              <Button size="sm" disabled={readOnly || !!busy || (!dirty && !data.draft)} onClick={() => void publish('now')}>{t('publishNow')}</Button>
            </div>
            {hourTell && !data.published && (
              <label className="flex min-h-11 w-full flex-wrap items-center justify-end gap-x-3 gap-y-1 text-sm text-ink-900">
                {!tellNow && <span className="text-xs text-ink-700">{t('tellHourHint')}</span>}
                <span className="flex items-center gap-2">
                  <input type="checkbox" className="h-5 w-5 accent-brand" checked={tellNow} disabled={readOnly || !!busy} onChange={(e) => setTellNow(e.target.checked)} />
                  {t('tellNow')}
                </span>
              </label>
            )}
          </div>

          {msg && (
            <p role="status" className={cn('mt-3 rounded-tile px-4 py-2 text-sm', msg.kind === 'ok' ? 'bg-card text-ink-900' : 'bg-card text-accent-red')}>{msg.text}</p>
          )}

          <div className="mt-4 overflow-x-auto rounded-card bg-card p-4">
            <p className="mb-1 text-xs text-ink-500">{t('pasteHint')}</p>
            <p className="mb-3 text-xs text-ink-500" dir="rtl">{t('paceHint')}</p>
            <table className="w-full table-fixed border-collapse text-start">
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

          {data.published && data.draft && data.diff?.message && (
            <div className="mt-4 rounded-card bg-card p-6">
              <h2 className="font-bold text-ink-900">{t('changes')}</h2>
              <pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-ink-700">{data.diff.message}</pre>
            </div>
          )}

          {data.push && (
            <div className="mt-4 flex flex-wrap items-center gap-4 rounded-card bg-card p-6">
              <h2 className="font-bold text-ink-900">{t('pushTitle')}</h2>
              <span className="text-sm text-ink-700">{t('pushLine', { sent: data.push.sent, failed: data.push.failed + data.push.backoff, pending: data.push.pending, reconnect: data.push.reconnect })}</span>
              {(data.push.failed + data.push.backoff + data.push.pending) > 0 && (
                <Button variant="secondary" size="sm" className="ms-auto" disabled={!!busy} onClick={() => void retryPush()}>{t('pushRetry')}</Button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

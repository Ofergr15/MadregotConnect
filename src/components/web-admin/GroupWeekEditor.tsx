'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ParsedWorkout } from '@/lib/ai/types';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { Spinner } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { emptyRow, parsePastedRows, rowsToWorkouts, unreadCells, withWorkout, workoutsToRows, type PlanRow } from '@/lib/web-admin/plan-table';
import { cn } from '@/lib/utils';
import { BookPicker } from './BookPicker';
import { WeekTable } from './WeekTable';

// A week for one pack, a level of the academy or one coach's trainees, in the same table as the club's week. The routes and every
// refusal: docs/contracts/group-weeks.md. A save is a draft of this coach alone; only publishing reaches anybody.

interface Person { id: string; name: string }
interface GroupState {
  to: string; name: string; rev: number | null; workouts: ParsedWorkout[]; from: 'draft' | 'now' | 'empty'; runners: number; watches: number;
  own?: boolean; clubWeek?: boolean;
  gets?: Person[]; ownWeek?: Person[]; away?: Person[]; online?: Person[]; canPublish?: boolean; publishing?: boolean; out?: boolean;
  messageApproval?: string;
}
type Json = Record<string, unknown> & { code?: string; error?: string; state?: GroupState };
const SAID = ['not_yours', 'no_draft', 'publishing', 'already_published', 'nobody', 'not_read', 'no_club_week', 'being_edited', 'no_days_left', 'no_change', 'club_week_changed', 'packs_differ'];
const PATH = '/api/plan-builder/group-week';

async function call(path: string, init?: RequestInit) {
  const res = await fetch(path, { ...init, headers: await bearerHeaders(true), cache: 'no-store' });
  return { ok: res.ok, json: (await res.json().catch(() => ({}))) as Json };
}

export function GroupWeekEditor({ week, to, onDirty }: { week: string; to: string; onDirty: (on: boolean) => void }) {
  const t = useTranslations('webAdmin.week.group');
  const tw = useTranslations('webAdmin.week');
  const ta = useTranslations('webAdmin');
  const [state, setState] = useState<GroupState | null>(null);
  const [original, setOriginal] = useState<ParsedWorkout[]>([]);
  const [rows, setRows] = useState<PlanRow[]>([]);
  const [dirty, setDirtyHere] = useState(false);
  const [theirs, setTheirs] = useState<GroupState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'publish' | 'back' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [send, setSend] = useState(true);
  const [notify, setNotify] = useState(true);
  const focused = useRef<number | null>(null);
  const typed = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const setDirty = useCallback((on: boolean) => { setDirtyHere(on); onDirty(on); }, [onDirty]);
  const adopt = useCallback((s: GroupState) => {
    setState(s); setOriginal(s.workouts); setRows(workoutsToRows(s.workouts)); setTheirs(null); setDirty(false);
  }, [setDirty]);
  const why = useCallback((j: Json) => (j.code && SAID.includes(j.code) ? t(`no.${j.code}`) : j.error ? String(j.error) : ta('error')), [t, ta]);
  const q = `${PATH}?week=${week}&to=${encodeURIComponent(to)}`;
  const load = useCallback(async () => {
    setFailed(null);
    const r = await call(q).catch(() => null);
    if (!alive.current) return;
    if (r?.ok) adopt(r.json as unknown as GroupState); else setFailed(r ? why(r.json) : ta('error'));
  }, [q, adopt, why, ta]);
  useEffect(() => { void load(); }, [load]);

  const edit = (next: PlanRow[]) => { typed.current += 1; setRows(next); setDirty(true); setMsg(null); };
  const pack = to.startsWith('pack:');
  const readOnly = !!state?.out || !!state?.publishing;

  /** The draft is saved and its state is here; null = it was not, and the page says why. */
  const save = async (over?: GroupState): Promise<GroupState | null> => {
    const cells = unreadCells(rows).map((c) => `${[c.name, tw(`cols.${c.field}`)].filter(Boolean).join(' · ')}: \u2068${c.text}\u2069`);
    if (cells.length) { setMsg({ ok: false, text: tw('notSavedUnread', { cells: cells.join(', ') }) }); return null; }
    const was = typed.current;
    const r = await call(PATH, { method: 'PUT', body: JSON.stringify({ week, to, rev: (over ?? state)!.rev, workouts: rowsToWorkouts(rows, original) }) }).catch(() => null);
    if (!alive.current) return null;
    if (!r?.ok) {
      if (r?.json.code === 'rev_changed' && r.json.state) setTheirs(r.json.state);
      else setMsg({ ok: false, text: r ? why(r.json) : ta('error') });
      return null;
    }
    const s = r.json as unknown as GroupState;
    // Typed while it was on its way: it stays in the table, as not saved.
    if (typed.current !== was) { setState(s); setTheirs(null); return null; }
    adopt(s);
    return s;
  };
  const act = async (what: 'save' | 'publish' | 'back', run: () => Promise<void>) => { setBusy(what); setMsg(null); try { await run(); } finally { if (alive.current) setBusy(null); } };

  const publish = () => act('publish', async () => {
    const reach = state?.gets ? state.gets.length : state?.runners ?? 0;
    if (!window.confirm([t('confirm', { name: state!.name, count: reach }), t(send ? 'confirmSend' : 'confirmNoSend'), t(notify ? 'confirmTell' : 'confirmNoTell')].join('\n'))) return;
    // What a pack has now is not a draft yet: it is stored first, so that what goes out is what is in the table.
    const s = dirty || state!.rev === null ? await save() : state;
    if (!s) return;
    const r = await call(PATH, { method: 'POST', body: JSON.stringify({ week, to, rev: s.rev, send, notify }) }).catch(() => null);
    if (!alive.current) return;
    if (!r?.ok) {
      if (r?.json.code === 'rev_changed' && r.json.state) setTheirs(r.json.state);
      else setMsg({ ok: false, text: r ? why(r.json) : t('unknown') });
      return;
    }
    adopt(r.json as unknown as GroupState);
    setMsg({ ok: true, text: r.json.recorded === false ? t('unknown') : t('published') });
  });
  const toClub = () => act('back', async () => {
    if (!window.confirm(`${t('backConfirm', { name: state!.name })}\n${t(send ? 'confirmSend' : 'confirmNoSend')}\n${t(notify ? 'confirmTell' : 'confirmNoTell')}`)) return;
    const r = await call(`${q}&own=1&send=${send ? 1 : 0}&notify=${notify ? 1 : 0}`, { method: 'DELETE' }).catch(() => null);
    if (!alive.current) return;
    if (!r?.ok) { setMsg({ ok: false, text: r ? why(r.json) : t('unknown') }); return; }
    adopt(r.json as unknown as GroupState);
    setMsg({ ok: true, text: t('backDone') });
  });

  const onPaste = (e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain');
    if (readOnly || !/[\t\n]/.test(text.trim())) return;
    e.preventDefault();
    const at = focused.current;
    const { rows: pasted, skipped } = parsePastedRows(text, week, at != null ? rows[at]?.day ?? 0 : 0);
    if (pasted.length) edit(at == null ? [...rows, ...pasted] : [...rows.slice(0, at + 1), ...pasted, ...rows.slice(at + 1)]);
    setMsg({ ok: !skipped.length, text: [pasted.length ? tw('pasted', { count: pasted.length }) : '', skipped.length ? tw('skipped', { lines: skipped.join(', ') }) : ''].filter(Boolean).join(' · ') });
  };

  if (failed) return <div className="mt-6 flex items-center gap-4 rounded-card bg-card p-6"><p className="text-ink-900">{failed}</p><Button onClick={() => void load()}>{ta('retry')}</Button></div>;
  if (!state) return <div className="mt-16 flex justify-center"><Spinner /></div>;
  const named = (key: 'ownWeek' | 'away' | 'online') => !!state[key]?.length && <p key={key}>{t(key, { names: state[key]!.map((p) => p.name).join(', ') })}</p>;
  const nobody = state.gets ? !state.gets.length : false;
  const stuck = pack && !state.clubWeek;
  return (
    <div onPaste={onPaste}>
      <div className="mt-4 flex flex-wrap items-center gap-3 rounded-card bg-card px-6 py-4">
        <div className="text-sm text-ink-700">
          <p className="font-bold text-ink-900">{t('reach', { name: state.name, runners: state.gets ? state.gets.length : state.runners, watches: state.gets ? state.gets.filter((p) => (p as Person & { watch?: boolean }).watch).length : state.watches })}</p>
          <p>{t(state.out ? 'isOut' : state.publishing ? 'no.publishing' : state.from === 'draft' ? 'isDraft' : pack ? (state.own ? 'hasOwn' : state.clubWeek ? 'hasClub' : 'isEmpty') : 'isEmpty')}</p>
          {stuck && <p className="text-ink-900">{t('no.no_club_week')}</p>}
        </div>
        {dirty && <span className="rounded-pill bg-orange/10 px-3 py-1 text-xs text-ink-900">{tw('unsaved')}</span>}
        <div className="ms-auto flex flex-wrap items-center gap-3">
          {([['send', send, setSend], ['tell', notify, setNotify]] as const).map(([k, on, set]) => (
            <label key={k} className="flex min-h-11 items-center gap-2 text-sm text-ink-900"><input type="checkbox" className="h-5 w-5 accent-brand" checked={on} disabled={readOnly || !!busy} onChange={(e) => set(e.target.checked)} />{t(k)}</label>
          ))}
          {pack && state.own && <Button variant="secondary" size="sm" disabled={!!busy || dirty} onClick={() => void toClub()}>{t('back')}</Button>}
          <Button variant="secondary" size="sm" disabled={readOnly || !!busy || !dirty} onClick={() => void act('save', async () => { if (await save()) setMsg({ ok: true, text: tw('saved') }); })}>{busy === 'save' ? tw('saving') : tw('save')}</Button>
          <Button size="sm" disabled={readOnly || !!busy || stuck || nobody || !rows.length || (!dirty && state.from !== 'draft')} onClick={() => void publish()}>{t('publish')}</Button>
        </div>
        {(state.ownWeek?.length || state.away?.length || state.online?.length) ? <div className="w-full space-y-1 text-xs text-ink-700">{named('ownWeek')}{named('away')}{named('online')}</div> : null}
        {notify && state.messageApproval && <p className="w-full text-xs text-ink-700">{tw('messageHeld')}</p>}
      </div>
      {theirs && (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 rounded-card bg-card px-6 py-4">
          <p className="min-w-60 flex-1 text-sm text-ink-900">{tw('conflict.text')}</p>
          <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => { if (!dirty || window.confirm(tw('conflict.loadConfirm'))) adopt(theirs); }}>{tw('conflict.load')}</Button>
          <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void act('save', async () => { if (await save(theirs)) setMsg({ ok: true, text: tw('saved') }); })}>{tw('conflict.keep')}</Button>
        </div>
      )}
      {msg && <p role="status" className={cn('mt-3 rounded-tile bg-card px-4 py-2 text-sm', msg.ok ? 'text-ink-900' : 'text-accent-red')}>{msg.text}</p>}
      <div className="mt-4 overflow-x-auto rounded-card bg-card p-4">
        <p className="mb-1 text-xs text-ink-500">{tw('pasteHint')}</p>
        <p className="mb-3 text-xs text-ink-500" dir="rtl">{t(pack ? 'paceOne' : 'paceSame')}</p>
        <WeekTable rows={rows} readOnly={readOnly || !!busy} onePace onSet={(i, patch) => edit(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))}
          onAdd={(i) => edit([...rows.slice(0, i + 1), { ...emptyRow(rows[i].day, rows[i].name), src: rows[i].src }, ...rows.slice(i + 1)])}
          onDelete={(i) => edit(rows[i].locked ? rows.filter((x) => x.src !== rows[i].src) : rows.filter((_, j) => j !== i))} onFocusRow={(i) => { focused.current = i; }} />
        {!rows.length && <p className="py-8 text-center text-ink-500">{tw('empty')}</p>}
        <div className="mt-3 flex flex-wrap items-start gap-3">
          <Button variant="secondary" size="sm" disabled={readOnly || !!busy} onClick={() => edit([...rows, emptyRow(rows.length ? Math.min(6, rows[rows.length - 1].day + 1) : 0)])}>{tw('addSession')}</Button>
          <BookPicker who={{ to }} week={week} disabled={readOnly || !!busy} onPick={(w) => { const next = withWorkout(rows, original, w); setOriginal(next.original); edit(next.rows); }} />
        </div>
      </div>
    </div>
  );
}

'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiHeaders } from '@/lib/api';
import { classifyShape } from '@/lib/academy/book-classify';
import { anywayNow, notBrought, notCompared, type BookRefusal, type NotBrought } from '@/lib/academy/book-refusal';
import { fromLibrarySteps } from '@/lib/academy/book-steps';
import type { LibraryEntry } from '@/lib/academy/library';
import { CARD, RICH, Shape } from './ui';

// "This workout is in the book already" (item 159): in words, with the one that is there, and what can be done. What was typed stays on
// the screen under it: the workout that is there opens inside the note.

const LINK = 'min-h-[44px] text-start text-[14px] font-bold text-brand-600 disabled:opacity-50';

export function DuplicateNote({ refusal, name, what, blocked, busy, canRename = true, onOtherName, onAnyway, onGoTo, describe }: {
  refusal: BookRefusal;
  /** The name and the workout as they are on the screen now. */
  name: string;
  what: string;
  /** Something else keeps it from being saved. */
  blocked?: boolean;
  busy?: boolean;
  /** Is there a place on the screen to write another name? */
  canRename?: boolean;
  /** There is none: it is written in the note, and saved from it. */
  onOtherName?: (name: string) => void;
  onAnyway?: () => void;
  /** Leaves what was typed and goes to the one that is there. Asked first. */
  onGoTo?: (entry: LibraryEntry) => void;
  /** The composer's own workouts: not in the book, so they are read from their own list and said in a line. */
  describe?: (id: string) => Promise<string | null>;
}) {
  const td = useTranslations('bookDuplicates');
  const { code, existing } = refusal;
  const may = anywayNow(refusal, { name, what });
  const needsName = code === 'name_taken' || may === 'other-name';
  return (
    <div role="alert" className="space-y-1 rounded-2xl bg-[#FFF4E5] px-3.5 py-3 text-start text-[14px] leading-relaxed text-ink-900">
      <p className="font-bold text-[#8A4308]">
        {code === 'name_missing' ? td('nameMissing')
          : code === 'name_taken' ? (existing ? td.rich('nameTaken', { ...RICH, name: existing.name }) : td('nameTakenUnnamed'))
            : existing ? td.rich('already', { ...RICH, name: existing.name }) : td('alreadyUnnamed')}
      </p>
      <p className="text-13 text-ink-700">{td(describe ? 'keptOnBoard' : 'kept')}{(canRename || onOtherName) && needsName && <> {td('otherName')}</>}</p>
      {existing && <ExistingOne key={existing.id} id={existing.id} onGoTo={onGoTo} describe={describe} />}
      {may === 'yes' && onAnyway && (
        <button type="button" onClick={onAnyway} disabled={busy || blocked} className={`${LINK} block`}>{td('anyway')}</button>
      )}
      {onOtherName && (needsName || code === 'name_missing') && <OtherName was={name} busy={busy} onSave={onOtherName} />}
    </div>
  );
}

/** Another name, where the screen has no field for it. It starts from the one that was refused, and stays when the next one is too. */
function OtherName({ was, busy, onSave }: { was: string; busy?: boolean; onSave: (name: string) => void }) {
  const td = useTranslations('bookDuplicates');
  const [name, setName] = useState(was);
  const next = name.trim();
  return (
    <form className="flex items-end gap-2 pt-1" onSubmit={e => { e.preventDefault(); if (next && next !== was.trim() && !busy) onSave(next); }}>
      <label className="min-w-0 flex-1">
        <span className="mb-1 block text-13 font-bold text-ink-500">{td('otherNameLabel')}</span>
        <input value={name} onChange={e => setName(e.target.value)} dir="auto" maxLength={60} aria-label={td('otherNameLabel')}
          className="block min-h-[44px] w-full rounded-xl bg-white px-3 text-[16px] font-bold text-ink-900 outline-none" />
      </label>
      <button type="submit" disabled={busy || !next || next === was.trim()} className="min-h-[44px] shrink-0 rounded-xl bg-brand-600 px-4 text-[14px] font-bold text-white disabled:opacity-50">
        {td('otherNameSave')}
      </button>
    </form>
  );
}

/** The workout that is there, opened in its place. */
function ExistingOne({ id, onGoTo, describe }: { id: string; onGoTo?: (entry: LibraryEntry) => void; describe?: (id: string) => Promise<string | null> }) {
  const td = useTranslations('bookDuplicates');
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [entry, setEntry] = useState<LibraryEntry | null>(null);
  const [line, setLine] = useState<string | null>(null);

  const toggle = async () => {
    if (open) { setOpen(false); return; }
    setOpen(true);
    if (entry || line !== null) return;
    setState('loading');
    try {
      if (describe) {
        const said = await describe(id);
        setLine(said);
        setState(said === null ? 'failed' : 'idle');
        return;
      }
      const res = await fetch('/api/academy/library', { headers: await apiHeaders() });
      const body = (await res.json().catch(() => null)) as { entries?: LibraryEntry[] } | null;
      const found = res.ok ? body?.entries?.find(e => e.id === id) ?? null : null;
      setEntry(found);
      setState(found ? 'idle' : 'failed');
    } catch {
      setState('failed');
    }
  };

  return (
    <div>
      <button type="button" onClick={() => void toggle()} aria-expanded={open} className={LINK}>{open ? td('hide') : td('open')}</button>
      {open && (
        <div className={`${CARD} space-y-1.5 px-3 py-2.5`}>
          {state === 'loading' && <p className="text-13 text-ink-500">{td('loading')}</p>}
          {state === 'failed' && <p className="text-13 font-bold text-accent-red-ink">{td('openFailed')}</p>}
          {line !== null && <p className="text-13 text-ink-700" dir="auto">{line}</p>}
          {entry && (
            <>
              <b className="block text-[15px] font-extrabold" dir="auto">{entry.name}</b>
              {entry.notes && <p className="text-13 text-ink-500" dir="auto">{entry.notes}</p>}
              <Shape bars={classifyShape(fromLibrarySteps(entry.steps), entry.name, entry.kind)} />
              {onGoTo && (
                <button type="button" onClick={() => { if (window.confirm(td('goToAsk'))) onGoTo(entry); }} className={LINK}>{td('goTo')}</button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** It was saved, and nobody looked if it is there already. Never "there is none". */
export function NotCompared() {
  const td = useTranslations('bookDuplicates');
  return <p role="status" className="px-1 text-13 font-bold text-[#8A4308]">{td('notCompared')}</p>;
}

/** What an import did not bring in. `written` more can come from "save anyway" of a row. */
export function useNotBrought() {
  const [rows, setRows] = useState<NotBrought[]>([]);
  const [unread, setUnread] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  /** The row that was asked for and not brought in: refused again, or nobody knows. */
  const [failed, setFailed] = useState<{ key: string; known: boolean } | null>(null);

  const clear = () => { setRows([]); setUnread(false); setBusyKey(null); setFailed(null); };
  const take = (body: unknown) => { setRows(notBrought(body)); setUnread(notCompared(body)); };
  /** Answers how many were written. `here`: the screen that asked is still the one that is open. */
  const anyway = async (key: string, ask: Record<string, unknown>, here: () => boolean = () => true): Promise<number> => {
    setBusyKey(key);
    setFailed(null);
    let written = 0;
    try {
      const res = await fetch('/api/academy/library/import', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ ...ask, saveAnyway: [key] }) });
      const body = await res.json().catch(() => null);
      if (!here()) return 0;
      written = res.ok ? Number((body as { written?: unknown } | null)?.written || 0) : 0;
      // The fill is asked as a whole, so what was written can be another row: this one is saved only when the answer has the list of what
      // was left out, and this key is not in it.
      const told = res.ok && Array.isArray((body as { duplicates?: unknown } | null)?.duplicates);
      const still = told ? notBrought(body).find(d => d.key === key) : undefined;
      if (still) {
        setRows(list => list.map(d => (d.key === key ? still : d)));
        setFailed({ key, known: true });
      } else if (told && written > 0) setRows(list => list.filter(d => d.key !== key));
      else setFailed({ key, known: false });
    } catch {
      if (here()) setFailed({ key, known: false });
    } finally {
      if (here()) setBusyKey(null);
    }
    return written;
  };
  return { rows, unread, busyKey, failed, clear, take, anyway };
}

export function NotBroughtList({ list, onAnyway }: { list: ReturnType<typeof useNotBrought>; onAnyway: (key: string) => void }) {
  const td = useTranslations('bookDuplicates');
  const { rows, unread, busyKey, failed } = list;
  return (
    <>
      {unread && <NotCompared />}
      {rows.length > 0 && (
        <section aria-label={td('importTitle', { n: rows.length })} className={`${CARD} px-4 py-3`}>
          <p role="status" className="text-[15px] font-extrabold text-ink-900">{td('importTitle', { n: rows.length })}</p>
          <ul>
            {rows.map(row => (
              <li key={row.key} className="border-b border-[#EFEFF4] py-2.5 last:border-0">
                <b className="block text-[15px] font-bold text-ink-900" dir="auto">{row.name}</b>
                <span className="block text-13 text-[#8A4308]">
                  {row.code === 'name_taken' ? (row.existing ? td.rich('rowNameTaken', { ...RICH, name: row.existing.name }) : td('rowNameTakenUnnamed'))
                    : row.existing ? td.rich('rowInBook', { ...RICH, name: row.existing.name }) : td('rowInBookUnnamed')}
                </span>
                {row.code === 'already_in_book' && (
                  <button type="button" disabled={busyKey !== null} onClick={() => onAnyway(row.key)} aria-label={td('anywayFor', { name: row.name })} className={LINK}>
                    {td('anyway')}
                  </button>
                )}
                {failed?.key === row.key && <span role="alert" className="block text-13 font-bold text-accent-red-ink">{td(failed.known ? 'rowFailed' : 'rowUnknown')}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

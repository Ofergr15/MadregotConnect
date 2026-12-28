'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { KIND_REQUIRED_TEXT, kindHint, missingKinds, type KindChoice } from '@/lib/academy/kind-choice';
import { LIBRARY_KINDS } from '@/lib/academy/library';
import { importTickedByDefault } from '@/lib/academy/book-import';
import { useTranslations } from 'next-intl';
import { Check } from 'lucide-react';
import { apiHeaders } from '@/lib/api';
import { cn } from '@/lib/utils';
import { fromLibrarySteps, profileBar } from '@/lib/academy/book-steps';
import type { ImportCandidate, ImportStatus } from '@/lib/academy/book-import';
import { Sheet, LoadError } from '@/components/ui';
import { NotBroughtList, useNotBrought } from './BookDuplicate';
import { BarButton, CARD, N, PrimaryButton, ProfileBar, RICH } from './ui';

// ── "כל האימונים שכבר באפליקציה ייובאו לכאן" — the review before the import ─────────────
//
// The manager's button. The server scans every plan, converts and dedupes
// (lib/academy/book-import.ts) and returns a list; NOTHING is written until this screen's
// button is pressed, and then only the rows that are ticked. New sessions start ticked,
// the ones that need a look start unticked with the reason on the row, and the ones the
// book already has are listed (so the count adds up) but cannot be ticked.

type Row = Omit<ImportCandidate, 'sources'> & { sources: Array<{ weekStart: string; dayOfWeek: number; origin: 'club' | 'academy' }> };

interface ImportResponse {
  candidates: Row[];
  summary?: Record<ImportStatus, number>;
  plansScanned?: number;
  tableMissing?: boolean;
}

/** Kept mounted and opened by `open` (the shared sheet owns a history entry): every opening starts from a new scan. */
export function BookImport({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported?: () => void }) {
  const t = useTranslations('workoutBook');
  const [data, setData] = useState<ImportResponse | null>(null);
  const [error, setError] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // The type of each row, chosen by the manager — none to begin with (kind-choice.ts).
  const [kinds, setKinds] = useState<Record<string, KindChoice>>({});
  const [busy, setBusy] = useState(false);
  const [written, setWritten] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const left = useNotBrought();
  const clearLeft = useRef(left.clear);

  // Which opening an answer belongs to: a save that lands after the sheet was closed and opened again is not this one's.
  const run = useRef(0);

  useEffect(() => {
    if (!open) return;
    run.current += 1;
    setData(null); setError(false); setPicked(new Set()); setKinds({}); setBusy(false); setWritten(null); setSaveError(null); clearLeft.current();
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/academy/library/import', { headers: await apiHeaders() });
        const body = (await res.json()) as ImportResponse;
        if (cancelled) return;
        if (!res.ok) { setError(true); return; }
        setData(body);
        setPicked(new Set(body.candidates.filter(c => importTickedByDefault(c)).map(c => c.key)));
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => { cancelled = true; };
  }, [open, attempt]);

  const rows = useMemo(() => data?.candidates ?? [], [data]);
  const summary = data?.summary ?? { new: 0, existing: 0, review: 0 };

  const save = async () => {
    const mine = run.current;
    const here = () => mine === run.current;
    setBusy(true);
    setSaveError(null);
    try {
      const res = await fetch('/api/academy/library/import', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({ keys: [...picked], kinds }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { if (here()) setSaveError(res.status === 409 ? t('import.nameTaken') : t('import.failed')); return; }
      if (here()) { setWritten(Number(body.written || 0)); left.take(body); }
      onImported?.();
    } catch {
      if (here()) setSaveError(t('import.failed'));
    } finally {
      if (here()) setBusy(false);
    }
  };

  const saveAnyway = async (key: string) => {
    const mine = run.current;
    const more = await left.anyway(key, { keys: [key], kinds: { [key]: kinds[key] } }, () => mine === run.current);
    if (!more) return;
    setWritten(n => (n ?? 0) + more);
    onImported?.();
  };

  const toggle = (row: Row) => {
    if (!row.saveable || written !== null) return;
    setPicked(prev => {
      const next = new Set(prev);
      if (next.has(row.key)) next.delete(row.key); else next.add(row.key);
      return next;
    });
  };

  const missing = useMemo(() => missingKinds(picked, kinds), [picked, kinds]);

  const ordered = useMemo(() => {
    const rank: Record<ImportStatus, number> = { new: 0, review: 1, existing: 2 };
    return [...rows].sort((a, b) => rank[a.status] - rank[b.status] || b.uses - a.uses);
  }, [rows]);

  return (
    <Sheet
      open={open}
      onOpenChange={o => { if (!o) onClose(); }}
      beforeClose={() => written !== null || !Object.keys(kinds).length || window.confirm(t('import.leaveAsk'))}
      title={t('import.title')}
      leadingAction={<BarButton onClick={onClose}>{written !== null ? t('close') : t('cancel')}</BarButton>}
      className="mx-auto max-w-2xl bg-[#F4F4F8]"
      bodyClassName="flex flex-col gap-3.5 [&>*]:shrink-0"
      footer={(
        <div className="flex flex-none flex-col gap-2.5 px-4 pb-4 pt-2" dir="rtl">
          {written !== null
          ? <PrimaryButton onClick={onClose}>{t.rich('import.written', { ...RICH, n: written })}</PrimaryButton>
          : (
            <>
              {missing.length > 0 && <p className="text-center text-[13px] font-bold text-[#8A4308]">{KIND_REQUIRED_TEXT} · <N>{missing.length}</N></p>}
              <PrimaryButton onClick={() => void save()} disabled={!picked.size || missing.length > 0} busy={busy}>{t('import.save', { n: picked.size })}</PrimaryButton>
            </>
          )}
        </div>
      )}
    >
        {error && <LoadError title={t('import.loadFailed')} onRetry={() => setAttempt((n) => n + 1)} />}
        {!data && !error && <p className="py-6 text-center text-sm text-ink-400">{t('import.scanning')}</p>}
        {data?.tableMissing && <p className="py-6 text-center text-sm text-ink-400">{t('bookNotSetUp')}</p>}
        {data && !data.tableMissing && (
          <>
            <p className="px-1 text-sm text-ink-500">{t.rich('import.scanned', { ...RICH, plans: data.plansScanned ?? 0, sessions: rows.length })}</p>
            <div className="grid grid-cols-3 gap-2">
              {(['new', 'existing', 'review'] as const).map(s => (
                <div key={s} className={cn(CARD, 'rounded-2xl px-3 py-2.5')}>
                  <small className="block text-xs font-bold text-ink-400">{t(`import.status.${s}`)}</small>
                  <N className="text-[19px] font-black text-ink-900">{summary[s]}</N>
                </div>
              ))}
            </div>
            {saveError && <p className="text-center text-sm font-bold text-accent-red-ink">{saveError}</p>}
            {written !== null && <NotBroughtList list={left} onAnyway={key => void saveAnyway(key)} />}
            <div className={CARD}>
              {ordered.map(row => {
                const model = row.steps ? fromLibrarySteps(row.steps) : null;
                const on = picked.has(row.key);
                return (
                  <Fragment key={row.key}>
                  <div
                    role={row.saveable ? 'checkbox' : undefined}
                    aria-checked={row.saveable ? on : undefined}
                    tabIndex={row.saveable ? 0 : -1}
                    onClick={() => toggle(row)}
                    onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(row); } }}
                    className={cn('flex min-h-[64px] items-center gap-3 border-b border-[#EFEFF4] px-4 py-3 last:border-0', row.saveable ? 'cursor-pointer' : 'opacity-80')}
                  >
                    <span className={cn(
                      'grid h-[26px] w-[26px] shrink-0 place-items-center rounded-lg border-2 text-white',
                      on ? 'border-brand-600 bg-brand-600' : row.saveable ? 'border-ink-300' : 'border-transparent bg-[#F4F4F8]',
                    )}>
                      {on && <Check className="h-4 w-4" strokeWidth={3.5} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-[16px] font-extrabold text-ink-900"><bdi>{row.name}</bdi></b>
                      <small className="mt-0.5 block text-13 text-ink-400">
                        <span className={cn('font-bold', row.status === 'new' ? 'text-[#0E7A3C]' : row.status === 'review' ? 'text-[#8A4308]' : 'text-ink-500')}>
                          {t(`import.status.${row.status}`)}
                        </span>
                        {' · '}{t.rich('uses', { ...RICH, count: row.uses })}
                        {row.reasons.length > 0 && <> · {row.reasons.map(r => t(`import.reason.${r}`)).join(', ')}</>}
                      </small>
                    </span>
                    {model && <ProfileBar segments={profileBar(model, null)} size="sm" />}
                  </div>
                  {on && (
                    <div className="border-b border-[#EFEFF4] px-4 pb-3" onClick={e => e.stopPropagation()}>
                      {kindHint(row.kind, kinds[row.key] ?? null) && (
                        <button type="button" onClick={() => setKinds(k => ({ ...k, [row.key]: row.kind }))} className="min-h-[36px] text-[13px] font-bold text-brand-600">
                          {t('import.looksLike', { kind: t(`chip.${row.kind}`) })}
                        </button>
                      )}
                      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1">
                        {LIBRARY_KINDS.map(k => (
                          <button key={k} type="button" aria-pressed={kinds[row.key] === k} onClick={() => setKinds(m => ({ ...m, [row.key]: k }))}
                            className={cn('h-10 shrink-0 whitespace-nowrap rounded-full px-3.5 text-[14px] font-bold', kinds[row.key] === k ? 'bg-ink-900 text-white' : 'bg-[#F4F4F8] text-ink-500')}>
                            {t(`chip.${k}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  </Fragment>
                );
              })}
            </div>
          </>
        )}
    </Sheet>
  );
}

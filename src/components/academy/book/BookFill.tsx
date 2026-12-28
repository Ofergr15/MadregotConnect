'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, Flame, Leaf, Mountain, Route, Timer, type LucideIcon, Zap } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { apiHeaders } from '@/lib/api';
import { cn } from '@/lib/utils';
import { LIBRARY_KINDS, isUnclassified, type LibraryEntry, type LibraryKind } from '@/lib/academy/library';
import { KIND_REQUIRED_TEXT } from '@/lib/academy/kind-choice';
import { ESTIMATE_THRESHOLD_SEC, bookTotals, fromLibrarySteps, profileBar } from '@/lib/academy/book-steps';
import { classifyFacts, classifyShape, classifyWorkout, type Classified } from '@/lib/academy/book-classify';
import { NotBroughtList, useNotBrought } from './BookDuplicate';
import { BarButton, CARD, FlowOverlay, FlowScreen, N, PrimaryButton, ProfileBar, RICH, clockText, kmText, Shape } from './ui';

// ── "למלא את הספר מכל ההיסטוריה" and "סיווג" (Ofer, 2026-10-20) ───────────────────────────
//
// The fill: one button that writes every session the history holds (the club's weeks, the
// one-day sessions, the legacy templates) and the book does not — each one UNCLASSIFIED, its
// type only the import's guess. The classify screen then turns guesses into choices, one
// entry per screen with its drawing and size, so a manager gets through a hundred in minutes.

interface FillPreview {
  toAdd: number;
  alreadyIn: number;
  ready: boolean;
  sources: { club: number; academy: number; day: number; template: number };
}

export function BookFill({ onClose, onFilled }: { onClose: () => void; onFilled?: () => void }) {
  const t = useTranslations('workoutBook');
  const [preview, setPreview] = useState<FillPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [written, setWritten] = useState<number | null>(null);
  const left = useNotBrought();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/academy/library/import', { headers: await apiHeaders() });
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || !body.fill) { setError(t('fill.loadFailed')); return; }
        setPreview(body.fill as FillPreview);
      } catch {
        if (!cancelled) setError(t('fill.loadFailed'));
      }
    })();
    return () => { cancelled = true; };
  }, [t]);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/academy/library/import', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({ action: 'fill' }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(body?.needsMigration ? t('fill.needsMigration') : t('fill.failed')); return; }
      setWritten(Number(body.written || 0));
      left.take(body);
      onFilled?.();
    } catch {
      setError(t('fill.failed'));
    } finally {
      setBusy(false);
    }
  };

  const saveAnyway = async (key: string) => {
    const more = await left.anyway(key, { action: 'fill' });
    if (!more) return;
    setWritten(n => (n ?? 0) + more);
    onFilled?.();
  };

  return (
    <FlowOverlay label={t('fill.title')}>
      <FlowScreen
        title={t('fill.title')}
        leading={<BarButton onClick={onClose}>{written !== null ? t('close') : t('cancel')}</BarButton>}
        footer={written !== null
          ? <PrimaryButton onClick={onClose}>{t.rich('fill.written', { ...RICH, n: written })}</PrimaryButton>
          : <PrimaryButton onClick={() => void run()} disabled={!preview || !preview.ready || preview.toAdd === 0} busy={busy}>
              {preview && preview.toAdd === 0 ? t('fill.nothing') : t('fill.go', { n: preview?.toAdd ?? 0 })}
            </PrimaryButton>}
      >
        {!preview && !error && <p className="py-6 text-center text-sm text-ink-400">{t('import.scanning')}</p>}
        {error && <p className="py-4 text-center text-sm font-bold text-accent-red-ink">{error}</p>}
        {written !== null && <NotBroughtList list={left} onAnyway={key => void saveAnyway(key)} />}
        {preview && (
          <>
            <div className={cn(CARD, 'px-4 py-4')}>
              <p className="text-[15px] leading-relaxed text-ink-700">{t('fill.lead')}</p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Stat label={t('fill.toAdd')} value={preview.toAdd} strong />
                <Stat label={t('fill.alreadyIn')} value={preview.alreadyIn} />
              </div>
              <p className="mt-3 text-13 text-ink-400">
                {t.rich('fill.sources', { ...RICH, weeks: preview.sources.club + preview.sources.academy, days: preview.sources.day, templates: preview.sources.template })}
              </p>
            </div>
            <div className={cn(CARD, 'px-4 py-3.5 text-[14px] leading-relaxed text-ink-500')}>
              {t('fill.unclassified')}
            </div>
            {!preview.ready && <p className="px-1 text-center text-sm font-bold text-[#8A4308]">{t('fill.needsMigration')}</p>}
          </>
        )}
      </FlowScreen>
    </FlowOverlay>
  );
}

function Stat({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className="rounded-2xl bg-[#F4F4F8] px-3 py-2.5">
      <small className="block text-xs font-bold text-ink-400">{label}</small>
      <N className={cn('text-[22px] font-black', strong ? 'text-brand-600' : 'text-ink-900')}>{value}</N>
    </div>
  );
}

/** The entries still waiting for a type, most-used first. */
export function unclassifiedOf(entries: LibraryEntry[]): LibraryEntry[] {
  return entries.filter(isUnclassified).sort((a, b) => b.useCount - a.useCount || a.name.localeCompare(b.name));
}

const KIND_STYLE: Record<LibraryKind, { icon: LucideIcon; cls: string }> = {
  easy: { icon: Leaf, cls: 'bg-[#E6F7EC] text-[#15803d]' },
  intervals: { icon: Zap, cls: 'bg-[#FFE8EC] text-[#C8102E]' },
  tempo: { icon: Flame, cls: 'bg-[#FFF1DE] text-[#B45309]' },
  long: { icon: Route, cls: 'bg-[#EDE7FF] text-[#5b21b6]' },
  hills: { icon: Mountain, cls: 'bg-[#E7F4FF] text-[#0369a1]' },
  test: { icon: Timer, cls: 'bg-[#f2f2f7] text-ink-900' },
};
/** Beside the kind's name, which says it. */
function KindIcon({ kind }: { kind: LibraryKind }) {
  const Icon = KIND_STYLE[kind].icon;
  return <Icon className="h-4 w-4" aria-hidden />;
}

/**
 * "זיהיתי לבד" (mockup ~/.cache/madregot/book-classify, Ofer 10-23): every unclassified
 * entry, its type DETECTED from the session's shape (lib/academy/book-classify) — grouped,
 * so a whole group is one tap ("לאשר את כולם"), or opened one by one: the drawing, the
 * size, the detected type with why, "✓ נכון" or another type.
 */
export function BookClassify({ entries, onClose, onClassified }: {
  entries: LibraryEntry[];
  onClose: () => void;
  onClassified: (entry: LibraryEntry) => void;
}) {
  const t = useTranslations('workoutBook');
  const [queue] = useState(() => unclassifiedOf(entries).map(e => e.id));
  const [doneIds, setDoneIds] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<LibraryKind | null>(null);
  const byId = useMemo(() => new Map(entries.map(e => [e.id, e])), [entries]);
  const detected = useMemo(() => new Map(queue.map((id) => {
    const e = byId.get(id)!;
    return [id, classifyWorkout(fromLibrarySteps(e.steps), e.name)] as const;
  })), [queue, byId]);
  const left = queue.filter((id) => !doneIds.has(id));
  const allGroups = LIBRARY_KINDS.map((k) => [k, left.filter((id) => detected.get(id)?.kind === k)] as const).filter(([, ids]) => ids.length);
  const groups = filter ? allGroups.filter(([k]) => k === filter) : allGroups;

  const save = async (items: Array<{ id: string; kind: LibraryKind }>) => {
    if (!items.length || busy) return false;
    setBusy(true); setError(null);
    try {
      const res = await fetch('/api/academy/library/classify', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ items }) });
      if (!res.ok) { setError(t('classify.failed')); return false; }
      for (const it of items) { const e = byId.get(it.id); if (e) onClassified({ ...e, kind: it.kind, kindConfirmed: true }); }
      setDoneIds((d) => new Set([...d, ...items.map((x) => x.id)]));
      return true;
    } catch { setError(t('classify.failed')); return false; } finally { setBusy(false); }
  };
  // One by one: after a choice, straight on to the next one still waiting.
  const choose = async (id: string, kind: LibraryKind) => {
    if (await save([{ id, kind }])) setOpenId(left.find((x) => x !== id) ?? null);
  };

  const open = openId ? byId.get(openId) ?? null : null;
  return (
    <FlowOverlay label={t('classify.title')}>
      {open ? (
        <OneEntry entry={open} guess={detected.get(open.id)!} busy={busy} error={error}
          position={queue.length - left.length + 1} total={queue.length}
          onBack={() => setOpenId(null)} onChoose={(k) => void choose(open.id, k)} onSkip={() => setOpenId(left.find((x) => x !== open.id && left.indexOf(x) > left.indexOf(open.id)) ?? null)} />
      ) : (
        <FlowScreen
          title={t('classify.detectedTitle')}
          leading={<BarButton onClick={onClose}>{t('close')}</BarButton>}
          trailing={<span className="text-13 font-bold text-ink-400">{t('classify.toApprove', { n: left.length })}</span>}
          footer={left.length ? undefined : <PrimaryButton onClick={onClose}>{t('finish')}</PrimaryButton>}
        >
          {!left.length && (
            <div className={cn(CARD, 'px-5 py-8 text-center')}>
              <p className="text-[19px] font-black text-ink-900">{queue.length ? <>{t('classify.allClassified')} <Check className="inline h-4 w-4 align-[-3px]" strokeWidth={3} aria-hidden /></> : t('classify.emptyTitle')}</p>
              {queue.length > 0 && <p className="mt-1 text-sm text-ink-500">{t('classify.gotType', { n: doneIds.size })}</p>}
            </div>
          )}
          {left.length > 0 && <p className="px-1 pb-2 text-13 leading-relaxed text-ink-500">{t('classify.detectedLead')}</p>}
          {allGroups.length > 1 && (
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-2.5">
              {[[null, left.length] as const, ...allGroups.map(([k, ids]) => [k, ids.length] as const)].map(([k, n]) => (
                <button key={k ?? 'all'} type="button" onClick={() => setFilter(k)}
                  className={cn('min-h-[34px] shrink-0 rounded-full px-3 text-[13px] font-extrabold', filter === k ? 'bg-ink-900 text-white' : 'bg-card text-ink-700')}>
                  {k ? t(`chip.${k}`) : t('kind.all')} <N>{n}</N>
                </button>
              ))}
            </div>
          )}
          {error && <p className="pb-2 text-center text-sm font-bold text-accent-red-ink">{error}</p>}
          <div className="space-y-2.5">
            {groups.map(([kind, ids]) => (
              <section key={kind} className={cn(CARD, 'overflow-hidden')}>
                <div className="flex items-center gap-2 px-3.5 py-3">
                  <span className={cn('inline-flex items-center gap-1 rounded-full px-3 py-1 text-[14px] font-black', KIND_STYLE[kind].cls)}><KindIcon kind={kind} /> {t(`chip.${kind}`)}</span>
                  <span className="flex-1 text-13 text-ink-400">{t.rich('classify.groupCount', { ...RICH, n: ids.length })}</span>
                  <button type="button" disabled={busy} onClick={() => void save(ids.map((id) => ({ id, kind })))}
                    className="min-h-[36px] rounded-full bg-[#15803d] px-3.5 text-[13px] font-black text-white disabled:opacity-50"><Check className="inline h-3.5 w-3.5 align-[-2px]" strokeWidth={3} aria-hidden /> {t('classify.approveAll')}</button>
                </div>
                {ids.map((id) => {
                  const e = byId.get(id)!;
                  const model = fromLibrarySteps(e.steps);
                  const guess = detected.get(id)!;
                  const row = classifyFacts(model, e.name, guess);
                  return (
                    <div key={id} className="grid grid-cols-[1fr_124px] items-center gap-3 border-t-[0.5px] border-black/[0.08] px-3.5 py-2.5">
                      <button type="button" onClick={() => setOpenId(id)} className="min-w-0 text-start">
                        <bdi className="block text-[15px] font-extrabold leading-snug text-ink-900">{e.name}</bdi>
                        <span className="mt-1 flex flex-wrap items-center gap-1.5 text-12 text-ink-500">
                          {row.facts.map((f) => <span key={f} className="rounded-md bg-page px-1.5 py-px text-ink-700">{f}</span>)}
                          {row.pace ? <span>{row.pace}</span> : <span className="font-bold text-[#c27400]">{t('classify.byStructure')}</span>}
                        </span>
                      </button>
                      <button type="button" onClick={() => setOpenId(id)} aria-label={e.name}>
                        <Shape bars={classifyShape(model, e.name, guess.kind)} />
                      </button>
                      {guess.confidence === 'likely' && (
                        <div className="col-span-2 -mt-1 flex gap-1.5">
                          <button type="button" disabled={busy} onClick={() => void save([{ id, kind }])} className="min-h-[32px] rounded-full bg-[#E8F7EE] px-3 text-[12.5px] font-extrabold text-[#15803d]"><Check className="inline h-3.5 w-3.5 align-[-2px]" strokeWidth={3} aria-hidden /> {t('classify.correct')}</button>
                          <button type="button" onClick={() => setOpenId(id)} className="min-h-[32px] rounded-full bg-page px-3 text-[12.5px] font-extrabold text-ink-700">{t('classify.otherCategory')}</button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            ))}
          </div>
        </FlowScreen>
      )}
    </FlowOverlay>
  );
}

/** One entry, like the day's workout: its drawing and size, the detected type with why, ✓ or another type. */
function OneEntry({ entry, guess, busy, error, position, total, onBack, onChoose, onSkip }: {
  entry: LibraryEntry; guess: Classified; busy: boolean; error: string | null; position: number; total: number;
  onBack: () => void; onChoose: (k: LibraryKind) => void; onSkip: () => void;
}) {
  const t = useTranslations('workoutBook');
  const model = useMemo(() => fromLibrarySteps(entry.steps), [entry]);
  const size = useMemo(() => (model ? bookTotals(model, ESTIMATE_THRESHOLD_SEC) : null), [model]);
  const style = KIND_STYLE[guess.kind];
  return (
    <FlowScreen
      title={t('classify.oneTitle')}
      leading={<BarButton onClick={onBack}>{t('classify.allGroups')}</BarButton>}
      trailing={<span className="text-13 font-bold text-ink-400">{t.rich('classify.position', { ...RICH, position, total })}</span>}
      footer={
        <div className="space-y-2.5">
          <PrimaryButton onClick={() => onChoose(guess.kind)} disabled={busy}><span><Check className="inline h-4 w-4 align-[-3px]" strokeWidth={3} aria-hidden /> {t('classify.correctKind', { kind: t(`chip.${guess.kind}`) })}</span></PrimaryButton>
          <div className="flex flex-wrap justify-center gap-1.5">
            {LIBRARY_KINDS.filter((k) => k !== guess.kind).map((k) => (
              <button key={k} type="button" disabled={busy} onClick={() => onChoose(k)}
                className="min-h-[38px] rounded-full bg-card px-3.5 text-[13px] font-extrabold text-ink-700 shadow-[0_1px_2px_rgba(0,0,0,0.08)]">{t(`chip.${k}`)}</button>
            ))}
            <button type="button" onClick={onSkip} className="min-h-[38px] px-2 text-[13px] font-bold text-ink-400">{t('classify.skipOne')}</button>
          </div>
        </div>
      }
    >
      <div className={cn(CARD, 'px-4 py-4')}>
        <h3 className="text-[21px] font-black leading-snug text-ink-900"><bdi>{entry.name}</bdi></h3>
        <p className="mt-0.5 text-13 text-ink-400">
          {size && size.distanceM > 0 && <><N className="font-bold text-ink-700">{kmText(size.distanceM)}</N> {t('unit.km')} · </>}
          {size && size.durationSec > 0 && <><N className="font-bold text-ink-700">{clockText(size.durationSec)}</N> · </>}
          {t.rich('uses', { ...RICH, count: entry.useCount })}
        </p>
        {model && <div className="mt-3"><ProfileBar segments={profileBar(model, null)} size="md" /></div>}
        <div className={cn('mt-4 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[15px] font-black', style.cls)}>
          <KindIcon kind={guess.kind} /> {t(`chip.${guess.kind}`)}
          <span className="text-xs font-extrabold opacity-70">{t(guess.confidence === 'sure' ? 'classify.sure' : 'classify.likely')}</span>
        </div>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-600"><b className="text-ink-900">{t('classify.why')}</b> {guess.reason}</p>
        {error && <p className="mt-2 text-center text-sm font-bold text-accent-red-ink">{error}</p>}
      </div>
    </FlowScreen>
  );
}

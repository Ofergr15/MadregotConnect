'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, BookOpen, Copy } from 'lucide-react';
import { apiHeaders, useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useFeature } from '@/lib/features/use-feature';
import { Button, SegmentedControl, Sheet } from '@/components/ui';
import type { GroupedWeeklyPlans } from '@/lib/ai/types';
import {
  PACKS, academyEntries, asGrouped, clubEntries, copyKey, dayHasWorkouts, insertBody, thresholdsBody, toolErrorKey,
  type CopyPreview, type InsertMode, type InsertPreview, type LibrarySource, type Pack, type ToolError,
} from '@/lib/coach/club-week-view';

// ═════════════════════════════════════════════════════════════════════════════
// The club plan builder's two shortcuts (TP #8, F-12), behind `club_plan_tools`:
//   • "להעתיק את השבוע הקודם" — GET /api/coach/club-week/copy previews last week's club
//     week; when `targetExists` the sheet warns before it replaces this week's plan.
//   • "מהספרייה" — a workout from the club library (GET /api/workouts/library) or the
//     academy book (GET /api/academy/library) into one day, via POST /api/coach/club-week/insert.
// Both routes are PREVIEW ONLY: they answer a week and write nothing. `onApply` hands that
// week to the builder, which saves it the way it saves every week (POST / PUT /api/plans).
// ═════════════════════════════════════════════════════════════════════════════

const KNOWN_KINDS = ['intervals', 'tempo', 'long', 'easy', 'hills', 'test'];

export function ClubPlanTools({ weekStartDate, grouped, hasPlan, onApply, className }: {
  weekStartDate: string;
  className?: string;
  /** The week the builder holds (null when the week has no plan yet). */
  grouped: GroupedWeeklyPlans | null;
  hasPlan: boolean;
  /** Save this week through the builder's own /api/plans path. */
  onApply: (next: GroupedWeeklyPlans) => Promise<void> | void;
}) {
  const t = useTranslations('clubPlanTools');
  const on = useFeature('club_plan_tools');
  const [copyOpen, setCopyOpen] = useState(false);
  const [libOpen, setLibOpen] = useState(false);
  if (!on) return null;
  return (
    <div data-testid="club-plan-tools" className={cn('flex flex-wrap items-center gap-2', className)} dir="rtl">
      <Button variant="secondary" size="sm" className="min-h-[44px]" onClick={() => setCopyOpen(true)}>
        <Copy className="h-4 w-4" aria-hidden />{t('copyButton')}
      </Button>
      {hasPlan && (
        <Button variant="secondary" size="sm" className="min-h-[44px]" onClick={() => setLibOpen(true)}>
          <BookOpen className="h-4 w-4" aria-hidden />{t('libraryButton')}
        </Button>
      )}
      <CopySheet open={copyOpen} onOpenChange={setCopyOpen} weekStartDate={weekStartDate} onApply={onApply} />
      <LibrarySheet open={libOpen} onOpenChange={setLibOpen} grouped={grouped} onApply={onApply} />
    </div>
  );
}

function ErrorLine({ k }: { k: ToolError }) {
  const t = useTranslations('clubPlanTools');
  return <p role="alert" className="rounded-[12px] bg-[#FEF2F2] px-3 py-2 text-[13px] text-[#b91c1c]">{t(`err.${k}`)}</p>;
}

function CopySheet({ open, onOpenChange, weekStartDate, onApply }: {
  open: boolean; onOpenChange: (o: boolean) => void; weekStartDate: string; onApply: (next: GroupedWeeklyPlans) => Promise<void> | void;
}) {
  const t = useTranslations('clubPlanTools');
  const [preview, setPreview] = useState<CopyPreview | null>(null);
  const [err, setErr] = useState<ToolError | null>(null);
  const [busy, setBusy] = useState(false);

  // Read each time the sheet opens (never cached: the source week may have changed since).
  useEffect(() => {
    if (!open) return;
    let live = true;
    setBusy(true); setErr(null); setPreview(null);
    (async () => {
      try {
        const res = await fetch(copyKey(weekStartDate), { headers: await apiHeaders(), cache: 'no-store' });
        const body = await res.json().catch(() => null);
        if (!live) return;
        if (!res.ok) setErr(toolErrorKey(res.status, body?.error));
        else setPreview(body as CopyPreview);
      } catch {
        if (live) setErr('failed');
      } finally {
        if (live) setBusy(false);
      }
    })();
    return () => { live = false; };
  }, [open, weekStartDate]);

  const apply = async () => {
    const next = preview ? asGrouped(preview.parsed) : null;
    if (!next) { setErr('invalid'); return; }
    setBusy(true);
    try { await onApply(next); onOpenChange(false); } finally { setBusy(false); }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('copyTitle')}>
      <div className="space-y-3 pb-2" dir="rtl">
        {busy && !preview && <div data-testid="copy-loading" className="h-20 animate-pulse rounded-[14px] bg-page" />}
        {err && <ErrorLine k={err} />}
        {preview && (
          <>
            <p data-testid="copy-summary" className="text-[14.5px] font-bold text-ink-900">
              {t('copySummary', { from: preview.fromWeek, count: preview.workouts })}
            </p>
            <p className="text-[12.5px] text-ink-400">{t('copyNote')}</p>
            {preview.targetExists && (
              <div data-testid="copy-replace-warning" role="alert" className="flex gap-2 rounded-[14px] border-[1.5px] border-[#F5C04A] bg-[#FFF7E6] px-3 py-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B7791F]" aria-hidden />
                <span className="text-[13px] leading-snug text-[#6B5A2E]">{t('replaceWarning')}</span>
              </div>
            )}
            <Button className="min-h-[48px] w-full" variant={preview.targetExists ? 'danger' : 'primary'} disabled={busy} onClick={() => { void apply(); }}>
              {preview.targetExists ? t('copyReplace') : t('copyLoad')}
            </Button>
          </>
        )}
        <Button className="min-h-[44px] w-full" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
      </div>
    </Sheet>
  );
}

function LibrarySheet({ open, onOpenChange, grouped, onApply }: {
  open: boolean; onOpenChange: (o: boolean) => void; grouped: GroupedWeeklyPlans | null; onApply: (next: GroupedWeeklyPlans) => Promise<void> | void;
}) {
  const t = useTranslations('clubPlanTools');
  const [source, setSource] = useState<LibrarySource>('club');
  const [entryId, setEntryId] = useState<string | null>(null);
  const [day, setDay] = useState<number | null>(null);
  const [mode, setMode] = useState<InsertMode>('add');
  const [paces, setPaces] = useState<Partial<Record<Pack, string>>>({});
  const [preview, setPreview] = useState<InsertPreview | null>(null);
  const [err, setErr] = useState<ToolError | null>(null);
  const [busy, setBusy] = useState(false);
  // The two existing library reads, only while the sheet is open.
  const club = useApi<unknown>(open && source === 'club' ? '/api/workouts/library?limit=100' : null);
  const academy = useApi<unknown>(open && source === 'academy' ? '/api/academy/library' : null);
  const list = source === 'club' ? clubEntries(club.data) : academyEntries(academy.data);
  const listErr = (source === 'club' ? club.error : academy.error) as { status?: number } | undefined;
  const taken = day != null && dayHasWorkouts(grouped, day);

  const reset = () => { setPreview(null); setErr(null); };
  const run = async () => {
    if (!entryId || day == null) return;
    let thresholds: Record<string, number> | undefined;
    if (source === 'academy') {
      const tb = thresholdsBody(paces);
      if (!tb.ok) { setErr('invalid'); return; }
      if (!Object.keys(tb.thresholds).length) { setErr('noThreshold'); return; }
      thresholds = tb.thresholds;
    }
    setBusy(true); reset();
    try {
      const res = await fetch('/api/coach/club-week/insert', {
        method: 'POST', headers: await apiHeaders(true),
        body: JSON.stringify(insertBody({ grouped, dayOfWeek: day, source, entryId, thresholds, mode: taken ? mode : 'add' })),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) setErr(toolErrorKey(res.status, body?.error));
      else setPreview(body as InsertPreview);
    } catch {
      setErr('failed');
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    const next = preview ? asGrouped(preview.parsed) : null;
    if (!next) { setErr('invalid'); return; }
    setBusy(true);
    try { await onApply(next); onOpenChange(false); setPreview(null); } finally { setBusy(false); }
  };
  const packWord = (p: Pack | 'all' | null) => (p == null || p === 'all' ? t('allPacks') : t('pack', { n: p }));

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('libraryTitle')}>
      <div className="space-y-3 pb-2" dir="rtl">
        <SegmentedControl<LibrarySource> value={source} onChange={(v) => { setSource(v); setEntryId(null); reset(); }}
          options={[{ value: 'club', label: t('sourceClub') }, { value: 'academy', label: t('sourceAcademy') }]} />

        {listErr?.status === 404 && source === 'club' ? <ErrorLine k="libraryOff" /> : listErr ? <ErrorLine k="failed" /> : null}
        <ul role="radiogroup" aria-label={t('pickWorkout')} data-testid="library-list" className="max-h-[38vh] space-y-1 overflow-y-auto">
          {list.map((e) => (
            <li key={e.id}>
              <button type="button" role="radio" aria-checked={entryId === e.id} data-entry={e.id} onClick={() => { setEntryId(e.id); reset(); }}
                className={cn('flex min-h-[48px] w-full items-center gap-2 rounded-[12px] px-3 text-start',
                  entryId === e.id ? 'bg-brand-600/10 ring-1 ring-brand-600' : 'bg-page')}>
                <b dir="auto" className="min-w-0 flex-1 truncate text-[14px] text-ink-900">{e.name}</b>
                {e.sub && (
                  <small className="shrink-0 text-[12px] text-ink-400">
                    {source === 'club' ? t('km', { km: e.sub }) : KNOWN_KINDS.includes(e.sub) ? t(`kind.${e.sub}`) : null}
                  </small>
                )}
                {e.pack != null && <small className="shrink-0 rounded-full bg-card px-2 text-[11px] font-bold text-ink-500">{packWord(e.pack as Pack)}</small>}
              </button>
            </li>
          ))}
          {list.length === 0 && !listErr && <li className="px-1 py-2 text-[13px] text-ink-400">{t('libraryEmpty')}</li>}
        </ul>

        <div>
          <p className="pb-1 text-[13px] font-extrabold text-ink-500">{t('pickDay')}</p>
          <div role="radiogroup" aria-label={t('pickDay')} className="grid grid-cols-7 gap-1">
            {[0, 1, 2, 3, 4, 5, 6].map((d) => (
              <button key={d} type="button" role="radio" aria-checked={day === d} data-day={d} onClick={() => { setDay(d); reset(); }}
                className={cn('min-h-[44px] rounded-[10px] text-[13px] font-bold', day === d ? 'bg-ink-900 text-white' : 'bg-page text-ink-700')}>
                {t(`day.${d}`)}
              </button>
            ))}
          </div>
        </div>

        {taken && (
          <div data-testid="mode-choice">
            <p className="pb-1 text-[12.5px] text-ink-500">{t('dayTaken')}</p>
            <SegmentedControl<InsertMode> value={mode} onChange={(v) => { setMode(v); reset(); }}
              options={[{ value: 'add', label: t('modeAdd') }, { value: 'replace', label: t('modeReplace') }]} />
          </div>
        )}

        {source === 'academy' && (
          <div data-testid="thresholds">
            <p className="pb-1 text-[12.5px] text-ink-500">{t('thresholdsNote')}</p>
            <div className="grid grid-cols-3 gap-2">
              {PACKS.map((p) => (
                <label key={p} className="block">
                  <small className="block pb-0.5 text-[11.5px] font-bold text-ink-500">{packWord(p)}</small>
                  <input dir="ltr" inputMode="numeric" placeholder="4:30" value={paces[p] ?? ''} data-pace={p}
                    onChange={(e) => { setPaces({ ...paces, [p]: e.target.value }); reset(); }}
                    className="w-full rounded-xl border border-black/10 bg-page px-3 py-2 text-center text-[15px] tabular-nums focus:outline-none focus:ring-2 focus:ring-brand-600" />
                </label>
              ))}
            </div>
          </div>
        )}

        {err && <ErrorLine k={err} />}

        {preview ? (
          <div data-testid="insert-preview" className="space-y-2 rounded-[14px] border border-black/10 bg-page px-3 py-2.5">
            <b dir="auto" className="block text-[14px] text-ink-900">{t('previewLine', { name: preview.name, day: t(`day.${day ?? 0}`) })}</b>
            <p className="text-[12.5px] text-ink-600">{t('insertedTo', { packs: preview.inserted.map(packWord).join(', ') })}</p>
            {preview.skipped.length > 0 && (
              <p data-testid="insert-skipped" className="text-[12.5px] text-[#C2410C]">{t('skipped', { packs: preview.skipped.map((s) => packWord(s.pack)).join(', ') })}</p>
            )}
            {taken && mode === 'replace' && <p className="text-[12.5px] font-bold text-[#b91c1c]">{t('replaceDayWarning')}</p>}
            <Button className="min-h-[48px] w-full" disabled={busy} onClick={() => { void apply(); }}>{t('insertApply')}</Button>
          </div>
        ) : (
          <Button className="min-h-[48px] w-full" disabled={busy || !entryId || day == null} onClick={() => { void run(); }}>
            {busy ? t('checking') : t('insertPreview')}
          </Button>
        )}
        <Button className="min-h-[44px] w-full" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
      </div>
    </Sheet>
  );
}

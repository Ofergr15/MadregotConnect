'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Gauge, Pencil } from 'lucide-react';
import { apiHeaders, useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Sheet } from '@/components/ui';
import { formatPace, hasTooManySeconds, parsePaceString } from '@/lib/garmin/pace';
import { ZONE_INTENSITY, zoneCentrePace } from '@/lib/academy/library';
import { Hotspot } from '@/components/tour/Hotspot';
import { HOTSPOTS } from '@/lib/tour/hotspots';

// ═════════════════════════════════════════════════════════════════════════════
// The trainee's pace zones as the coach sees them (Ofer, 2026-10-20, mockups/coach-baseline):
// each zone is a SUGGESTED pace with a ✎ for whoever wants to change it. ✎ opens that one row
// (type a pace, or ± 5 s) with "שמירה" and "↺ חזרה למוצע"; an edited row reads
// "4:05 · נקבע ע״י המאמן (מוצע 4:12)". The trainee never sees this — their tiles just carry
// the number. Stored by /api/academy/zones (an academy_coach_decisions row, kind 'pace').
// ═════════════════════════════════════════════════════════════════════════════

const STEP = 5;

interface ZonesResponse {
  basis: 'test' | 'band' | 'coach' | null;
  basisDate: string | null;
  thresholdSec: number | null;
  zones: Array<{ zone: string; suggested: number | null; set: number | null }>;
  lapsed: { since: string; zones: Record<string, number> } | null;
  /** Only while a pace update is in force: the pace of each zone it moves. `thisWeek` only when `fromWeek` is still ahead: the paces until then. */
  update?: { fromWeek: string | null; zones: Record<string, number>; thisWeek?: Record<string, number> };
}

type T = ReturnType<typeof useTranslations>;
const BASIS_KEYS = ['test', 'coach', 'band'] as const;
const basisLine = (t: T, basis: string | null) => (basis && (BASIS_KEYS as readonly string[]).includes(basis) ? t(`basis_${basis}`) : '');
const zoneLabel = (t: T, zone: string) => (t.has(`zone_${zone}`) ? t(`zone_${zone}`) : zone);

function Pace({ sec, className }: { sec: number; className?: string }) {
  return <bdi dir="ltr" className={cn('tabular-nums', className)}>{formatPace(sec)}</bdi>;
}

/**
 * The rows. `previewThresholdSec`: the baseline being typed, not saved yet — the suggestions
 * follow it live and ✎ waits for the save. Otherwise the saved zones are read from the API.
 */
export function ZoneRows({ athleteId, previewThresholdSec, onSaved }: {
  athleteId: string; previewThresholdSec?: number | null; onSaved?: () => void;
}) {
  const t = useTranslations('zoneRows');
  const preview = previewThresholdSec !== undefined;
  const { data, mutate } = useApi<ZonesResponse>(preview ? null : `/api/academy/zones?athleteId=${encodeURIComponent(athleteId)}`, { shouldRetryOnError: false });
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** The zones the last save left on the pace update: they were sent at the suggested pace. */
  const [follows, setFollows] = useState<string[]>([]);

  const rows = preview
    ? Object.keys(ZONE_INTENSITY).map((zone) => ({ zone, suggested: previewThresholdSec ? zoneCentrePace(previewThresholdSec, zone) : null, set: null as number | null }))
    : data?.zones ?? [];
  if (!preview && !data) return null;
  if (!rows.some((r) => r.suggested)) return null;

  const setOf = () => Object.fromEntries(rows.filter((r) => r.set != null).map((r) => [r.zone, r.set as number]));
  const put = async (zones: Record<string, number>, edited?: string) => {
    setBusy(true); setErr(null);
    try {
      const res = await fetch('/api/academy/zones', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ athleteId, zones }) });
      if (!res.ok) { setErr(t('saveFailed')); return; }
      const { followsUpdate } = (await res.json().catch(() => ({}))) as { followsUpdate?: string[] };
      setFollows((followsUpdate ?? []).filter((z) => z === edited));
      setOpen(null);
      await mutate();
      onSaved?.();
    } catch {
      setErr(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };
  const draftSec = parsePaceString(draft);
  const update = preview ? undefined : data?.update;
  const later = update?.thisWeek && update.fromWeek ? `${Number(update.fromWeek.slice(8, 10))}.${Number(update.fromWeek.slice(5, 7))}` : null;

  return (
    <div className="space-y-1.5">
      {!preview && data?.basis && <p className="px-1 text-[12px] font-bold text-ink-400">{basisLine(t, data.basis)}</p>}
      {!preview && data?.lapsed && (
        <p className="rounded-xl bg-[#FDF0E2] px-3 py-2 text-[12.5px] font-bold leading-snug text-[#8A4308]">
          {t('lapsed')}
        </p>
      )}
      <Hotspot id="zones-edit" title={HOTSPOTS['zones-edit'].title} body={HOTSPOTS['zones-edit'].body} off={!!preview} className="space-y-1.5">
      {rows.map((r) => {
        if (!r.suggested) return null;
        const isOpen = open === r.zone;
        // The pace of this week's runs, and the one an update that starts later will give.
        const updated = r.set == null ? (update?.thisWeek ?? update?.zones)?.[r.zone] : undefined;
        const value = r.set ?? updated ?? r.suggested;
        const next = r.set == null && later ? update?.zones[r.zone] ?? r.suggested : value;
        return (
          <div key={r.zone} className={cn('rounded-xl border-[1.5px] bg-white px-3', isOpen ? 'border-brand-600' : r.set != null ? 'border-[#F59E0B]' : 'border-[#E4E5EC]')}>
            <div className="flex min-h-[52px] items-center gap-2">
              <span className="min-w-0 flex-1 text-[14px]">
                {r.set != null ? (
                  <>
                    <b className="text-ink-900">{zoneLabel(t, r.zone)} · <Pace sec={r.set} /></b>{' '}
                    <small className="text-[12px] font-bold text-[#B45309]">· {t.rich('setByCoach', { pace: () => <Pace sec={r.suggested!} /> })}</small>
                  </>
                ) : updated != null || next !== value ? (
                  <>
                    <b className="text-ink-900">{zoneLabel(t, r.zone)} · <Pace sec={value} /></b>{' '}
                    <small className="text-[12px] font-bold text-ink-500">· {updated != null && t('withUpdate')}{updated != null && next !== value && ', '}{next !== value && t.rich('updateFrom', { date: later!, pace: () => <Pace sec={next} /> })} {t.rich('suggestedWas', { pace: () => <Pace sec={r.suggested!} /> })}</small>
                  </>
                ) : (
                  <>
                    <b className="text-ink-900">{zoneLabel(t, r.zone)}</b>{' '}
                    <span className="text-ink-500">· {t('suggestedPace')} </span><Pace sec={r.suggested} className="font-black text-ink-900" />
                  </>
                )}
              </span>
              <button type="button" aria-label={t('edit', { zone: zoneLabel(t, r.zone) })} disabled={preview}
                onClick={() => { setOpen(isOpen ? null : r.zone); setDraft(formatPace(value)); setErr(null); setFollows([]); }}
                className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full text-[16px]', isOpen ? 'bg-brand-600 text-white' : 'bg-page text-brand-600', preview && 'opacity-40')}>
                <Pencil className="h-4 w-4" aria-hidden />
              </button>
            </div>
            {!isOpen && follows.includes(r.zone) && (
              <p className="pb-2.5 text-[12.5px] leading-snug text-ink-500" role="status">{t.rich('followsUpdate', { pace: () => <Pace sec={r.suggested!} /> })}</p>
            )}
            {isOpen && (
              <div className="border-t border-page pb-3 pt-2.5">
                <div className="flex items-center justify-center gap-3">
                  <button type="button" aria-label={t('slower5')} onClick={() => setDraft(formatPace((draftSec || value) + STEP))}
                    className="grid h-11 w-11 place-items-center rounded-full bg-page text-[20px] font-black text-ink-700">−</button>
                  <input value={draft} onChange={(e) => setDraft(e.target.value)} inputMode="numeric" dir="ltr" aria-label={t('pacePerKm')}
                    className="w-[96px] rounded-xl border-[1.5px] border-brand-600 px-2 py-1.5 text-center text-[22px] font-black tabular-nums text-ink-900 focus:outline-none" />
                  <button type="button" aria-label={t('faster5')} onClick={() => setDraft(formatPace((draftSec || value) - STEP))}
                    className="grid h-11 w-11 place-items-center rounded-full bg-page text-[20px] font-black text-ink-700">+</button>
                </div>
                <p className="mt-1 text-center text-xs text-ink-400">{t.rich('typeOrStep', { pace: () => <Pace sec={r.suggested!} /> })}</p>
                {hasTooManySeconds(draft) && <p className="mt-1 text-center text-[12px] font-bold text-accent-red-ink" role="alert">{t('secondsTooHigh')}</p>}
                {err && <p className="mt-1 text-center text-[12px] font-bold text-accent-red-ink" role="alert">{err}</p>}
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button type="button" disabled={busy || !(draftSec >= 150 && draftSec <= 600)}
                    // The pace it opened on is no edit: set by hand it would stand still when the next pace update comes.
                    onClick={() => (draftSec === value ? setOpen(null) : void put({ ...setOf(), [r.zone]: draftSec }, r.zone))}
                    className="min-h-[44px] rounded-xl bg-brand-600 text-[14.5px] font-extrabold text-white disabled:opacity-50">{t('save')}</button>
                  <button type="button" disabled={busy}
                    onClick={() => { const { [r.zone]: _drop, ...rest } = setOf(); void _drop; void put(rest); }}
                    className="min-h-[44px] rounded-xl bg-page text-[14px] font-extrabold text-ink-700">{t('resetToSuggested')}</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      </Hotspot>
      {preview && <p className="px-1 text-xs text-ink-400">{t('previewHint')}</p>}
    </div>
  );
}

/** The trainee page's "קצבים" row: the zones, editable, in a sheet. Nothing for a non-coach. */
export function ZonesRow({ athleteId }: { athleteId: string }) {
  const t = useTranslations('zoneRows');
  const { data } = useApi<ZonesResponse>(`/api/academy/zones?athleteId=${encodeURIComponent(athleteId)}`, { shouldRetryOnError: false });
  const [open, setOpen] = useState(false);
  if (!data || !Array.isArray(data.zones) || !data.thresholdSec) return null;
  const edited = data.zones.filter((z) => z.set != null).length;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="flex min-h-[52px] w-full items-center gap-3 rounded-card border border-page bg-card px-4 py-2.5 text-start">
        <Gauge className="h-5 w-5 shrink-0 text-brand-600" />
        <span className="min-w-0 flex-1">
          <b className="block text-[14.5px] text-ink-900">{t('title')}</b>
          <small className="block truncate text-[12px] text-ink-400">
            {basisLine(t, data.basis)}{edited ? ` · ${t('editedCount', { n: edited })}` : ''}
          </small>
        </span>
        <Pencil className="h-4 w-4 shrink-0 text-brand-600" aria-hidden />
      </button>
      <Sheet open={open} onOpenChange={setOpen} title={t('title')}>
        <div className="px-4 pb-6" dir="rtl"><ZoneRows athleteId={athleteId} /></div>
      </Sheet>
    </>
  );
}

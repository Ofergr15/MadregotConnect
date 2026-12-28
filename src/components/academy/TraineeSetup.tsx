'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ClipboardList } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { isNoAnswer } from '@/lib/no-answer';
import { cn, israelToday } from '@/lib/utils';
import { PartialNote, Sheet } from '@/components/ui';
import type { Characterization } from '@/lib/academy/characterization';
import { latestEcho } from '@/lib/academy/latest-echo';
import { loadCharacterization, saveCharacterization } from '@/lib/academy/load-characterization';
import { trackFromForm, type AcademyTrack } from '@/lib/academy/online';
import type { SetupTrack } from '@/lib/academy/setup-track';
import { COACHING_TYPES, type SetupMissing } from '@/lib/academy/trainee-setup';
import { CharacterizationForm } from './CharacterizationForm';
import { ZoneRows } from './ZoneRows';
import { formatPace } from '@/lib/garmin/pace';
import {
  BASELINE_DISTANCES, thresholdFromRace, validResult,
  type BaselineDistance, type BaselineSource, type SheetResults,
} from '@/lib/academy/coach-baseline';
import { clockParts, typeClock } from '@/lib/time-entry';
import { levelName } from '@/lib/academy/bands';

// ═════════════════════════════════════════════════════════════════════════════
// "טופס התאמה" — the coach's half of a trainee's details (academy-onboarding/
// who-fills-what.html): the coaching type and the band, which are the coach's calls,
// and the characterization (goal, race, days, km, limitations, the coach's read) that the
// plan composer already reads. The trainee fills only what only they know. On the
// trainee's card, with what is still missing, until it is complete.
// ═════════════════════════════════════════════════════════════════════════════

interface Setup {
  name: string | null;
  coachingType: string | null;
  bandId: string | null;
  bands: Array<{ id: string; name: string; description?: string | null }>;
  candidateId: string | null;
  /** An approved 30-minute test exists: the baseline is not needed (and would lose to it). */
  tested?: boolean;
  baseline?: { date: string; thresholdSec: number; source: BaselineSource | null } | null;
  sheetResults?: SheetResults | null;
  suggestion?: { pick: BaselineDistance; sec: number; outliers: BaselineDistance[] } | null;
  fromTrainee: { medicalHistory: string | null; medicalDetails: string | null };
  missing: SetupMissing[];
  /** The track the staff chose (null = nobody yet). Absent = not said. */
  track?: SetupTrack;
}

/** The banner on the trainee's card; nothing for anybody who is not their coach. */
/**
 * Open this trainee's "טופס התאמה" from anywhere on the week page — the composer's "no paces"
 * refusal points here, because a coach pace basis is the one unblock that needs no test
 * (academy E2E F2/F3, 2026-11-10).
 */
export const OPEN_TRAINEE_SETUP_EVENT = 'mc:open-trainee-setup';
export function openTraineeSetup(athleteId: string) {
  window.dispatchEvent(new CustomEvent(OPEN_TRAINEE_SETUP_EVENT, { detail: { athleteId } }));
}

export function TraineeSetupBanner({ athleteId }: { athleteId: string }) {
  const t = useTranslations('traineeSetup');
  const { data, error, mutate } = useApi<Setup>(`/api/academy/trainee-setup?athleteId=${encodeURIComponent(athleteId)}`, { shouldRetryOnError: false });
  const [open, setOpen] = useState(false);
  // Opened from the coach's push ("אפשר כבר להשלים את טופס ההתאמה"): straight in.
  useEffect(() => {
    if (data && new URLSearchParams(window.location.search).get('setup') === '1') setOpen(true);
  }, [data]);
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<{ athleteId?: string }>).detail?.athleteId === athleteId) setOpen(true); };
    window.addEventListener(OPEN_TRAINEE_SETUP_EVENT, on);
    return () => window.removeEventListener(OPEN_TRAINEE_SETUP_EVENT, on);
  }, [athleteId]);
  // The server could not read it: said, with a retry. A refusal (not their coach) still shows nothing.
  if (!data && ((error as { status?: number } | undefined)?.status ?? 0) >= 500) return <PartialNote onRetry={() => { void mutate(); }} />;
  if (!data || !Array.isArray(data.missing)) return null;
  const left = data.missing.length;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className={cn('flex w-full min-h-[60px] items-center gap-3 rounded-card px-4 py-3 text-start',
          left ? 'border border-[#FFE2A8] bg-[#FFF7E6]' : 'border border-page bg-card')}>
        <ClipboardList className={cn('h-5 w-5 shrink-0', left ? 'text-[#8A5A00]' : 'text-accent-600')} />
        <span className="min-w-0 flex-1">
          <b className={cn('block text-[14.5px]', left ? 'text-[#7A4E00]' : 'text-ink-900')}>
            {left ? t('bannerMissing', { count: left }) : <>{t('bannerDone')} <Check className="inline h-3.5 w-3.5 align-[-2px]" strokeWidth={3} aria-hidden /></>}
          </b>
          <small className={cn('block truncate text-[12px]', left ? 'text-[#8A5A00]' : 'text-ink-400')}>
            {left ? data.missing.map((m) => t(`missing_${m}`)).join(', ') : t('bannerDoneHint')}
          </small>
        </span>
        <span className="shrink-0 text-[13px] font-extrabold text-brand-600">{left ? t('complete') : t('edit')}</span>
      </button>
      <TraineeSetupSheet open={open} onOpenChange={(o) => { setOpen(o); if (!o) void mutate(); }} athleteId={athleteId} setup={data} onSaved={() => void mutate()} />
    </>
  );
}

function TraineeSetupSheet({ open, onOpenChange, athleteId, setup, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; athleteId: string; setup: Setup; onSaved: () => void;
}) {
  const t = useTranslations('traineeSetup');
  const [coachingType, setCoachingType] = useState<string | null>(setup.coachingType);
  const [bandId, setBandId] = useState<string | null>(setup.bandId);
  const [err, setErr] = useState<string | null>(null);
  // The answers with whose they are. Until they were read there is no form: it saves itself, whole, so an empty one over
  // answers that did not load erased them. undefined = being read.
  const [answers, setAnswers] = useState<{ of: string; value: Characterization | null } | 'failed' | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  // Another person, or opened again: what was here before is not shown while the new read runs, not even for one draw.
  const reading = open ? setup.candidateId : null;
  const [readFor, setReadFor] = useState(reading);
  if (readFor !== reading) {
    setReadFor(reading);
    if (reading) setAnswers(undefined);
  }
  const echoes = useRef(latestEcho());
  useEffect(() => { if (open) { setCoachingType(setup.coachingType); setBandId(setup.bandId); setErr(null); } }, [open, setup.coachingType, setup.bandId]);
  useEffect(() => {
    if (!reading) return;
    let live = true;
    void loadCharacterization(reading).then(
      (value) => { if (live) setAnswers({ of: reading, value }); },
      () => { if (live) setAnswers('failed'); },
    );
    return () => { live = false; };
  }, [reading, attempt]);

  /** Stored since the setup was last read. */
  const kept = useRef<{ coachingType?: string | null; bandId?: string | null }>({});
  useEffect(() => { kept.current = {}; }, [setup]);
  const save = async (patch: { coachingType?: string | null; bandId?: string | null }) => {
    setErr(null);
    const res = await fetch('/api/academy/trainee-setup', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ athleteId, ...patch }) }).catch(() => null);
    if (!res?.ok) {
      setErr(t('saveFailed'));
      // The mark goes back to what is stored, unless another one was chosen meanwhile.
      const stored = { ...setup, ...kept.current };
      if (patch.coachingType !== undefined) setCoachingType((now) => (now === patch.coachingType ? stored.coachingType : now));
      if (patch.bandId !== undefined) setBandId((now) => (now === patch.bandId ? stored.bandId : now));
      // No answer: it may be stored after all, so what is stored is read.
      if (!res || isNoAnswer(res.status)) onSaved();
      return;
    }
    kept.current = { ...kept.current, ...patch };
    onSaved();
  };

  const med = setup.fromTrainee;
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('sheetTitle', { name: setup.name || '' })}>
      <div className="space-y-4 px-4 pb-6" dir="rtl">
        {(med.medicalHistory || med.medicalDetails) && (
          <div className="rounded-2xl bg-page px-3.5 py-2.5 text-[13px] leading-relaxed text-ink-700">
            <b className="block text-[12px] text-ink-400">{t('traineeWroteHealth')}</b>
            {[med.medicalHistory, med.medicalDetails].filter(Boolean).join(' · ')}
          </div>
        )}

        <section>
          <p className="mb-2 px-1 text-[15px] font-bold text-ink-900">{t('coachingType')}</p>
          <div className="space-y-1.5">
            {COACHING_TYPES.map((ct, i) => (
              <button key={ct} type="button" aria-pressed={coachingType === ct}
                onClick={() => { setCoachingType(ct); void save({ coachingType: ct }); }}
                className={cn('flex w-full min-h-[48px] items-center gap-3 rounded-xl border-[1.5px] px-3 text-start text-[14px] font-semibold',
                  coachingType === ct ? 'border-brand-600 bg-[#F4F5FF] text-ink-900' : 'border-[#E4E5EC] bg-card text-ink-700')}>
                <span className={cn('h-[18px] w-[18px] shrink-0 rounded-full border-2', coachingType === ct ? 'border-[6px] border-brand-600' : 'border-ink-300')} />
                {t(`coachingType_${i}`)}
              </button>
            ))}
          </div>
          {setup.track && <TrackBeside athleteId={athleteId} track={setup.track} coachingType={coachingType} onSaved={onSaved} />}
        </section>

        <section>
          <p className="mb-2 px-1 text-[15px] font-bold text-ink-900">{t('band')}</p>
          <div className="space-y-1.5">
            {setup.bands.map((b) => (
              <button key={b.id} type="button" aria-pressed={bandId === b.id}
                onClick={() => { setBandId(b.id); void save({ bandId: b.id }); }}
                className={cn('flex w-full min-h-[52px] items-center gap-3 rounded-xl border-[1.5px] px-3 py-1.5 text-start',
                  bandId === b.id ? 'border-brand-600 bg-[#F4F5FF]' : 'border-[#E4E5EC] bg-card')}>
                <span className={cn('h-[18px] w-[18px] shrink-0 rounded-full border-2', bandId === b.id ? 'border-[6px] border-brand-600' : 'border-ink-300')} />
                <span className="min-w-0">
                  <b className="block text-[14px] text-ink-900">{levelName(b.name)}</b>
                  {b.description && <small className="block text-[12px] text-ink-500">{b.description}</small>}
                </span>
              </button>
            ))}
          </div>
        </section>
        {err && <p className="px-1 text-[13px] font-bold text-accent-red-ink" role="alert">{err}</p>}

        <BaselineSection athleteId={athleteId} setup={setup} onSaved={onSaved} />

        <section className="border-t border-page pt-3">
          <p className="mb-1 px-1 text-[15px] font-bold text-ink-900">{t('characterizationTitle')}</p>
          <p className="mb-2 px-1 text-[12px] text-ink-400">{t('characterizationHint')}</p>
          {!setup.candidateId ? (
            <p className="px-1 text-[13px] text-ink-400">{t('noCandidate')}</p>
          ) : answers === 'failed' ? (
            <div role="alert" className="flex items-center justify-between gap-3 px-1">
              <p className="text-[13px] font-bold text-accent-red-ink">{t('answersNotLoaded')}</p>
              <button type="button" onClick={() => { setAnswers(undefined); setAttempt((n) => n + 1); }}
                className="min-h-[44px] shrink-0 px-2 text-[14px] font-extrabold text-brand-600">{t('retry')}</button>
            </div>
          ) : answers?.of !== setup.candidateId ? (
            <p className="px-1 text-[13px] text-ink-400">{t('loading')}</p>
          ) : (
            <CharacterizationForm
              candidateId={setup.candidateId}
              value={answers.value}
              today={israelToday()}
              onSave={async (next) => {
                const ticket = echoes.current.begin();
                const of = setup.candidateId!;
                const { ok, echo, answer } = await saveCharacterization(of, next);
                if (!ok) return false;
                // Only the newest save's echo may replace the answers (lib/academy/latest-echo), and only this person's own.
                if (echo && echoes.current.isLatest(ticket)) {
                  setAnswers((now) => (typeof now === 'object' && now.of === of ? { of, value: echo } : now));
                }
                onSaved();
                return answer;
              }}
            />
          )}
        </section>
      </div>
    </Sheet>
  );
}

/** The track itself, under the form's answer: said to whoever fills the form, chosen only by whoever may (PUT online/track). */
function TrackBeside({ athleteId, track, coachingType, onSaved }: {
  athleteId: string; track: SetupTrack; coachingType: string | null; onSaved: () => void;
}) {
  const t = useTranslations('traineeSetup');
  const [value, setValue] = useState(track.value);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setValue(track.value); }, [track]);
  const asked = trackFromForm(coachingType);
  const choose = async (next: AcademyTrack) => {
    if (busy || next === value) return;
    setBusy(true); setFailed(false); setValue(next);
    const res = await fetch('/api/academy/online/track', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ athleteId, track: next }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) { setFailed(true); setValue(track.value); }
    // No answer: it may be stored after all, so what is stored is read.
    if (!res || res.ok || isNoAnswer(res.status)) onSaved();
  };
  return (
    <div className="mt-3 px-1">
      <p className="text-[13.5px] text-ink-700">{t('track')}: <b>{value ? t(`track_${value}`) : t('trackNone')}</b></p>
      {value && asked && value !== asked && <p className="mt-1 text-[13px] font-bold text-[#8A5A00]">{t('trackDiffers')}</p>}
      {track.canSet && (
        <div className="mt-2 flex gap-2" role="group" aria-label={t('track')}>
          {(['frontal', 'online'] as const).map((k) => (
            <button key={k} type="button" aria-pressed={value === k} disabled={busy} onClick={() => void choose(k)}
              className={cn('min-h-[44px] flex-1 rounded-xl border-[1.5px] px-2 text-[13.5px] font-bold',
                value === k ? 'border-[#FFE2A8] bg-[#FFF7E6] text-[#7A4E00]' : 'border-[#E4E5EC] bg-card text-ink-700')}>
              {t(`track_${k}`)}
            </button>
          ))}
        </div>
      )}
      {failed && <p className="mt-1.5 text-[13px] font-bold text-accent-red-ink" role="alert">{t('saveFailed')}</p>}
    </div>
  );
}

const clockOf = (sec: number) => {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = Math.round(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
};
/** "42:00", "1:32:00", "20" (minutes) → seconds; NaN when it is not a time ("4:75" is not). */
export function parseClock(text: string): number {
  const parts = clockParts(text);
  if (!parts) return NaN;
  if (parts.length === 1) return parts[0] * 60;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

/**
 * "בסיס קצב (במקום טסט)" (Ofer, 2026-10-20, mockups/coach-baseline): a distance and a result
 * — the finish time or the pace, the other fills in — and every zone follows from it, the
 * same as from a test (coach-baseline.ts). Prefilled from the academy file when the trainee
 * came with results, with a warning when they contradict each other. Required until the first
 * approved test, which replaces it.
 */
function BaselineSection({ athleteId, setup, onSaved }: { athleteId: string; setup: Setup; onSaved: () => void }) {
  const t = useTranslations('traineeSetup');
  const distLabel = (d: BaselineDistance) => t(`dist_${d}`);
  const saved = setup.baseline?.source ?? null;
  const sheet = setup.sheetResults ?? null;
  const suggestion = setup.suggestion ?? null;
  const initial: BaselineDistance | 'other' = saved?.distance ?? suggestion?.pick ?? '10k';
  const initialSec = saved?.sec ?? (suggestion ? suggestion.sec : null);
  const [distance, setDistance] = useState<BaselineDistance | 'other'>(initial);
  const [otherKm, setOtherKm] = useState(saved?.distance === 'other' ? String(saved.km) : '');
  const [mode, setMode] = useState<'time' | 'pace'>('time');
  const [text, setText] = useState(initialSec ? clockOf(initialSec) : '');
  const [origin, setOrigin] = useState<BaselineSource['origin']>(saved?.origin ?? (suggestion ? 'sheet' : 'race'));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dirty, setDirty] = useState(!saved);

  if (setup.tested) {
    return (
      <section className="rounded-2xl border-[1.5px] border-page bg-card p-3.5">
        <p className="text-[15px] font-bold text-ink-900">{t('zonesTitle')}</p>
        <p className="mb-2 mt-0.5 text-[12.5px] text-ink-500">{t('zonesFromTest')}</p>
        <ZoneRows athleteId={athleteId} onSaved={onSaved} />
      </section>
    );
  }

  const km = distance === 'other' ? Number(otherKm) : BASELINE_DISTANCES[distance].km;
  const entered = parseClock(text);
  const sec = mode === 'time' ? entered : entered * km;
  const ok = validResult(km, sec);
  const thr = ok ? thresholdFromRace(km, sec) : null;
  const pick = (d: BaselineDistance | 'other') => {
    setDistance(d); setDirty(true);
    const fromSheet = d !== 'other' ? sheet?.[d] : undefined;
    if (fromSheet) { setMode('time'); setText(clockOf(fromSheet)); setOrigin('sheet'); }
  };
  const save = async () => {
    if (!ok) return;
    setBusy(true); setErr(null);
    try {
      const res = await fetch('/api/academy/trainee-setup', {
        method: 'PUT', headers: await apiHeaders(true),
        body: JSON.stringify({ athleteId, baseline: { distance, km, sec: Math.round(sec), origin } }),
      });
      if (!res.ok) { setErr(t('saveFailed')); return; }
      setDirty(false);
      onSaved();
    } catch {
      setErr(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };
  const chip = (on: boolean) => cn('min-h-[40px] shrink-0 whitespace-nowrap rounded-pill px-3 text-[13.5px] font-bold', on ? 'bg-brand-600 text-white' : 'bg-white text-ink-700');

  return (
    <section className="rounded-2xl border-[1.5px] border-brand-600/20 bg-[#F7F8FF] p-3.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[15px] font-bold text-ink-900">{t('baselineTitle')} <span className="font-semibold text-ink-400">{t('baselineInsteadOfTest')}</span></p>
        <span className="shrink-0 rounded-pill bg-white px-2 py-0.5 text-xs font-extrabold text-brand-600">{t('coachDecides')}</span>
      </div>
      <p className="mb-2.5 mt-0.5 text-[12.5px] text-ink-500">{t('baselineHint')}</p>

      {sheet && (
        <div className="mb-2.5 rounded-xl bg-white px-3 py-2 text-[12.5px] text-ink-700">
          <b className="block text-xs text-ink-400">{t('fromAcademyFile')}</b>
          <span className="flex flex-wrap gap-x-3 gap-y-0.5">
            {(Object.keys(BASELINE_DISTANCES) as BaselineDistance[]).filter((d) => sheet[d]).map((d) => (
              <button key={d} type="button" onClick={() => pick(d)} className={cn('min-h-[32px]', d === distance && 'font-extrabold text-brand-600')}>
                {distLabel(d)} <bdi dir="ltr">{clockOf(sheet[d]!)}</bdi>
              </button>
            ))}
          </span>
        </div>
      )}
      {suggestion && suggestion.outliers.length > 0 && (
        <p className="mb-2.5 rounded-xl bg-[#FDF0E2] px-3 py-2 text-[12.5px] font-bold leading-snug text-[#8A4308]">
          {t('outlierWarning', { outliers: suggestion.outliers.map((d) => distLabel(d)).join(', '), pick: distLabel(suggestion.pick) })}
        </p>
      )}

      <div className="-mx-1 mb-2.5 flex gap-1.5 overflow-x-auto px-1 [scrollbar-width:none]">
        {(Object.keys(BASELINE_DISTANCES) as BaselineDistance[]).map((d) => (
          <button key={d} type="button" aria-pressed={distance === d} onClick={() => pick(d)} className={chip(distance === d)}>{distLabel(d)}</button>
        ))}
        <button type="button" aria-pressed={distance === 'other'} onClick={() => pick('other')} className={chip(distance === 'other')}>{t('other')}</button>
      </div>
      {distance === 'other' && (
        <label className="mb-2 flex items-center gap-2 rounded-xl border-[1.5px] border-[#E4E5EC] bg-white px-3 py-2">
          <span className="text-[12.5px] font-bold text-ink-400">{t('km')}</span>
          <input value={otherKm} onChange={(e) => { setOtherKm(e.target.value); setDirty(true); }} inputMode="decimal" dir="ltr" aria-label={t('distanceKmAria')}
            className="min-w-0 flex-1 bg-transparent text-[18px] font-black text-ink-900 focus:outline-none" />
        </label>
      )}
      <div className="grid grid-cols-2 gap-2">
        {(['time', 'pace'] as const).map((m) => {
          const shown = m === mode ? text : ok ? (m === 'time' ? clockOf(sec) : formatPace(sec / km)) : '';
          return (
            <label key={m} className={cn('rounded-xl border-[1.5px] bg-white px-3 py-2', mode === m ? 'border-brand-600' : 'border-[#E4E5EC]')}>
              <span className="block text-xs font-bold text-ink-400">{m === 'time' ? t('finishTime') : t('pacePerKm')}</span>
              <input value={shown} dir="ltr" inputMode="numeric" aria-label={m === 'time' ? t('finishTime') : t('pacePerKm')}
                onFocus={() => { if (mode !== m) { setMode(m); setText(shown); } }}
                onChange={(e) => { setMode(m); setText(typeClock(e.target.value, m === 'time' ? 6 : 4)); setDirty(true); if (origin === 'sheet') setOrigin('race'); }}
                className="w-full bg-transparent text-[20px] font-black tabular-nums text-ink-900 focus:outline-none" />
            </label>
          );
        })}
      </div>
      <p className="mt-1.5 px-0.5 text-xs text-ink-400">{t('fillOne')}</p>
      <div className="mb-2.5 mt-1.5 flex gap-1.5" role="group" aria-label={t('resultOriginAria')}>
        {(['sheet', 'race', 'estimate'] as const).filter((o) => o !== 'sheet' || !!sheet).map((o) => (
          <button key={o} type="button" aria-pressed={origin === o} onClick={() => { setOrigin(o); setDirty(true); }}
            className={cn('min-h-[36px] rounded-pill px-3 text-[12.5px] font-bold', origin === o ? 'bg-brand-600/10 text-brand-600' : 'bg-white text-ink-400')}>
            {t(`origin_${o}`)}
          </button>
        ))}
      </div>

      <p className="mb-1.5 text-[13px] font-bold text-ink-700">{t('suggestedZones')}</p>
      {dirty || !saved
        ? <ZoneRows athleteId={athleteId} previewThresholdSec={thr} />
        : <ZoneRows athleteId={athleteId} onSaved={onSaved} />}
      <p className="mt-2.5 rounded-xl bg-white px-3 py-2 text-[12.5px] leading-snug text-ink-500">{t('coachSetNote')}</p>
      {err && <p className="mt-2 text-[13px] font-bold text-accent-red-ink" role="alert">{err}</p>}
      {(dirty || !saved) && (
        <button type="button" disabled={!ok || busy} onClick={() => void save()}
          className="mt-3 flex min-h-[50px] w-full items-center justify-center rounded-2xl bg-brand-600 text-[15.5px] font-extrabold text-white disabled:opacity-50">
          {busy ? t('saving') : t('saveBaseline', { name: (setup.name || '').split(' ')[0] })}
        </button>
      )}
    </section>
  );
}

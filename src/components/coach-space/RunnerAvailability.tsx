'use client';

// "פצוע / בהפסקה" on the runner card (WEB-GAPS #6, native Coach/RunnerView's ⋯ menu →
// setAvailability): mark the runner injured or paused, or clear it, through the existing
// PUT /api/athletes/[id]/availability. The state now comes from GET /api/coach/roster (staff
// only, cached two minutes), so after a save the card keeps its own answer. Behind
// `web_runner_availability`, and drawn only for callers the route takes from a coach's seat
// (staffMayWrite: staff or the super user, not while viewing as). Hidden before migration 186
// (`availabilityAvailable: false`) and for a runner the roster does not hold.

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { HeartPulse, PauseCircle } from 'lucide-react';
import { useApi } from '@/lib/api';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { cn } from '@/lib/utils';
import { useFeature } from '@/lib/features/use-feature';
import { useViewAsReadOnly } from '@/lib/view-as-person';
import { staffMayWrite, type MeForStaffWrite } from '@/lib/coach-space/staff-write';
import {
  nextAvailability, readAvailability, setByAfterCoachSave, type Availability, type AvailabilitySetBy,
} from '@/lib/coach-space/runner-availability';

interface RosterAnswer {
  meta?: { availabilityAvailable?: boolean };
  runners?: Array<{ id: string; availability?: unknown; availabilitySetBy?: AvailabilitySetBy | null }>;
}

// The toggle that is ON reads as pressed: a brand hairline on card, never a black fill.
const TOGGLE = 'flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border text-[14px] font-semibold text-brand-600 disabled:opacity-60';
const PRESSED = 'border-brand-600 bg-card';
const UNPRESSED = 'border-transparent bg-page';

export function RunnerAvailability({ athleteId }: { athleteId: string }) {
  const t = useTranslations('coachSpaceRunnerAvailability');
  const on = useFeature('web_runner_availability');
  const viewingAs = useViewAsReadOnly();
  const { data: me } = useApi<MeForStaffWrite>(on ? '/api/auth/me' : null);
  const allowed = on && staffMayWrite(me, viewingAs);
  const { data: roster } = useApi<RosterAnswer>(allowed ? '/api/coach/roster' : null);
  const [saved, setSaved] = useState<{ availability: Availability; setBy: AvailabilitySetBy | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  if (!allowed || !roster?.meta?.availabilityAvailable) return null;
  const row = roster.runners?.find((r) => r.id === athleteId);
  const fromRoster = readAvailability(row?.availability);
  if (!row || !fromRoster) return null;
  const current = saved?.availability ?? fromRoster;
  const setBy = saved ? saved.setBy : row.availabilitySetBy ?? null;

  const save = async (toggle: 'injured' | 'paused') => {
    const next = nextAvailability(current, toggle);
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(`/api/athletes/${encodeURIComponent(athleteId)}/availability`, {
        method: 'PUT', headers: await bearerHeaders(), body: JSON.stringify({ availability: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setSaved({ availability: next, setBy: setByAfterCoachSave(next) });
      setNote({ tone: 'ok', text: t('saved') });
    } catch {
      setNote({ tone: 'bad', text: t('failed') });
    } finally {
      setBusy(false);
    }
  };

  const status = current === 'injured' ? t('injured') : current === 'paused' ? t('paused') : t('active');
  const who = current === 'active' ? null : setBy === 'self' ? t('bySelf') : setBy === 'coach' ? t('byStaff') : null;

  return (
    <div className="mt-3 rounded-2xl bg-card p-3.5">
      <div className="flex items-baseline justify-between gap-2">
        <b className="text-[14px] font-extrabold text-ink-900">{t('title')}</b>
        {/* A status, not a failure: ink + the state's icon, so it never reads like the red error line. */}
        <span className={cn('inline-flex items-center gap-1 text-[13.5px]', current === 'active' ? 'text-ink-500' : 'font-semibold text-ink-700')} data-testid="availability-status">
          {current === 'injured' && <HeartPulse className="h-3.5 w-3.5 shrink-0 self-center" aria-hidden />}
          {current === 'paused' && <PauseCircle className="h-3.5 w-3.5 shrink-0 self-center" aria-hidden />}
          {status}{who ? ` · ${who}` : ''}
        </span>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button type="button" disabled={busy} onClick={() => save('injured')} aria-pressed={current === 'injured'}
          className={cn(TOGGLE, current === 'injured' ? PRESSED : UNPRESSED)}>
          <HeartPulse className="h-4 w-4" />{current === 'injured' ? t('clearInjured') : t('markInjured')}
        </button>
        <button type="button" disabled={busy} onClick={() => save('paused')} aria-pressed={current === 'paused'}
          className={cn(TOGGLE, current === 'paused' ? PRESSED : UNPRESSED)}>
          <PauseCircle className="h-4 w-4" />{current === 'paused' ? t('clearPaused') : t('markPaused')}
        </button>
      </div>
      {note && (
        <p role={note.tone === 'bad' ? 'alert' : 'status'} className={cn('mt-1.5 text-[12.5px] font-semibold', note.tone === 'bad' ? 'text-accent-red' : 'text-[#1A7F37]')}>
          {note.text}
        </p>
      )}
    </div>
  );
}

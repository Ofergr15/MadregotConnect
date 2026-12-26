'use client';

// "הודעת איחור" on today's session box in the coach's day-session list (WEB-GAPS #5, native
// CoachLate/CoachLateSection + CoachLateSheet): pick how late (5–30, 10 by default), see the
// new start, an optional note, confirm, and POST /api/day-session/late — the route pushes
// `day_session_late` to that day's "coming" RSVPs. Once sent: the delay, how many got it,
// "הגעתי" (DELETE, no push) and "עדכון הזמן" (a second POST replaces the first).
// Behind `coach_late`, drawn only for callers that route takes (staffMayWrite: staff or the
// super user, not while viewing as).

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Clock } from 'lucide-react';
import { useApi } from '@/lib/api';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { cn } from '@/lib/utils';
import { useFeature } from '@/lib/features/use-feature';
import { useViewAsReadOnly } from '@/lib/view-as-person';
import { staffMayWrite, type MeForStaffWrite } from '@/lib/coach-space/staff-write';
import { LATE_NOTE_MAX, type DaySession } from '@/lib/day-session/model';
import { LATE_CHIPS, LATE_DEFAULT, lateBody, lateStartsAt } from '@/lib/day-session/late-view';

const T = ({ children }: { children: React.ReactNode }) => <bdi dir="ltr">{children}</bdi>;

type Step = 'idle' | 'pick' | 'confirm';

export function CoachLateControl({ session, onChange }: { session: Pick<DaySession, 'date' | 'startTime' | 'late'>; onChange: () => void }) {
  const t = useTranslations('coachLate');
  const on = useFeature('coach_late');
  const viewingAs = useViewAsReadOnly();
  const { data: me } = useApi<MeForStaffWrite>(on ? '/api/auth/me' : null);
  const [step, setStep] = useState<Step>('idle');
  const [minutes, setMinutes] = useState<number>(LATE_DEFAULT);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<number | null>(null);

  if (!on || !staffMayWrite(me, viewingAs) || !session.startTime) return null;
  const original = session.startTime.slice(0, 5);
  const late = session.late;
  const startsAt = lateStartsAt(original, minutes) ?? original;
  const b = (chunks: React.ReactNode) => <T>{chunks}</T>;

  const openPicker = () => {
    setMinutes(late && (LATE_CHIPS as readonly number[]).includes(late.minutes) ? late.minutes : LATE_DEFAULT);
    setNote(late?.note ?? '');
    setError(null);
    setStep('pick');
  };

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/day-session/late', {
        method: 'POST', headers: await bearerHeaders(), body: JSON.stringify(lateBody(session.date, minutes, note)),
      });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json().catch(() => ({}))) as { recipients?: number };
      setRecipients(typeof body.recipients === 'number' ? body.recipients : null);
      setStep('idle');
      onChange();
    } catch {
      setError(t('failed'));
      setStep('pick');
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/day-session/late?date=${encodeURIComponent(session.date)}`, { method: 'DELETE', headers: await bearerHeaders() });
      if (!res.ok) throw new Error(String(res.status));
      setRecipients(null);
      onChange();
    } catch {
      setError(t('failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-t border-[#EFEFF4] px-3.5 py-3" data-testid="coach-late">
      {step === 'idle' && !late && (
        <button type="button" onClick={openPicker}
          className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-page text-[15px] font-extrabold text-brand-600">
          <Clock className="h-4 w-4" />{t('open')}
        </button>
      )}

      {step === 'idle' && late && (
        <>
          <p className="text-[14px] font-bold text-[#92400E]" role="status">
            {t.rich('sent', { b, minutes: late.minutes, time: lateStartsAt(original, late.minutes) ?? original })}
            {recipients !== null && <> · {t.rich('recipients', { b, n: recipients })}</>}
          </p>
          {late.note && <p className="mt-0.5 text-[13px] text-ink-500" dir="auto">{late.note}</p>}
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button type="button" disabled={busy} onClick={clear}
              className="min-h-[44px] rounded-xl bg-brand-600 text-[14px] font-bold text-white disabled:opacity-60">{t('arrived')}</button>
            <button type="button" disabled={busy} onClick={openPicker}
              className="min-h-[44px] rounded-xl bg-page text-[14px] font-semibold text-ink-900 disabled:opacity-60">{t('update')}</button>
          </div>
        </>
      )}

      {step === 'pick' && (
        <>
          <p className="text-[15px] font-extrabold text-ink-900">{t('howLate')}</p>
          <div className="mt-2 grid grid-cols-5 gap-1.5" role="radiogroup" aria-label={t('howLate')}>
            {LATE_CHIPS.map((m) => (
              <button key={m} type="button" role="radio" aria-checked={minutes === m} aria-label={t('chipLabel', { n: m })} onClick={() => setMinutes(m)}
                className={cn('min-h-[44px] rounded-xl text-[15px] font-bold', minutes === m ? 'border border-brand-600 bg-brand-600 text-white' : 'border border-ink-300 bg-card text-ink-900')}>
                {t.rich('chip', { b, n: m })}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[13.5px] text-ink-700">{t.rich('preview', { b, from: original, to: startsAt })}</p>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={LATE_NOTE_MAX} dir="auto"
            aria-label={t('noteLabel')} placeholder={t('notePlaceholder')}
            className="mt-2 min-h-[44px] w-full rounded-xl border border-[#E5E5EA] bg-white px-3 text-[14px] text-ink-900" />
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setStep('idle')}
              className="min-h-[44px] rounded-xl bg-page text-[14px] font-semibold text-ink-700">{t('cancel')}</button>
            <button type="button" onClick={() => setStep('confirm')}
              className="min-h-[44px] rounded-xl bg-brand-600 text-[14px] font-bold text-white">{t('next')}</button>
          </div>
        </>
      )}

      {step === 'confirm' && (
        <>
          <p className="text-[14.5px] font-bold text-ink-900">{t.rich('confirm', { b, time: startsAt })}</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button type="button" disabled={busy} onClick={() => setStep('pick')}
              className="min-h-[44px] rounded-xl bg-page text-[14px] font-semibold text-ink-700 disabled:opacity-60">{t('back')}</button>
            <button type="button" disabled={busy} onClick={send}
              className="min-h-[44px] rounded-xl bg-brand-600 text-[14px] font-bold text-white disabled:opacity-60">{busy ? t('sending') : t('send')}</button>
          </div>
        </>
      )}

      {error && <p role="alert" className="mt-1.5 text-[12.5px] font-semibold text-accent-red">{error}</p>}
    </div>
  );
}

'use client';

// The review form (lib/session-review): a runner who took part in a Tuesday / Friday quality session or long run
// reviews it, or on Saturday reviews the plan week. Opened from its push (`?kind=week&date=`), or bare
// for the newest open review.

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { WidePage } from '@/components/WidePage';
import { Button, Switch } from '@/components/ui';
import { apiHeaders, useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useViewAsReadOnly } from '@/lib/view-as-person';
import {
  ANONYMOUS_MIN, COMMENT_MAX, rpeForAnonymous, RPE_VALUES, TEXT_ANSWER_MAX, type ExtraAnswers, type ReviewKind, type ReviewQuestion,
} from '@/lib/session-review/model';

interface ReviewData {
  kind: ReviewKind;
  target: { date: string; endDate: string | null; workout: string | null } | null;
  eligible: boolean;
  open: boolean;
  questions: ReviewQuestion[];
  /** The RPE the runner gave on their watch, the starting answer; null when there is none. */
  garminRpe: number | null;
  review: { rpe: number; comment: string | null; answers: ExtraAnswers; anonymous: boolean; at: string } | null;
}

const card = 'rounded-[20px] bg-card p-4 shadow-sm';

function ReviewForm() {
  const t = useTranslations('sessionReview');
  const readOnly = useViewAsReadOnly();
  const params = useSearchParams();
  const kind: ReviewKind = params.get('kind') === 'week' ? 'week' : 'session';
  const date = params.get('date');
  const qs = new URLSearchParams({ ...(kind === 'week' ? { kind } : {}), ...(date ? { date } : {}) }).toString();
  const { data, error, isLoading, mutate } = useApi<ReviewData>(`/api/session-review${qs ? `?${qs}` : ''}`);

  const [rpe, setRpe] = useState<number | null>(null);
  /** The answer still is the watch's own RPE (prefilled and not changed). */
  const [fromWatch, setFromWatch] = useState(false);
  const [comment, setComment] = useState('');
  const [answers, setAnswers] = useState<ExtraAnswers>({});
  const [anonymous, setAnonymous] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState<false | 'named' | 'other'>(false);
  // Read by the prefill below without re-running it: an anonymous answer never takes the watch's RPE.
  const anonymousRef = useRef(false);
  anonymousRef.current = anonymous;

  useEffect(() => {
    // No answer yet: start from what the runner told their watch; they can change it (Ori 17.12).
    if (!data?.review) {
      if (data?.garminRpe != null && !anonymousRef.current) { setRpe(data.garminRpe); setFromWatch(true); }
      return;
    }
    setRpe(data.review.rpe);
    setFromWatch(false);
    setComment(data.review.comment || '');
    setAnswers(data.review.answers || {});
    setAnonymous(data.review.anonymous);
  }, [data?.review, data?.garminRpe]);

  if (isLoading) return <div className="flex justify-center py-20"><Loader2 className="h-8 w-8 animate-spin text-brand-600" /></div>;
  const status = (error as { status?: number } | undefined)?.status;
  if (error) return <Message text={status === 404 ? t('notAvailable') : t('loadFailed')} />;
  if (!data?.target) return <Message text={kind === 'week' ? t('noWeek') : t('noSession')} />;
  if (!data.eligible) return <Message text={kind === 'week' ? t('notWeekRunner') : t('notParticipant')} />;
  if (saved) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-20">
        <CheckCircle2 className="h-12 w-12 text-accent-600" />
        <p className="text-xl font-black text-ink-900">{t('thanks')}</p>
        <p className="text-sm text-ink-500">{anonymous ? t('sentAnonymous') : t('sentNamed')}</p>
      </div>
    );
  }

  const target = data.target;
  const isWeek = data.kind === 'week';
  const closed = !data.open;
  const disabled = closed || readOnly || saving;
  const chooseAnonymous = (on: boolean) => {
    setAnonymous(on);
    const next = rpeForAnonymous(on, { rpe, fromWatch }, data.review ? null : data.garminRpe);
    setRpe(next.rpe);
    setFromWatch(next.fromWatch);
  };
  // Saved with a name: staff have read it as theirs, so it stays named (the server refuses the change).
  const lockedNamed = !!data.review && !data.review.anonymous;
  const ready = rpe != null;
  const submit = async () => {
    if (!ready || disabled) return;
    setSaving(true);
    setFailed(false);
    try {
      const res = await fetch('/api/session-review', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({
          kind: data.kind, date: target.date, rpe, comment, anonymous,
          // Only for the questions on the form now: one taken down since would be refused.
          answers: Object.fromEntries(Object.entries(answers).filter(([id]) => data.questions.some((q) => q.id === id))),
        }),
      });
      if (!res.ok) {
        const reason = res.status === 409 ? ((await res.json().catch(() => null)) as { reason?: string } | null)?.reason : undefined;
        if (reason === 'named_already') { setAnonymous(false); setFailed('named'); void mutate(); return; }
        throw new Error(`save failed: ${res.status}`);
      }
      await mutate();
      setSaved(true);
    } catch {
      setFailed('other');
      // The questions may have changed while the form was open.
      void mutate();
    } finally {
      setSaving(false);
    }
  };

  return (
    <WidePage className="mx-auto max-w-md space-y-2.5 px-4 pb-6 pt-4" wide="md:max-w-3xl">
      <h1 className="text-xl font-black text-ink-900">{isWeek ? t('weekTitle') : t('title')}</h1>
      <div className={cn(card, 'py-3')}>
        <p className="text-[15px] font-bold text-ink-900" dir="auto">{isWeek ? t('trainingWeek') : target.workout || t('qualitySession')}</p>
        <p className="text-xs text-ink-500"><bdi dir="ltr">{target.endDate ? `${target.date} – ${target.endDate}` : target.date}</bdi></p>
      </div>

      <div className={card}>
        <p className="text-sm font-extrabold text-ink-500">{isWeek ? t('rpeWeekQuestion') : t('rpeQuestion')}</p>
        <div className="mt-2.5 grid grid-cols-5 gap-2">
          {RPE_VALUES.map((n) => (
            <button key={n} type="button" disabled={disabled} onClick={() => { setRpe(n); setFromWatch(false); }} aria-pressed={rpe === n}
              aria-label={`${n} · ${t(`rpe${n}`)}`}
              className={cn('h-12 rounded-xl text-lg font-black', rpe === n ? 'bg-brand-600 text-white' : 'bg-page text-ink-700')}>
              {n}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-center text-sm font-bold text-ink-900">{rpe != null ? t(`rpe${rpe}`) : t('rpeHint')}</p>
        {fromWatch && <p className="mt-0.5 text-center text-xs text-ink-500">{isWeek ? t('rpeFromWatchWeek') : t('rpeFromWatch')}</p>}
        {anonymous && rpe == null && data.garminRpe != null && <p className="mt-0.5 text-center text-xs text-ink-500">{t('rpeAnonymousPick')}</p>}
      </div>


      <div className={card}>
        <label htmlFor="session-review-comment" className="text-sm font-extrabold text-ink-500">{t('commentQuestion')}</label>
        <textarea id="session-review-comment" value={comment} disabled={disabled} maxLength={COMMENT_MAX} rows={3}
          onChange={(e) => setComment(e.target.value)} placeholder={t('commentPlaceholder')} dir="auto"
          className="mt-2 w-full rounded-xl bg-page p-3 text-[15px] text-ink-900 placeholder:text-ink-400" />
      </div>

      {data.questions.map((q) => (
        <div key={q.id} className={card}>
          <p className="text-sm font-extrabold text-ink-500" dir="auto">{q.question}</p>
          {q.options ? (
            <div className="mt-2.5 grid gap-2">
              {q.options.map((o, i) => (
                <button key={i} type="button" disabled={disabled} aria-pressed={answers[q.id] === i}
                  onClick={() => setAnswers((a) => ({ ...a, [q.id]: i }))} dir="auto"
                  className={cn('min-h-[44px] rounded-xl px-3 text-start text-sm font-bold', answers[q.id] === i ? 'bg-brand-600 text-white' : 'bg-page text-ink-700')}>
                  {o}
                </button>
              ))}
            </div>
          ) : (
            <textarea value={typeof answers[q.id] === 'string' ? (answers[q.id] as string) : ''} disabled={disabled} maxLength={TEXT_ANSWER_MAX} rows={2}
              aria-label={q.question} dir="auto"
              onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
              className="mt-2 w-full rounded-xl bg-page p-3 text-[15px] text-ink-900" />
          )}
        </div>
      ))}

      <div className={cn(card, 'flex items-center justify-between gap-3')}>
        <div>
          <p className="text-sm font-extrabold text-ink-900">{t('anonymous')}</p>
          <p className="text-xs text-ink-500">{lockedNamed ? t('anonymousLocked') : t('anonymousHint', { min: ANONYMOUS_MIN })}</p>
        </div>
        <Switch checked={anonymous} onChange={chooseAnonymous} disabled={disabled || lockedNamed} ariaLabel={t('anonymous')} />
      </div>

      {closed && <p className="text-center text-sm font-bold text-ink-500">{t('closed')}</p>}
      {/* Once the named answer has loaded, the switch's own line says it; no second red one. */}
      {failed && !(failed === 'named' && lockedNamed) && <p className="text-center text-sm font-bold text-accent-red">{failed === 'named' ? t('anonymousLocked') : t('saveFailed')}</p>}
      <Button className="w-full" size="lg" disabled={disabled || !ready} onClick={submit}>
        {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : data.review ? t('update') : t('send')}
      </Button>
    </WidePage>
  );
}

function Message({ text }: { text: string }) {
  return <p className="px-6 py-20 text-center text-base font-bold text-ink-500">{text}</p>;
}

export default function SessionReviewPage() {
  return (
    <Suspense fallback={null}>
      <ReviewForm />
    </Suspense>
  );
}

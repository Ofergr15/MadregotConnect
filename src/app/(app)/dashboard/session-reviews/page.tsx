'use client';

// Staff: what the runners said about the Tuesday / Friday quality sessions and long runs and about each plan week
// (lib/session-review). GET /api/session-review/summary — the last four weeks, newest first.
// Admins also add their own questions to the reviews here (/api/session-review/questions).

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ClipboardList, Loader2, Trash2 } from 'lucide-react';
import { Button, SkeletonList } from '@/components/ui';
import { apiHeaders, useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useViewAsReadOnly } from '@/lib/view-as-person';
import { ANONYMOUS_MIN, MAX_OPTIONS, QUESTION_MAX, type ReviewKind, type ReviewQuestion, type ReviewSummary } from '@/lib/session-review/model';

const card = 'rounded-[20px] bg-card p-4 shadow-sm';

export default function SessionReviewsPage() {
  const t = useTranslations('sessionReview');
  const [tab, setTab] = useState<ReviewKind>('session');
  const { data, error, isLoading } = useApi<{ sessions: ReviewSummary[]; weeks: ReviewSummary[] }>('/api/session-review/summary');
  const status = (error as { status?: number } | undefined)?.status;
  const list = tab === 'week' ? data?.weeks : data?.sessions;

  return (
    <div className="mx-auto max-w-2xl px-4 pb-10 pt-4">
      <h1 className="flex items-center gap-2 text-2xl font-black text-ink-900"><ClipboardList className="h-6 w-6 text-brand-600" /> {t('staffTitle')}</h1>
      <p className="mt-0.5 text-[13px] font-semibold text-ink-400">{t('staffSubtitle')}</p>
      <p className="mt-0.5 text-[13px] font-semibold text-ink-400">{t('anonymousRule', { min: ANONYMOUS_MIN })}</p>
      <div className="mt-3 grid grid-cols-2 gap-2" role="tablist">
        {(['session', 'week'] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={cn('min-h-[44px] rounded-xl text-sm font-extrabold', tab === k ? 'bg-brand-600 text-white' : 'bg-card text-ink-700')}>
            {k === 'week' ? t('tabWeeks') : t('tabSessions')}
          </button>
        ))}
      </div>
      {isLoading && <SkeletonList count={3} className="mt-4" />}
      {error && <p className="mt-6 text-center font-bold text-ink-500">{status === 404 ? t('notAvailable') : status === 403 ? t('staffOnly') : t('loadFailed')}</p>}
      {list && !list.length && <p className="mt-6 text-center font-bold text-ink-500">{t('staffEmpty')}</p>}
      <div className="mt-4 space-y-3">
        {list?.map((s) => <SummaryCard key={`${s.kind}-${s.date}`} s={s} />)}
      </div>
      {!error && <QuestionsManager />}
    </div>
  );
}

function SummaryCard({ s }: { s: ReviewSummary }) {
  const t = useTranslations('sessionReview');
  return (
    <section className={card}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-[16px] font-black text-ink-900" dir="auto">{s.kind === 'week' ? t('trainingWeek') : s.workout || t('qualitySession')}</h2>
        <bdi dir="ltr" className="text-xs font-bold text-ink-400">{s.endDate ? `${s.date} – ${s.endDate}` : s.date}</bdi>
      </div>
      <p className="mt-1 text-sm text-ink-500">
        {t('answered', { answered: s.answered, participants: s.participants ?? '?' })}
        {s.averageRpe != null && <> · <span className="font-black text-ink-900">RPE <bdi dir="ltr">{s.averageRpe}</bdi></span></>}
      </p>
      {s.questions.map((q) => (
        <div key={q.id} className="mt-2 rounded-xl bg-page p-2.5 text-sm">
          <p className="font-extrabold text-ink-900" dir="auto">{q.question}</p>
          {q.counts && q.options
            ? <p className="mt-0.5 text-ink-500" dir="auto">{q.options.map((o, i) => `${o} ${q.counts![i]}`).join(' · ')}</p>
            : q.texts.map((x, i) => <p key={i} className="mt-0.5 whitespace-pre-wrap text-ink-700" dir="auto">{x}</p>)}
        </div>
      ))}
      {s.reviews.length > 0 && (
        <ul className="mt-3 space-y-2 border-t border-ink-900/10 pt-3">
          {s.reviews.map((r, i) => (
            <li key={`${s.date}-${i}`} className="text-sm">
              <span className="font-extrabold text-ink-900">{r.athleteId == null ? t('anonymousName') : (r.name || t('unnamedMember'))}</span>
              <span className="text-ink-500"> · RPE <bdi dir="ltr">{r.rpe}</bdi></span>
              {r.comment && <p className="mt-0.5 whitespace-pre-wrap text-ink-900" dir="auto">{r.comment}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function QuestionsManager() {
  const t = useTranslations('sessionReview');
  const readOnly = useViewAsReadOnly();
  const { data, mutate } = useApi<{ questions: ReviewQuestion[]; mayWrite: boolean }>('/api/session-review/questions');
  const [kind, setKind] = useState<ReviewKind>('session');
  const [question, setQuestion] = useState('');
  const [optionsText, setOptionsText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (!data) return null;

  const write = data.mayWrite && !readOnly;
  const options = optionsText.split('\n').map((o) => o.trim()).filter(Boolean);
  const add = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const res = await fetch('/api/session-review/questions', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({ kind, question, ...(options.length ? { options } : {}) }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.reason === 'too_many' ? t('tooManyQuestions') : t('saveFailed'));
      }
      setQuestion('');
      setOptionsText('');
      await mutate();
    } catch (e) {
      setFailed(e instanceof Error ? e.message : t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/session-review/questions?id=${encodeURIComponent(id)}`, { method: 'DELETE', headers: await apiHeaders() });
      if (!res.ok) setFailed(t('saveFailed'));
      await mutate();
    } catch {
      setFailed(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={cn(card, 'mt-6')}>
      <h2 className="text-[16px] font-black text-ink-900">{t('questionsTitle')}</h2>
      <p className="mt-0.5 text-xs text-ink-500">{t('questionsHint')}</p>
      {data.questions.length === 0 && <p className="mt-2 text-sm text-ink-500">{t('questionsEmpty')}</p>}
      <ul className="mt-2 space-y-2">
        {data.questions.map((q) => (
          <li key={q.id} className="flex items-start justify-between gap-2 rounded-xl bg-page p-2.5 text-sm">
            <div>
              <p className="font-extrabold text-ink-900" dir="auto">{q.question}</p>
              <p className="text-xs text-ink-500">
                {q.kind === 'week' ? t('tabWeeks') : t('tabSessions')} · {q.options ? q.options.join(' / ') : t('freeText')}
              </p>
            </div>
            {write && (
              <button type="button" disabled={busy} onClick={() => remove(q.id)} aria-label={t('removeQuestion')}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-500">
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {write && (
        <div className="mt-3 space-y-2 border-t border-ink-900/10 pt-3">
          <div className="grid grid-cols-2 gap-2">
            {(['session', 'week'] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
                className={cn('min-h-[44px] rounded-xl text-sm font-extrabold', kind === k ? 'bg-brand-600 text-white' : 'bg-page text-ink-700')}>
                {k === 'week' ? t('tabWeeks') : t('tabSessions')}
              </button>
            ))}
          </div>
          <input value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={QUESTION_MAX} dir="auto"
            placeholder={t('questionPlaceholder')} aria-label={t('questionPlaceholder')}
            className="min-h-[44px] w-full rounded-xl bg-page px-3 text-[15px] text-ink-900 placeholder:text-ink-400" />
          <textarea value={optionsText} onChange={(e) => setOptionsText(e.target.value)} rows={3} dir="auto"
            placeholder={t('optionsPlaceholder', { max: MAX_OPTIONS })} aria-label={t('optionsPlaceholder', { max: MAX_OPTIONS })}
            className="w-full rounded-xl bg-page p-3 text-[15px] text-ink-900 placeholder:text-ink-400" />
          {failed && <p className="text-sm font-bold text-accent-red">{failed}</p>}
          <Button className="w-full" disabled={busy || !question.trim() || options.length === 1 || options.length > MAX_OPTIONS} onClick={add}>
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : t('addQuestion')}
          </Button>
        </div>
      )}
    </section>
  );
}

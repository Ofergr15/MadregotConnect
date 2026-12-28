'use client';

import { useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { CheckCircle2, HelpCircle, Loader2 } from 'lucide-react';
import { Card, EmptyState, LoadError, LoadingBlock } from '@/components/ui';
import { cn } from '@/lib/utils';
import { apiHeaders } from '@/lib/api';
import { answerSurvey, lostAnswer, mineOf, type MyAnswers } from '@/lib/survey-answer';

interface Survey {
  id: string;
  question_he: string;
  question_en: string | null;
  options_he: string[];
  options_en: string[] | null;
  closes_at: string | null;
  multi_answer?: boolean;
}

/** Who picked each option — the super user's only until rollout (#91). */
interface SurveyResult {
  optionIndex: number;
  people: Array<{ id: string; name: string }>;
}

export default function SurveyPage() {
  const t = useTranslations('surveys');
  const locale = useLocale();
  const params = useParams();
  const surveyId = params.id as string;

  const [athleteId, setAthleteId] = useState('');
  const [loading, setLoading] = useState(true);
  const [survey, setSurvey] = useState<Survey | null>(null);
  // Every answer of mine: one, or several on a poll with more than one answer (161).
  const [mine, setMine] = useState<number[]>([]);
  const [results, setResults] = useState<SurveyResult[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const id = localStorage.getItem('athlete_id') || '';
    setAthleteId(id);
    apiHeaders()
      .then(h => fetch(`/api/surveys/${surveyId}${id ? `?athleteId=${id}` : ''}`, { headers: h }))
      .then((r) => {
        if (r.ok) return r.json();
        // "Not found" is an answer (or a survey that is not for them); anything else was not read.
        if (r.status === 404 || r.status === 403 || r.status === 400) { setNotFound(true); return null; }
        throw new Error(String(r.status));
      })
      .then((d) => { if (!d) return; setSurvey(d.survey); setMine(d.myResponses ?? (d.myResponse != null ? [d.myResponse] : [])); setResults(d.results ?? null); })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [surveyId, attempt]);

  // Refetched after an answer rather than patched in by hand, so the lists are
  // the server's and a changed answer moves the name instead of copying it.
  const refresh = async () => {
    try {
      const r = await fetch(`/api/surveys/${surveyId}?athleteId=${athleteId}`, { headers: await apiHeaders() });
      if (!r.ok) return;
      const d = await r.json();
      setMine(d.myResponses ?? (d.myResponse != null ? [d.myResponse] : []));
      setResults(d.results ?? null);
    } catch {
      // The answer is saved either way; the lists catch up on the next open.
    }
  };

  const unsure = useRef(false);
  const answer = async (optionIndex: number) => {
    if (!athleteId || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const end = await answerSurvey<MyAnswers & { results?: SurveyResult[] | null }>({ surveyId, athleteId, option: optionIndex, shown: mine, unsure });
      if (end.state === 'moved') { setMine(mineOf(end.now)); setResults(end.now.results ?? null); if (lostAnswer(end.now, mine, optionIndex)) setError(t('submitError')); return; }
      if (end.state === 'failed') throw new Error(end.message || t('submitError'));
      setMine((m) => (survey?.multi_answer ? (m.includes(optionIndex) ? m.filter((x) => x !== optionIndex) : [...m, optionIndex]) : [optionIndex]));
      void refresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('submitError'));
    } finally {
      setSubmitting(false);
    }
  };

  const closed = !!(survey?.closes_at && new Date(survey.closes_at) < new Date());
  // Who chose what shows once you have answered, or once it closed — not before, so
  // the first answers don't steer the rest (mockup polls-proposal, 10-20).
  const showResults = mine.length > 0 || closed;
  const question = locale === 'en' && survey?.question_en ? survey.question_en : survey?.question_he;
  const options = locale === 'en' && survey?.options_en?.length ? survey.options_en : survey?.options_he;

  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center px-4">
        <LoadingBlock />
      </div>
    );
  }

  if (failed) return <LoadError onRetry={() => { setFailed(false); setLoading(true); setAttempt((n) => n + 1); }} />;

  if (notFound || !survey) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center px-4">
        <EmptyState icon={HelpCircle} title={t('notFound')} />
      </div>
    );
  }

  return (
    <div className="min-h-[60vh] flex items-center justify-center px-4 py-8">
      <Card className="max-w-md w-full">
        <p className="text-xs font-bold text-brand-600 uppercase tracking-wider mb-2">{t('title')}</p>
        <h1 className="text-lg font-bold text-ink-700 mb-5" dir="auto">{question}</h1>

        {closed && !results ? (
          <EmptyState icon={HelpCircle} title={t('closed')} />
        ) : (
          <div className="space-y-2">
            {(options || []).map((opt, i) => {
              const picked = mine.includes(i);
              const people = showResults ? results?.[i]?.people : undefined;
              return (
                <div key={i}>
                <button
                  onClick={() => answer(i)}
                  disabled={submitting || closed}
                  dir="auto"
                  className={cn(
                    'w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-start min-h-[48px] transition-colors disabled:opacity-60',
                    picked
                      // ink-900, not white: the fill is a 15% tint, so white text on
                      // it measured 1.32:1 and the answer you picked was the one
                      // you couldn't read.
                      ? 'bg-brand-600/15 border-brand-600 text-ink-900 font-semibold'
                      : 'bg-card/60 border-page text-ink-700 hover:border-ink-300',
                  )}
                >
                  <span>{opt}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    {people && <span className="text-sm font-bold tabular-nums text-ink-500">{people.length}</span>}
                    {picked && <CheckCircle2 className="h-5 w-5 text-brand-600" />}
                  </span>
                </button>
                {people && people.some((p) => p.name) && (
                  <div className="flex flex-wrap gap-1.5 px-1 pt-2 pb-1" aria-label={t('whoPicked', { option: opt })}>
                    {people.filter((p) => p.name).map(p => (
                      <span key={p.id} dir="auto" className="rounded-full bg-page px-2.5 py-1 text-xs font-semibold text-ink-600">
                        {p.name}
                      </span>
                    ))}
                  </div>
                )}
                </div>
              );
            })}
          </div>
        )}

        {submitting && (
          <div className="flex items-center justify-center gap-2 mt-4 text-sm text-ink-400">
            <Loader2 className="h-4 w-4 animate-spin" /> {t('submitting')}
          </div>
        )}
        {error && <p className="text-sm text-accent-red mt-4 text-center">{error}</p>}
        {survey.multi_answer && !closed && <p className="mt-3 text-center text-xs text-ink-400">{t('multiHint')}</p>}
        {mine.length > 0 && !submitting && !closed && (
          <p className="text-xs text-ink-400 mt-4 text-center">{t('changeAnswerHint')}</p>
        )}
      </Card>
    </div>
  );
}

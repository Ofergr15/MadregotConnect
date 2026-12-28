'use client';

import { use, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { LoadError } from '@/components/ui';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { SurveyResultsView, type SurveyResultsData } from '@/components/content/SurveyResults';
import { useContentLevels } from '@/components/content/use-hub';

// One poll, for the staff — the view is components/content/SurveyResults.tsx (shared with
// /preview/polls for screenshots); this page reads it and does the two actions.
export default function SurveyResultsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useTranslations('surveyResultsPage');
  const { levels } = useContentLevels();
  const { data, error, mutate } = useApi<SurveyResultsData>(`/api/admin/content/surveys/${encodeURIComponent(id)}`, { refreshInterval: 30_000 });
  const [busy, setBusy] = useState<'remind' | 'close' | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  // It is read again every 30 seconds: one failed refresh does not take the results off the screen.
  if (error && (error as { status?: number }).status === 404) return <p className="py-10 text-center text-sm text-ink-400">{t('notFound')}</p>;
  if (error && !data) return <LoadError title={t('failed')} onRetry={() => { void mutate(); }} />;
  if (!data) return <p role="status" className="py-10 text-center text-sm text-ink-400">{t('loading')}</p>;

  const act = async (action: 'remind' | 'close') => {
    setBusy(action); setNote(null);
    try {
      const res = await fetch(`/api/admin/content/surveys/${encodeURIComponent(id)}`, { method: 'POST', headers: await bearerHeaders(), body: JSON.stringify({ action }) });
      const out = (await res.json().catch(() => ({}))) as { sent?: number };
      if (!res.ok) throw new Error();
      setNote(action === 'remind' ? t('reminderSent', { count: out.sent ?? 0 }) : t('closed'));
      await mutate();
    } catch { setNote(t('failed')); } finally { setBusy(null); setConfirmClose(false); }
  };
  const copy = async (names: string[]) => {
    try { await navigator.clipboard.writeText(names.join('\n')); setNote(t('copied')); } catch { setNote(t('copyFailed')); }
  };

  return <SurveyResultsView data={data} busy={busy} note={note} confirmClose={confirmClose}
    onAskClose={() => setConfirmClose(true)} onRemind={() => act('remind')} onClose={() => act('close')} onCopy={copy}
    readOnly={!!levels && (levels.surveys ?? 0) < 3} />;
}

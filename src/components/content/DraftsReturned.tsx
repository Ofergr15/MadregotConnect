'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { CONTENT_TYPES } from '@/lib/content/hub';
import { useFeature } from '@/lib/features/use-feature';
import { RETURNED_URL, returnedPart, returnedText, type Returned } from '@/lib/publish/returned';
import { useContentLevels } from '@/components/content/use-hub';
import { draftWhen } from '@/components/content/DraftsWaiting';
import { ConfirmSheet } from '@/components/ui';

// ═════════════════════════════════════════════════════════════════════════════
// "חזר אליך" on the content page (`native_draft_returned`): what this person sent for approval and was refused, with the
// reason. To correct it the publish page opens filled in (?returned=), and sending it again takes it off this list.
// The push about the refusal opens this page. Only their own; nothing is drawn, or asked for, while the switch is off.
// ═════════════════════════════════════════════════════════════════════════════

export function useReturned() {
  const on = useFeature('native_draft_returned');
  return useApi<{ returned: Returned[] }>(on ? RETURNED_URL : null, { shouldRetryOnError: false });
}

export function DraftsReturned() {
  const t = useTranslations('draftsReturned');
  const { data, mutate } = useReturned();
  const { levels } = useContentLevels();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [removing, setRemoving] = useState<Returned | null>(null);
  const rows = data?.returned ?? [];
  if (!rows.length) return null;

  const remove = async (d: Returned) => {
    setBusy(true); setFailed(false);
    try {
      const res = await fetch(RETURNED_URL, { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ id: d.id, action: 'clear' }) });
      if (!res.ok) setFailed(true);
      await mutate();
    } catch { setFailed(true); } finally { setBusy(false); }
  };

  return (
    <section className="overflow-hidden rounded-[18px] bg-card pb-1">
      <h2 className="px-3.5 pb-1.5 pt-3 text-[15px] font-bold text-ink-900">{t('title', { count: rows.length })}</h2>
      {failed && <p role="status" className="mx-3.5 mb-2 rounded-[10px] bg-page px-3 py-2 text-13 font-bold text-ink-700">{t('failed')}</p>}
      {rows.map((d) => {
        const part = returnedPart(d), m = CONTENT_TYPES[part];
        const mayEdit = !levels || (levels[part] ?? 0) >= 2;
        return (
          <div key={d.id} className="mx-2.5 mb-2.5 rounded-[13px] bg-page px-3 py-2.5">
            <span className="block text-[12px] font-bold text-ink-500">{m.label} · {draftWhen(d.returnedAt)}</span>
            <p dir="auto" className="mt-1 whitespace-pre-line break-words text-[15px] leading-snug text-ink-900">{returnedText(d) || '—'}</p>
            <p dir="auto" className="mt-1.5 whitespace-pre-line break-words text-[14px] font-bold leading-snug text-ink-900">{d.reason ? t('reason', { reason: d.reason }) : t('noReason')}</p>
            {!mayEdit && <p className="mt-1 text-13 text-ink-500">{t('viewOnly')}</p>}
            <span className="mt-2 flex gap-2">
              {mayEdit && (
                <Link href={`/dashboard/content/publish?returned=${encodeURIComponent(d.id)}`}
                  className="inline-flex min-h-[44px] items-center rounded-full border border-brand-600 bg-white px-4 text-[14px] font-bold text-brand-600">{t('edit')}</Link>
              )}
              <button type="button" disabled={busy} onClick={() => setRemoving(d)}
                className="min-h-[44px] rounded-full px-4 text-[14px] font-bold text-ink-500 disabled:opacity-50">{t('remove')}</button>
            </span>
          </div>
        );
      })}
      <ConfirmSheet
        open={!!removing}
        onOpenChange={(o) => { if (!o) setRemoving(null); }}
        title={t('removeTitle')}
        description={t('removeAsk')}
        confirmLabel={t('remove')}
        cancelLabel={t('cancel')}
        onConfirm={() => { if (removing) void remove(removing); }}
      />
    </section>
  );
}

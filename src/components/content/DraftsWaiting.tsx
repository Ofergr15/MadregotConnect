'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { CONTENT_TYPES, type ContentType } from '@/lib/content/hub';
import type { Draft } from '@/lib/access/drafts';
import { PEOPLE_NEED_PUSH } from '@/lib/publish/reach';
import { ConfirmSheet } from '@/components/ui';

// ═════════════════════════════════════════════════════════════════════════════
// "מחכה לאישורך" at the top of Content (mockups/access-hub.html, stage 2): what a
// "מפרסם באישור" sent, for an approver to publish or turn down. Publishing replays the
// kept request as this admin (/api/admin/content/drafts). Nothing for anyone else:
// the read answers 403 to them and this draws nothing.
// ═════════════════════════════════════════════════════════════════════════════

export function useDrafts() {
  return useApi<{ drafts: Draft[] }>('/api/admin/content/drafts', { refreshInterval: 60_000, shouldRetryOnError: false });
}

const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.getDate()}.${d.getMonth() + 1} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export function DraftsWaiting() {
  const t = useTranslations('draftsWaiting');
  const { data, mutate } = useDrafts();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  /** Turning a draft down deletes it: the server keeps no copy, and the writer is told only its title. */
  const [refusing, setRefusing] = useState<Draft | null>(null);
  const drafts = data?.drafts ?? [];
  if (!drafts.length) return msg ? <p role="status" className="rounded-[14px] bg-card px-3 py-2.5 text-13 font-bold text-ink-700">{msg}</p> : null;

  const act = async (d: Draft, action: 'approve' | 'reject') => {
    setBusy(d.id); setMsg(null);
    try {
      const res = await fetch('/api/admin/content/drafts', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ id: d.id, action, ...(action === 'approve' && d.publishing ? { again: true } : {}) }) });
      const out = (await res.json().catch(() => null)) as { error?: string; code?: string; result?: { notice?: string } | null } | null;
      const notice = out?.result?.notice ? ` ${out.result.notice}` : '';
      setMsg(res.ok ? (action === 'approve' ? t('published', { name: d.byName ?? '' }) + notice : t('rejected'))
        : out?.code === PEOPLE_NEED_PUSH.code && out.error ? out.error
          : out?.code === 'publish-unclear' ? t('unclear') : out?.code === 'publishing' ? t('busy') : t('failed'));
      await mutate();
    } catch { setMsg(t('failed')); } finally { setBusy(null); }
  };

  return (
    <section className="overflow-hidden rounded-[18px] bg-card">
      <p className="px-3.5 pb-1.5 pt-3 text-[15px] font-bold text-ink-900">{t('title', { count: drafts.length })}</p>
      {msg && <p role="status" className="mx-3.5 mb-2 rounded-[10px] bg-page px-3 py-2 text-13 font-bold text-ink-700">{msg}</p>}
      {drafts.map((d) => {
        const m = CONTENT_TYPES[d.kind as ContentType];
        return (
          <div key={d.id} className="mx-2.5 mb-2.5 rounded-[13px] px-3 py-2.5" style={{ background: m?.wash ?? '#f2f2f7' }}>
            <span className="block text-[11px] font-extrabold" style={{ color: m?.ink }}>{m?.label ?? d.kind} · {d.byName ?? '—'} · {when(d.at)}</span>
            <span dir="auto" className="mt-0.5 block text-[14px] font-semibold leading-snug text-ink-900">{d.title || '—'}</span>
            {d.publishing && <span className="mt-1 block text-[12px] font-bold leading-snug text-ink-700">{t('unclear')}</span>}
            <span className="mt-2 flex gap-2">
              <button type="button" disabled={busy === d.id} onClick={() => void act(d, 'approve')}
                className="min-h-[36px] rounded-full px-4 text-[13px] font-bold text-white disabled:opacity-50" style={{ background: m?.color ?? '#1525FF' }}>{busy === d.id ? '…' : d.publishing ? t('again') : t('publish')}</button>
              <button type="button" disabled={busy === d.id} onClick={() => setRefusing(d)}
                className="min-h-[36px] rounded-full bg-white px-4 text-[13px] font-bold text-ink-500 disabled:opacity-50">{t('notNow')}</button>
            </span>
          </div>
        );
      })}
      <ConfirmSheet
        open={!!refusing}
        onOpenChange={(o) => { if (!o) setRefusing(null); }}
        title={t('rejectTitle')}
        description={refusing ? t(refusing.publishing ? 'rejectAskMaybeOut' : 'rejectAsk', { title: refusing.title || '—' }) : undefined}
        confirmLabel={t('notNow')}
        cancelLabel={t('cancel')}
        onConfirm={() => { if (refusing) void act(refusing, 'reject'); }}
      />
    </section>
  );
}

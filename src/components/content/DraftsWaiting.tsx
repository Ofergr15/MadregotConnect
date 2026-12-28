'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { CONTENT_TYPES, type ContentType } from '@/lib/content/hub';
import type { Draft } from '@/lib/access/drafts';
import { HOUR_PASSED, sendHour } from '@/lib/publish/passed-hour';
import { audienceTrack } from '@/lib/academy/track-audience';
import { PEOPLE_NEED_PUSH } from '@/lib/publish/reach';
import { useFeature } from '@/lib/features/use-feature';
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

export const draftWhen = (iso: string) => {
  const d = new Date(iso);
  return `${d.getDate()}.${d.getMonth() + 1} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** The hour a message was written for: null = none, it goes out on approval. */
function chosenHour(d: Draft): { when: string; passed: boolean } | null {
  const at = d.path === '/api/admin/publish/message' ? sendHour(d.body) : null;
  if (!at) return null;
  const raw = String((d.body as { scheduleAt?: unknown }).scheduleAt);
  return { when: Number.isNaN(Date.parse(raw)) ? '—' : draftWhen(raw), passed: at === 'passed' };
}

/** A survey to one track of the academy: who gets it is said before it is approved. */
const trackOf = (d: Draft): 'teams' | 'online' | null => {
  const track = d.path === '/api/admin/surveys' ? audienceTrack((d.body as { audience_type?: string } | null)?.audience_type) : null;
  return track && (track === 'online' ? 'online' : 'teams');
};
/** The server's no to one track, in words. */
const TRACK_NO: Record<string, 'trackNotYours' | 'trackOff'> = { track_audience_not_yours: 'trackNotYours', track_audience_off: 'trackOff' };

export function DraftsWaiting() {
  const t = useTranslations('draftsWaiting');
  const tTrack = useTranslations('trackChoice');
  const tType = useTranslations('accessPeople');
  const { data, mutate } = useDrafts();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  /**
   * Turning a draft down deletes it: the server keeps no copy, and the writer is told only its title. With
   * `native_draft_returned` it goes back to its writer, with the reason if one is written here.
   */
  const [refusing, setRefusing] = useState<Draft | null>(null);
  const [reason, setReason] = useState('');
  /** Its hour has passed: it goes out now only if the approver says so here. */
  const [late, setLate] = useState<Draft | null>(null);
  const returns = useFeature('native_draft_returned');
  const goesBack = (d: Draft | null) => returns && !!d?.byId && !d.publishing;
  const drafts = data?.drafts ?? [];
  if (!drafts.length) return msg ? <p role="status" className="rounded-[14px] bg-card px-3 py-2.5 text-13 font-bold text-ink-700">{msg}</p> : null;

  const act = async (d: Draft, action: 'approve' | 'reject', now = false) => {
    setBusy(d.id); setMsg(null);
    try {
      const res = await fetch('/api/admin/content/drafts', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ id: d.id, action, ...(action === 'approve' && d.publishing ? { again: true } : {}), ...(action === 'approve' ? { now } : {}), ...(action === 'reject' && goesBack(d) && reason.trim() ? { reason: reason.trim() } : {}) }) });
      const out = (await res.json().catch(() => null)) as { error?: string; code?: string; unsure?: boolean; returned?: boolean; result?: { notice?: string } | null } | null;
      // Not by this browser's clock, or it passed on the way: asked now.
      if (out?.code === HOUR_PASSED.code && !out.unsure) { setLate(d); await mutate(); return; }
      const notice = out?.result?.notice ? ` ${out.result.notice}` : '';
      setMsg(res.ok ? (action === 'approve' ? t('published', { name: d.byName ?? '' }) + notice : t(out?.returned ? 'returned' : 'rejected'))
        : (out?.code === PEOPLE_NEED_PUSH.code || out?.unsure) && out.error ? out.error
          : out?.code && TRACK_NO[out.code] ? t(TRACK_NO[out.code]) : out?.code === 'publish-unclear' ? t('unclear') : out?.code === 'publishing' ? t('busy') : t('failed'));
      await mutate();
    } catch { setMsg(t('failed')); } finally { setBusy(null); }
  };

  return (
    <section className="overflow-hidden rounded-[18px] bg-card">
      <p className="px-3.5 pb-1.5 pt-3 text-[15px] font-bold text-ink-900">{t('title', { count: drafts.length })}</p>
      {msg && <p role="status" className="mx-3.5 mb-2 rounded-[10px] bg-page px-3 py-2 text-13 font-bold text-ink-700">{msg}</p>}
      {drafts.map((d) => {
        const m = CONTENT_TYPES[d.kind as ContentType];
        const hour = chosenHour(d), track = trackOf(d);
        return (
          <div key={d.id} className="mx-2.5 mb-2.5 rounded-[13px] px-3 py-2.5" style={{ background: m?.wash ?? '#f2f2f7' }}>
            <span className="block text-[11px] font-extrabold" style={{ color: m?.ink }}>{m ? tType(`type_${m.key}`) : d.kind} · {d.byName ?? '—'} · {draftWhen(d.at)}</span>
            <span dir="auto" className="mt-0.5 block text-[14px] font-semibold leading-snug text-ink-900">{d.title || '—'}</span>
            {hour && <span className="mt-1 block text-[12px] font-bold leading-snug text-ink-700">{t(hour.passed ? 'hourPassed' : 'hour', { when: hour.when })}</span>}
            {track && <span className="mt-1 block text-[12px] font-bold leading-snug text-ink-700">{tTrack(track)} · {tTrack('noPost')}</span>}
            {d.publishing && <span className="mt-1 block text-[12px] font-bold leading-snug text-ink-700">{t('unclear')}</span>}
            <span className="mt-2 flex gap-2">
              <button type="button" disabled={busy === d.id} onClick={() => { if (chosenHour(d)?.passed) setLate(d); else void act(d, 'approve'); }}
                className="min-h-[36px] rounded-full px-4 text-[13px] font-bold text-white disabled:opacity-50" style={{ background: m?.color ?? '#1525FF' }}>{busy === d.id ? '…' : d.publishing ? t('again') : t('publish')}</button>
              <button type="button" disabled={busy === d.id} onClick={() => { setReason(''); setRefusing(d); }}
                className="min-h-[36px] rounded-full bg-white px-4 text-[13px] font-bold text-ink-500 disabled:opacity-50">{t('notNow')}</button>
            </span>
          </div>
        );
      })}
      <ConfirmSheet
        open={!!late}
        onOpenChange={(o) => { if (!o) setLate(null); }}
        title={t('nowTitle')}
        description={late ? [late.publishing ? t('unclear') : null, t('nowAsk', { title: late.title || '—', when: chosenHour(late)?.when ?? '—' })].filter(Boolean).join(' ') : undefined}
        confirmLabel={t('nowYes')}
        cancelLabel={t('cancel')}
        onConfirm={() => { if (late) void act(late, 'approve', true); }}
      />
      <ConfirmSheet
        open={!!refusing}
        onOpenChange={(o) => { if (!o) setRefusing(null); }}
        title={t('rejectTitle')}
        description={refusing ? t(refusing.publishing ? 'rejectAskMaybeOut' : goesBack(refusing) ? 'returnAsk' : 'rejectAsk', { title: refusing.title || '—' }) : undefined}
        confirmLabel={t('notNow')}
        cancelLabel={t('cancel')}
        onConfirm={() => { if (refusing) void act(refusing, 'reject'); }}
      >
        {goesBack(refusing) && (
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={300} dir="auto" aria-label={t('reason')} placeholder={t('reason')}
            className="mb-4 w-full resize-none rounded-[14px] bg-page px-4 py-3 text-[16px] leading-relaxed text-ink-900 outline-none placeholder:text-ink-400" />
        )}
      </ConfirmSheet>
    </section>
  );
}

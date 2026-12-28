'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmSheet, Spinner } from '@/components/ui';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { cn } from '@/lib/utils';
import { U21_CONTACT_STATUSES, type U21ContactItem, type U21ContactStatus } from '@/lib/u21/contact';

type Phase = 'loading' | 'ready' | 'closed' | 'not_set_up' | 'failed';
type List = { items: U21ContactItem[]; more: boolean; canMark?: boolean };
const phaseOf = (status: number): Phase => (status === 401 || status === 403 ? 'closed' : status === 503 ? 'not_set_up' : 'failed');

/**
 * The requests to phone, as a plain list before a drawing. Read straight from the server every time: names and phones of minors rest in no
 * cache of the browser. The one thing staff do here is say where the call stands, or erase. Nothing here opens an account.
 */
export function U21ContactRequests() {
  const t = useTranslations('u21ContactStaff');
  const locale = useLocale();
  const [status, setStatus] = useState<U21ContactStatus>('open');
  const [phase, setPhase] = useState<Phase>('loading');
  const [list, setList] = useState<List>({ items: [], more: false });
  const [problem, setProblem] = useState<'markFailed' | 'eraseFailed' | 'alreadyOpen' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [erasing, setErasing] = useState<string | null>(null);
  const asked = useRef(0);

  const load = useCallback(async (which: U21ContactStatus) => {
    const mine = ++asked.current;
    setPhase('loading');
    setList({ items: [], more: false });
    let next: Phase = 'failed';
    try {
      const res = await fetch(`/api/u21/contact/requests?status=${which}`, { headers: await bearerHeaders(false), cache: 'no-store' });
      const body = res.ok ? ((await res.json()) as List) : null;
      if (mine !== asked.current) return;
      if (body) setList(body);
      next = body ? 'ready' : phaseOf(res.status);
    } catch { /* said on the page: failed */ }
    if (mine === asked.current) setPhase(next);
  }, []);
  useEffect(() => { void load(status); }, [load, status]);

  /** Done, or already gone: the row leaves this list. */
  async function act(id: string, change: U21ContactStatus | 'erase') {
    if (busy) return;
    setBusy(id);
    setProblem(null);
    try {
      const res = await fetch(`/api/u21/contact/requests/${id}`, {
        method: change === 'erase' ? 'DELETE' : 'PATCH', cache: 'no-store',
        headers: { ...(await bearerHeaders(false)), 'Content-Type': 'application/json' },
        ...(change === 'erase' ? {} : { body: JSON.stringify({ status: change }) }),
      });
      const gone = res.status === 404 && ((await res.json().catch(() => null)) as { code?: string } | null)?.code === 'not_found';
      if (res.ok || gone) setList((l) => ({ ...l, items: l.items.filter((i) => i.id !== id) }));
      else setProblem(change === 'erase' ? 'eraseFailed' : res.status === 409 ? 'alreadyOpen' : 'markFailed');
    } catch {
      setProblem(change === 'erase' ? 'eraseFailed' : 'markFailed');
    } finally {
      setBusy(null);
    }
  }

  const day = (iso: string) => new Date(iso).toLocaleString(locale, { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  const born = (d: string) => d.split('-').reverse().join('.');
  const tel = (n: string) => <a href={`tel:${n}`} dir="ltr" className="inline-flex min-h-[44px] items-center font-bold underline">{n}</a>;

  return (
    <div className="ph-no-capture mx-auto max-w-2xl px-4 py-5 text-ink-900">
      <h1 className="text-2xl font-extrabold">{t('title')}</h1>
      <p className="mt-1 text-sm text-ink-500">{t('what')}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {U21_CONTACT_STATUSES.map((s) => (
          <button key={s} type="button" aria-pressed={status === s} onClick={() => { setProblem(null); setStatus(s); }}
            className={cn('min-h-[44px] rounded-full border px-4 text-sm font-bold', status === s ? 'border-amber-500 bg-amber-50 text-amber-900' : 'border-ink-200 bg-card')}>{t(`status.${s}`)}</button>
        ))}
      </div>
      {problem && <p role="alert" className="mt-3 text-sm font-bold text-accent-red">{t(problem)}</p>}
      {phase === 'loading' && <div className="mt-16 flex justify-center"><Spinner size={28} /></div>}
      {phase !== 'loading' && phase !== 'ready' && (
        <div className="mt-6">
          <p role={phase === 'not_set_up' ? 'status' : 'alert'}>{t(`phase.${phase}`)}</p>
          {phase === 'failed' && <button type="button" onClick={() => void load(status)} className="mt-2 min-h-[44px] font-bold underline">{t('retry')}</button>}
        </div>
      )}
      {phase === 'ready' && !list.canMark && <p role="status" className="mt-4 text-sm text-ink-500">{t('switchedOff')}</p>}
      {phase === 'ready' && list.items.length === 0 && !list.more && <p className="mt-6 text-ink-500">{t('empty')}</p>}
      <ul className="mt-4 space-y-3">
        {list.items.map((r) => (
          <li key={r.id} className="rounded-2xl bg-card p-4">
            <p className="text-lg font-bold"><bdi>{r.fullName}</bdi></p>
            <p className="text-sm text-ink-500">{t('bornAge', { date: born(r.birthDate), age: r.age ?? '—' })} · {t('sentAt', { at: day(r.createdAt) })}</p>
            {r.statusAt && <p className="text-sm text-ink-500">{t('markedAt', { at: day(r.statusAt) })}</p>}
            <p>{t('phone')}: {tel(r.phone)}</p>
            {r.parentPhone && <p>{t('parentPhone')}: {tel(r.parentPhone)}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              {list.canMark && U21_CONTACT_STATUSES.filter((s) => s !== r.status).map((s) => (
                <button key={s} type="button" disabled={!!busy} onClick={() => void act(r.id, s)} className="min-h-[44px] rounded-full border border-ink-200 px-4 text-sm font-bold disabled:opacity-60">{t(`mark.${s}`)}</button>
              ))}
              <button type="button" disabled={!!busy} onClick={() => setErasing(r.id)} className="min-h-[44px] px-3 text-sm font-bold text-accent-red disabled:opacity-60">{t('erase')}</button>
            </div>
          </li>
        ))}
      </ul>
      {list.more && <p className="mt-4 text-sm font-bold">{t('more')}</p>}
      <ConfirmSheet open={!!erasing} onOpenChange={(open) => { if (!open) setErasing(null); }} title={t('eraseTitle')} description={t('eraseWhat')} confirmLabel={t('erase')} cancelLabel={t('keep')}
        onConfirm={() => { if (erasing) void act(erasing, 'erase'); }} />
    </div>
  );
}

'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Sheet } from '@/components/ui';
import { useApi } from '@/lib/api';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { GROUP_DISPLAY } from '@/lib/academy/intake-display';
import type { PendingSignupRequest } from '@/lib/admin/entry-queue';
import { cn } from '@/lib/utils';

interface Places { coaches: Array<{ id: string; name: string }>; packs: Array<{ id: string; n: number; name: string }>; mayOpen: boolean }
const TAG = new Map(Object.values(GROUP_DISPLAY).map((d) => [d.n, d.tag]));

export interface ToAcademyDone { coach: string | null; pack: string | null; mailed: boolean }

/**
 * Somebody asked for a pack of the club and goes to the academy instead: a coach (a must), a pack of the academy (4 to 9, or
 * one that staff opened), and they are in. `onDone(null)` = somebody else decided first, or the request changed: read the list again.
 */
export function ToAcademySheet({ request, onClose, onDone }: {
  request: Pick<PendingSignupRequest, 'id' | 'email' | 'fullName'>;
  onClose: () => void;
  onDone: (done: ToAcademyDone | null) => void;
}) {
  const t = useTranslations('toAcademy');
  const { data, error, mutate } = useApi<Places>('/api/admin/registrations/to-academy');
  const [coaches, setCoaches] = useState<string[]>([]);
  const [pack, setPack] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [name, setName] = useState('');
  const [like, setLike] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  const post = async (url: string, body: object) => {
    const res = await fetch(url, { method: 'POST', headers: await bearerHeaders(), body: JSON.stringify(body) });
    return { res, answer: await res.json().catch(() => ({})) as Record<string, unknown> };
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setSaid(null);
    try { await work(); } catch { setSaid(t('failed')); } finally { setBusy(false); }
  };

  const openPack = () => run(async () => {
    const { res, answer } = await post('/api/academy/packs', { name: name.trim(), ...(like ? { likeId: like } : {}) });
    if (!res.ok) { setSaid(t(answer.code === 'name_taken' ? 'nameTaken' : 'failed')); return; }
    setPack((answer.pack as { id: string }).id);
    setOpening(false); setName(''); setLike(null);
    await mutate();
  });

  const letIn = () => run(async () => {
    const { res, answer } = await post('/api/admin/registrations/to-academy', {
      id: request.id, coachIds: coaches, bandId: pack, ...(request.email ? { shownEmail: request.email } : {}),
    });
    if (!res.ok) {
      setSaid(typeof answer.message === 'string' && answer.message ? answer.message : t('failed'));
      return;
    }
    onDone(answer.alreadyHandled ? null : { coach: (answer.coachName as string) ?? null, pack: (answer.packName as string) ?? null, mailed: answer.emailed === true });
  });

  const choice = (key: string, label: string, on: boolean, press: () => void) => (
    <button key={key} type="button" aria-pressed={on} onClick={press}
      className={cn('inline-flex min-h-[44px] items-center rounded-full border px-3 text-sm font-semibold', on ? 'bg-brand-600 border-brand-600 text-white' : 'bg-card border-page text-ink-700')}>
      <bdi>{label}</bdi>
    </button>
  );
  const packLabel = (p: Places['packs'][number]) => (TAG.has(p.n) ? `${p.name} · ${TAG.get(p.n)}` : p.name);

  return (
    <Sheet open onOpenChange={(o) => { if (!o && !busy) onClose(); }} title={t('title')}>
      <div className="space-y-5 pb-2">
        <p className="text-center text-sm text-ink-500">{t('body', { who: request.fullName || request.email })}</p>
        {error && !data && <p className="text-center text-sm font-semibold text-accent-red">{t('notLoaded')}</p>}
        {!error && !data && <p className="text-center text-sm text-ink-400">{t('loading')}</p>}
        {data && (
          <>
            <div role="group" aria-label={t('coach')}>
              <p className="text-sm font-bold text-ink-700">{t('coach')}</p>
              {data.coaches.length === 0 && <p className="mt-1 text-sm text-ink-500">{t('noCoaches')}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                {data.coaches.map((c) => choice(c.id, c.name, coaches.includes(c.id), () => setCoaches((was) => (was.includes(c.id) ? was.filter((x) => x !== c.id) : [...was, c.id]))))}
              </div>
            </div>
            <div role="group" aria-label={t('pack')}>
              <p className="text-sm font-bold text-ink-700">{t('pack')}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {data.packs.map((p) => choice(p.id, packLabel(p), pack === p.id, () => setPack(p.id)))}
                {choice('none', t('packLater'), pack === null, () => setPack(null))}
                {data.mayOpen && choice('new', t('newPack'), opening, () => setOpening((o) => !o))}
              </div>
            </div>
            {opening && (
              <div className="space-y-3 rounded-2xl border border-page p-3">
                <label className="block text-sm font-bold text-ink-700">
                  {t('newName')}
                  <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40}
                    className="mt-1 block min-h-[44px] w-full rounded-xl border border-page bg-card px-3 text-base font-normal text-ink-700" />
                </label>
                <div role="group" aria-label={t('like')}>
                  <p className="text-sm font-bold text-ink-700">{t('like')}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {data.packs.filter((p) => TAG.has(p.n)).map((p) => choice(p.id, packLabel(p), like === p.id, () => setLike(p.id)))}
                  </div>
                </div>
                <Button variant="secondary" className="w-full" onClick={openPack} disabled={busy || !name.trim() || !like}>{t('openIt')}</Button>
              </div>
            )}
          </>
        )}
        {said && <p role="alert" className="text-center text-sm font-semibold text-accent-red" dir="auto">{said}</p>}
        <p className="text-center text-xs text-ink-500">{t('what')}</p>
        <Button variant="primary" className="w-full" onClick={letIn} disabled={busy || !coaches.length}>{busy ? t('saving') : coaches.length ? t('letIn') : t('pickCoach')}</Button>
      </div>
    </Sheet>
  );
}

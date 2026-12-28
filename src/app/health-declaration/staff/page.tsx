'use client';

// The health declarations, for whoever may read them: admins, the academy manager, an academy coach for their own trainees (GET /api/admin/health-declaration). One word
// for each person, never an answer. The server decides who may read it.

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/ui';
import { bearerHeaders } from '@/lib/auth/bearer-headers';

type Status = 'missing' | 'valid' | 'in_review' | 'expired' | 'birth_date_missing';
interface Member { athleteId: string; name: string; status: Status; validUntil: string | null }
type Phase = 'loading' | 'off' | 'closed' | 'failed' | 'ready';

const WORD = { missing: 'statusMissing', valid: 'statusValid', in_review: 'statusInReview', expired: 'statusExpired', birth_date_missing: 'statusBirthDate' } as const;
const ORDER: readonly Status[] = ['in_review', 'expired', 'missing', 'birth_date_missing', 'valid'];

export default function HealthDeclarationStaffPage() {
  const t = useTranslations('healthDeclaration');
  const [phase, setPhase] = useState<Phase>('loading');
  const [members, setMembers] = useState<Member[]>([]);
  const [notShown, setNotShown] = useState(0);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/health-declaration', { headers: await bearerHeaders(false), cache: 'no-store' });
      if (res.status === 401 || res.status === 403) return setPhase('closed');
      if (res.status === 404 || res.status === 503) return setPhase('off');
      if (!res.ok) return setPhase('failed');
      const body = (await res.json()) as { members: Member[]; notShown?: number };
      setMembers(body.members);
      setNotShown(body.notShown ?? 0);
      setPhase('ready');
    } catch {
      setPhase('failed');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const count = (s: Status) => members.filter((m) => m.status === s).length;
  const sorted = ORDER.flatMap((s) => members.filter((m) => m.status === s));

  return (
    <main className="ph-no-capture mx-auto min-h-[100dvh] max-w-xl px-4 py-8 text-ink-900">
      <h1 className="mb-5 text-[22px] font-extrabold">{t('staffTitle')}</h1>
      {phase === 'loading' && <p role="status">{t('loading')}</p>}
      {phase === 'off' && <p>{t('off')}</p>}
      {phase === 'closed' && <p>{t('staffOnly')}</p>}
      {phase === 'failed' && (
        <div>
          <p role="alert">{t('failed')}</p>
          <button type="button" onClick={() => { setPhase('loading'); void load(); }} className="mt-3 min-h-11 underline">{t('retry')}</button>
        </div>
      )}
      {phase === 'ready' && members.length === 0 && notShown === 0 && <EmptyState title={t('staffEmpty')} description={t('staffEmptyHint')} />}
      {phase === 'ready' && members.length > 0 && (
        <>
          <p className="mb-4">{t('staffSummary', { valid: count('valid'), review: count('in_review'), expired: count('expired'), missing: count('missing') })}</p>
          <ul>
            {sorted.map((m) => (
              <li key={m.athleteId} className="flex min-h-11 items-center justify-between gap-3 border-b border-ink-200 py-2">
                <bdi>{m.name}</bdi>
                <span className="shrink-0 text-[14px]">{t(WORD[m.status])}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {phase === 'ready' && notShown > 0 && <p className="mt-4 text-[14px] text-ink-700">{t('staffNotShown', { count: notShown })}</p>}
    </main>
  );
}

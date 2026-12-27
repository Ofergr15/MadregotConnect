'use client';

// Who signed the health declaration, for the club's admins (GET /api/admin/health-declaration). One word for each
// person, never an answer. The server decides who may read it.

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { bearerHeaders } from '@/lib/auth/bearer-headers';

type Status = 'signed' | 'needs_note' | 'not_signed';
interface Member { athleteId: string; name: string; status: Status; signedAt: string | null }
type Phase = 'loading' | 'off' | 'closed' | 'failed' | 'ready';

const WORD = { signed: 'statusSigned', needs_note: 'statusNote', not_signed: 'statusMissing' } as const;
const ORDER: readonly Status[] = ['needs_note', 'not_signed', 'signed'];

export default function HealthDeclarationStaffPage() {
  const t = useTranslations('healthDeclaration');
  const [phase, setPhase] = useState<Phase>('loading');
  const [members, setMembers] = useState<Member[]>([]);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/health-declaration', { headers: await bearerHeaders(false), cache: 'no-store' });
      if (res.status === 401 || res.status === 403) return setPhase('closed');
      if (res.status === 404 || res.status === 503) return setPhase('off');
      if (!res.ok) return setPhase('failed');
      setMembers(((await res.json()) as { members: Member[] }).members);
      setPhase('ready');
    } catch {
      setPhase('failed');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const count = (s: Status) => members.filter((m) => m.status === s).length;
  const sorted = ORDER.flatMap((s) => members.filter((m) => m.status === s));

  return (
    <main className="mx-auto min-h-[100dvh] max-w-xl px-4 py-8 text-ink-900">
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
      {phase === 'ready' && (
        <>
          <p className="mb-4">{t('staffSummary', { signed: count('signed'), note: count('needs_note'), missing: count('not_signed') })}</p>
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
    </main>
  );
}

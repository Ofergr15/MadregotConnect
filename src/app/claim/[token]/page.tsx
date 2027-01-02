'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { JourneyHero, JourneyScreen, PrimaryButton } from '@/components/onboarding/journey-ui';

/**
 * /claim/[token] — the click at the end of the claim email (migration 098).
 *
 * A page with a button rather than a link that just works, and the button is the
 * whole reason this page exists: the token authorises a MERGE of two accounts, and
 * mail clients pre-fetch links. Several fetch every URL in a message for previews or
 * for malware scanning, which would consume the claim before the member had read the
 * sentence explaining what it does — and, since the token is single-use, leave the
 * real click looking like an expired link. So nothing happens until somebody presses
 * something, and the POST is what carries the token.
 *
 * No session is required here. The mail is read on whatever device is nearest,
 * usually not the phone with the app installed, and requiring the Strava session on
 * this page would defeat the one path built for members the app cannot recognise.
 * Arriving in the right mailbox IS the proof.
 */
export default function ClaimPage() {
  const { token } = useParams<{ token: string }>();
  const t = useTranslations('claimAccount');
  const [state, setState] = useState<'idle' | 'working' | 'done'>('idle');
  const [name, setName] = useState<string | null>(null);
  /** True when somebody — the approver, or the member's own next Strava login —
   *  already folded these two rows together. Success, with nothing done. */
  const [already, setAlready] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setState('working');
    setError(null);
    try {
      const res = await fetch('/api/auth/claim-member/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 410 covers expired, already used and never existed — the route will not
        // distinguish them, and for the person reading this the answer is the same:
        // ask the app for a new link.
        if (res.status === 410) throw new Error(t('errExpired'));
        if (res.status === 409) throw new Error(t('errRefused'));
        throw new Error(t('errGeneric'));
      }
      setName(out.athleteName || null);
      setAlready(!!out.alreadyMerged);
      setState('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('errGeneric'));
      setState('idle');
    }
  };

  if (state === 'done') {
    return (
      <JourneyScreen
        hero={<JourneyHero title={t('doneTitle')} subtitle={already ? t('alreadyDone') : t('doneBody')} />}
        // A real navigation, not <Link>: the merge that just ran rewrote which
        // athlete row this session belongs to, so every client cache behind a
        // soft transition — SWR, module state, the ids read from localStorage
        // at mount — would still be the pre-merge account's.
        actions={<PrimaryButton href="/">{t('openApp')}</PrimaryButton>}
      >
        {/* The name, when the merge returned one: it is the confirmation that
            this landed on the right account, which is the one thing the reader
            cannot verify for themselves from here. */}
        {name && <p className="text-center text-[18px] font-bold text-ink-900">{name}</p>}
      </JourneyScreen>
    );
  }
  return (
    <JourneyScreen
      hero={<JourneyHero title={t('confirmTitle')} subtitle={t('confirmBody')} />}
      actions={<PrimaryButton onClick={confirm} disabled={state === 'working'}>{state === 'working' ? t('confirmWorking') : t('confirmCta')}</PrimaryButton>}
    >
      {error && <p role="alert" className="text-center text-[15px] font-semibold leading-snug text-[#B42318]">{error}</p>}
    </JourneyScreen>
  );
}

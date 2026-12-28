'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { JOURNEY } from './journey-ui';

/** Both club-wide switches, read signed out: whoever waits has no account yet. Not read = neither line. */
function useWords(): { show: boolean; noMail: boolean } {
  const [words, setWords] = useState({ show: false, noMail: false });
  useEffect(() => {
    let live = true;
    fetch('/api/features/public', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const f = j?.features;
        if (live && f?.signup_pending_words === true) setWords({ show: true, noMail: f.signup_rejection_mail === false });
      })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return words;
}

/**
 * Two lines for whoever waits to be approved (switch `signup_pending_words`, off): the sign-in code works only after the approval,
 * and, only while no mail follows a "no" (`signup_rejection_mail` off), that none is sent.
 */
export function SignupPendingWords() {
  const t = useTranslations('onboarding');
  const { show, noMail } = useWords();
  if (!show) return null;
  return (
    <div className="space-y-1 text-center text-[13.5px] leading-relaxed" style={{ color: JOURNEY.soft }} dir="auto" data-testid="signup-pending-words">
      <p>{t('pendingCodeAfterApproval')}</p>
      {noMail && <p>{t('pendingNoMailIfDeclined')}</p>}
    </div>
  );
}

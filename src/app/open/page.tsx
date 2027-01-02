'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { isIosSafari, isStandalone } from '@/lib/pwa';
import { openDecision, safeTarget } from '@/lib/open-in-app';
import { JourneyHero, JourneyScreen, SecondaryButton } from '@/components/onboarding/journey-ui';
import { OpenInAppLink } from '@/components/install/OpenInAppLink';

/**
 * /open?to=/dashboard/… — see lib/open-in-app.ts for why this exists (#76).
 *
 * Hardcoded Hebrew like /register: it is only reached from the club's own staff
 * emails, and it has no locale switcher to reach.
 */
function OpenInApp() {
  const params = useSearchParams();
  const to = safeTarget(params.get('to'));
  const [decision, setDecision] = useState<'forward' | 'handoff' | null>(null);

  useEffect(() => {
    const d = openDecision({ standalone: isStandalone(), iosSafari: isIosSafari() });
    if (d === 'forward') window.location.replace(to);
    else setDecision(d);
  }, [to]);

  // Nothing to show while forwarding: the next screen is a moment away.
  if (decision !== 'handoff') return <div className="min-h-dvh bg-[#F6F5F1]" />;

  const steps = [
    'חוזרים למסך הבית', 'לוחצים על הסמל של מדרגות',
    // Only the entry queue has a card on the home screen to point at.
    ...(to.startsWith('/dashboard/entry-queue') ? ['מי שממתין לאישור מופיע בראש המסך'] : []),
  ];
  return (
    <JourneyScreen
      hero={<JourneyHero title="פותחים את מדרגות ממסך הבית" subtitle="באייפון קישור ממייל נפתח בספארי, ושם אתם לא מחוברים." />}
      actions={<SecondaryButton href={to}>להמשיך כאן בדפדפן</SecondaryButton>}
    >
      <ol className="rounded-[20px] bg-white px-4 py-1.5">
        {steps.map((text, i) => (
          <li key={text} className="flex items-center gap-3 border-[#EEECE6] py-3 text-[16px] font-bold text-ink-900 [&:not(:first-child)]:border-t">
            <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#ECEAE3]">{i + 1}</span>{text}
          </li>
        ))}
      </ol>
      {/* n3: the native app (flag open_in_app_link, off by default), straight to the target screen. */}
      <OpenInAppLink path={to} />
    </JourneyScreen>
  );
}

export default function OpenPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[#F6F5F1]" />}>
      <OpenInApp />
    </Suspense>
  );
}

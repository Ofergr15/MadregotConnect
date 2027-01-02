'use client';

import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/** The logo has one place on every sign-up, sign-in and join page: centred, 44px high, under the photo, with the title centred below it. A step that asks
 *  something carries no logo on a phone. What the site's two doors, sign-up and sign-in, share: the field, the button, "who we are" and the photo beside the form. */
export const FOCUS = 'focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-1 focus-visible:outline-[#D9A400]/60';
export const INPUT = cn('w-full rounded-2xl border-[1.5px] bg-white px-4 text-lg font-medium text-ink-900 placeholder:font-normal placeholder:text-[#6B6B70]', FOCUS);
export const PRIMARY = cn('flex min-h-[56px] w-full items-center justify-center rounded-[18px] bg-[#1D1E26] px-5 text-[17px] font-bold text-white disabled:opacity-60', FOCUS);
export const DOOR_GRID = 'lg:grid lg:grid-cols-[minmax(480px,520px)_1fr]';

/** The landing page's own words, from one place. */
export function WhoWeAre({ className }: { className?: string }) {
  const about = useTranslations('landing');
  return (
    <section aria-label={about('aboutTitle')} className={className}>
      <h2 className="text-xl font-bold leading-tight text-ink-900 lg:text-[26px]">{about('aboutTitle')}</h2>
      <p className="mt-2 text-base leading-snug text-[#3A3B44] lg:text-lg">{about('aboutFounded')}</p>
      <p className="mt-1.5 text-base leading-snug text-[#3A3B44] lg:text-lg">{about('aboutToday')}</p>
    </section>
  );
}

/** Beside the form, on a computer only. */
export function DoorSide() {
  return (
    <div className="sticky top-0 hidden h-screen flex-col lg:flex">
      <div className="relative min-h-0 flex-1"><Image src="/images/signup-stairs.jpg" alt="" fill sizes="60vw" className="object-cover object-[50%_40%]" /></div>
      <WhoWeAre className="shrink-0 bg-white px-10 py-8" />
    </div>
  );
}

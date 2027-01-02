'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight } from 'lucide-react';
import { isIosDevice, isStandalone } from '@/lib/pwa';
import { cn } from '@/lib/utils';
import { FOCUS } from './door';

/**
 * What comes after the form (Ofer, 2.1.2027): the next three steps on the last screen, and a guide with pictures behind one button.
 * Nobody gets in before a manager approves, so neither has a download: both lead to the approval mail. Which steps follows the phone in
 * their hand, as that mail's buttons do. Under 21 there is one way, the website, on every phone. A computer names both phones.
 * `installed`: the form opened inside the website's own icon (Android hands it every link of the site). There is nothing to add again, and the way in is
 * that icon. An adult with an iPhone gets the app all the same, and is told which of the two icons to open.
 */
export type Way = 'iphone' | 'iphoneIcon' | 'android' | 'computer' | 'site' | 'installed';
export function wayOf(age: number | null): Way {
  const young = age !== null && age < 21, icon = isStandalone();
  if (isIosDevice() && !young) return icon ? 'iphoneIcon' : 'iphone';
  if (icon) return 'installed';
  if (young) return 'site';
  return /android/i.test(window.navigator.userAgent) ? 'android' : 'computer';
}

const CARD = 'rounded-[20px] bg-white px-4 text-start';
const SIZES = { 'mail-iphone': [474, 352], 'mail-android': [474, 387], 'code-mail': [532, 412], enter: [780, 1030], 'add-android': [514, 800], signin: [514, 812] } as const;
type Picture = keyof typeof SIZES;

function Step({ n, now = false, title, children }: { n: number; now?: boolean; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 border-t border-[#ECEAE3] py-3.5 first:border-t-0">
      <span aria-hidden="true" className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-full text-[15px] font-bold text-ink-900', now ? 'bg-[#D9A400]' : 'bg-[#ECEAE3]')}>{n}</span>
      <div className="min-w-0 flex-1">
        <h2 className="text-[17px] font-bold leading-snug text-ink-900">{title}</h2>
        {children}
      </div>
    </li>
  );
}
const LINE = 'mt-0.5 text-[15px] leading-snug text-[#55555B]';

export function NextSteps({ way, onGuide }: { way: Way; onGuide: () => void }) {
  const t = useTranslations('signupFlow.after');
  return (
    <>
      <ol className={cn(CARD, 'mt-4')} data-testid="signup-next">
        <Step n={1} now title={t('waitTitle')}><p className={LINE}>{t('waitLine')}</p></Step>
        <Step n={2} title={t('mailTitle')}><p className={LINE}>{t(`mail.${way}`)}</p></Step>
        <Step n={3} title={t(`lastTitle.${way}`)}><p className={LINE}>{t(`last.${way}`)}</p></Step>
      </ol>
      <button type="button" onClick={onGuide} className={cn('mt-4 flex min-h-[52px] w-full items-center justify-center rounded-[18px] border-[1.5px] border-[#1D1E26] px-4 text-[17px] font-bold text-ink-900', FOCUS)}>{t('open')}</button>
    </>
  );
}

/** The guide is a history entry of its own, so the phone's back closes it and stays on the last screen. */
export function useGuide() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    window.scrollTo(0, 0);
    const close = () => setOpen(false);
    window.addEventListener('popstate', close);
    return () => window.removeEventListener('popstate', close);
  }, [open]);
  return { open, show: () => { window.history.pushState({ ...window.history.state }, ''); setOpen(true); }, hide: () => window.history.back() };
}

export function EntryGuide({ way, onBack }: { way: Way; onBack: () => void }) {
  const t = useTranslations('signupFlow.after');
  const [phone, setPhone] = useState<'iphone' | 'android'>(way === 'android' ? 'android' : 'iphone');
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  const one = way === 'site' || way === 'installed' ? way : null;
  const show = one ?? phone;
  const picture = (name: Picture) => (
    <Image src={`/images/entry-guide/${name}.jpg`} alt={t(`picture.${name}`)} width={SIZES[name][0]} height={SIZES[name][1]} sizes="330px" className="mt-3 h-auto w-full max-w-[330px] rounded-[14px] border border-[#E2DFD6]" />
  );
  const line = (k: string) => <p className={cn(LINE, 'mt-1.5')}>{t(`guide.${k}`)}</p>;
  const addIt = show === 'android' ? 'add' : isIosDevice() ? 'addIphone' : 'addAny';
  return (
    <div className="px-6 pt-3" data-testid="signup-guide">
      <button type="button" onClick={onBack} className={cn('-ms-2 flex min-h-[44px] items-center gap-1 rounded-xl px-2 text-base font-bold text-ink-900', FOCUS)}><ChevronRight className="h-5 w-5 ltr:rotate-180" aria-hidden="true" />{t('back')}</button>
      <h1 ref={title} tabIndex={-1} className="mt-2 text-[28px] font-bold leading-tight tracking-tight focus:outline-none">{t(`guideTitle.${show}`)}</h1>
      <p className="mt-1 text-base leading-snug text-[#55555B]">{t('guideWhen')}</p>
      {!one && (
        <div role="group" aria-label={t('whichPhone')} className="mt-4 grid grid-cols-2 gap-1 rounded-2xl bg-[#ECEAE3] p-1">
          {(['iphone', 'android'] as const).map((p) => <button key={p} type="button" aria-pressed={phone === p} onClick={() => setPhone(p)} className={cn('min-h-[44px] rounded-xl text-base font-bold text-ink-900', FOCUS, phone === p && 'bg-white')}>{t(p)}</button>)}
        </div>
      )}
      <ol className={cn(CARD, 'mt-4')}>
        <Step n={1} title={t(`guide.mail.${show}`)}>{line(show === 'installed' ? 'iconWhen' : 'spam')}{!one && picture(show === 'iphone' ? 'mail-iphone' : 'mail-android')}</Step>
        {show === 'installed' ? (
          <Step n={2} title={t('guide.codeTitle')}>{line('codeIcon')}{picture('signin')}{line('codeMail')}{picture('code-mail')}</Step>
        ) : show === 'iphone' ? (
          <>
            <Step n={2} title={t('guide.installTitle')}>{line('installFirst')}{line('installAgain')}{line('bothIcons')}</Step>
            <Step n={3} title={t('guide.codeTitle')}>{line('codeApp')}{picture('code-mail')}</Step>
          </>
        ) : (
          <>
            <Step n={2} title={t('guide.codeTitle')}>{line('codeSite')}{picture('enter')}{line('codeMail')}{picture('code-mail')}</Step>
            <Step n={3} title={t('guide.addTitle')}>{line(addIt)}{line('haveIcon')}{show === 'android' && picture('add-android')}</Step>
          </>
        )}
      </ol>
    </div>
  );
}

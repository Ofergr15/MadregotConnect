'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

/** `YYYY-01-01`: a real birthday for some, and what a picker or an account says when nobody chose. */
export const isFirstOfJanuary = (date: string | null | undefined): boolean => /^\d{4}-01-01$/.test(date ?? '');

/**
 * `birth_date_first_jan_check` (off): a birth date of 1 January that was just chosen is asked about once, in place of the
 * save button. "Yes" is taken as it is and goes on. It never blocks, keeps nothing, and a date that is already stored is not
 * asked about. `stored`: what is saved now.
 */
export function useFirstJanAsk(on: boolean) {
  const t = useTranslations('firstJanAsk');
  const [asked, setAsked] = useState<string | null>(null);
  const sure = useRef<string | null>(null);
  return {
    /** Before a save. True = hold it, the question is up. */
    holds(date: string | null | undefined, stored?: string | null): boolean {
      if (!on || !isFirstOfJanuary(date) || date === stored || sure.current === date) return false;
      setAsked(date!);
      return true;
    },
    /** The question while it is up for this very date, else `otherwise` (the save button). `goOn` runs after "yes". */
    or(date: string | null | undefined, goOn: () => void, otherwise: ReactNode): ReactNode {
      if (!asked || asked !== date) return otherwise;
      return (
        <Question text={t('ask', { year: asked.slice(0, 4) })} yes={t('yes')} change={t('change')}
          onYes={() => { sure.current = asked; setAsked(null); goOn(); }} onChange={() => setAsked(null)} />
      );
    },
  };
}

function Question({ text, yes, change, onYes, onChange }: { text: string; yes: string; change: string; onYes: () => void; onChange: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  const button = 'flex min-h-[48px] flex-1 items-center justify-center rounded-[14px] text-[15px] font-extrabold';
  return (
    <div ref={box} role="group" aria-label={text} tabIndex={-1} className="w-full focus:outline-none" data-first-jan-ask>
      <p className="mb-2.5 text-center text-[15px] font-bold leading-snug text-ink-900">{text}</p>
      <div className="flex gap-2.5">
        <button type="button" onClick={onYes} className={`${button} bg-brand-600 text-white`}>{yes}</button>
        <button type="button" onClick={onChange} className={`${button} border border-[#E6E6EC] bg-white text-ink-700`}>{change}</button>
      </div>
    </div>
  );
}

/** The switch for a page with nobody signed in. Read only once `needed`; not read = off. */
export function usePublicFirstJanCheck(needed: boolean): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!needed) return;
    let live = true;
    fetch('/api/features/public')
      .then((r) => r.json())
      .then((j) => { if (live) setOn(j?.features?.birth_date_first_jan_check === true); })
      .catch(() => {});
    return () => { live = false; };
  }, [needed]);
  return on;
}

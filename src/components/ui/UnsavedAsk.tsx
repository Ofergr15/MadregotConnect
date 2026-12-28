'use client';

import { useTranslations } from 'next-intl';

/** Asked before something typed is dropped: stay (the main button), or leave without it. `what` picks the words. */
export function UnsavedAsk({ what, onStay, onLeave }: { what: 'change' | 'message'; onStay: () => void; onLeave: () => void }) {
  const t = useTranslations('unsaved');
  return (
    <div role="alertdialog" aria-label={t(what)} className="rounded-[18px] bg-card p-4 text-center">
      <p className="text-[15px] font-extrabold text-ink-900">{t(what)}</p>
      <div className="mt-3 flex gap-2">
        <button type="button" autoFocus onClick={onStay} className="min-h-[48px] flex-1 rounded-xl bg-brand-600 px-3 text-[14px] font-extrabold text-white">{t(`${what}Stay`)}</button>
        <button type="button" onClick={onLeave} className="min-h-[48px] flex-1 rounded-xl bg-page px-3 text-[14px] font-extrabold text-ink-700">{t(`${what}Leave`)}</button>
      </div>
    </div>
  );
}

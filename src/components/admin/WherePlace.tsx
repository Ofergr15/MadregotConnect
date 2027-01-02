'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Sheet } from '@/components/ui';
import { onWherePlace, type AlsoAcademy, type Place } from '@/lib/onboarding/approval-fetch';

/** The question before an approval of somebody who also waits for the academy: the club or the academy. */
export function WherePlace() {
  const t = useTranslations('wherePlace');
  const [who, setWho] = useState<AlsoAcademy | null>(null);
  const [open, setOpen] = useState(false);
  const answer = useRef<((place: Place | null) => void) | null>(null);
  const moved = t('moved');

  useEffect(() => {
    const off = onWherePlace((person) => new Promise((resolve) => {
      answer.current?.(null);
      answer.current = resolve;
      setWho(person);
      setOpen(true);
    }), moved);
    return () => { off(); answer.current?.(null); answer.current = null; };
  }, [moved]);

  const choose = (place: Place | null) => {
    setOpen(false);
    answer.current?.(place);
    answer.current = null;
  };
  const day = who?.since ? new Date(who.since).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' }) : null;

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) choose(null); }} title={t('title', { name: who?.name ?? '' })}>
      <p className="px-2 pb-1 text-center text-sm text-ink-700">
        {who?.from === 'file' ? t('file') : day ? t('form', { date: day }) : t('formNoDate')}
      </p>
      {who && !who.sure && <p className="px-2 text-center text-xs text-ink-500">{t('guess')}</p>}
      <div className="space-y-3 pt-4">
        <div>
          <Button className="w-full" onClick={() => choose('academy')}>{t('academy')}</Button>
          <p className="px-2 pt-1.5 text-center text-xs text-ink-500">{t('academyHint')}</p>
        </div>
        <div>
          <Button variant="secondary" className="w-full" onClick={() => choose('club')}>{t('club')}</Button>
          <p className="px-2 pt-1.5 text-center text-xs text-ink-500">{t('clubHint')}</p>
        </div>
        <Button variant="ghost" className="w-full" onClick={() => choose(null)}>{t('cancel')}</Button>
      </div>
    </Sheet>
  );
}
